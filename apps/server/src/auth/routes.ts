import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  AuthLoginResponse,
  AuthStatusResponse,
  AuthUserDto,
  TotpConfirmResponse,
  TotpEnrollResponse,
} from '@adstratica/shared';
import type { ServerConfig } from '../config.js';
import { hashPassword, verifyPassword } from './password.js';
import { RateLimiter, resolveClientIp } from './rateLimit.js';
import {
  createSession,
  revokeAllUserSessions,
  revokeSessionById,
} from './tokens.js';
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateQrDataUrl,
  generateTotpSecret,
  hashBackupCode,
  verifyTotpCode,
} from './totp.js';

const setupSchema = z.object({
  username: z.string().trim().min(2).max(64),
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(256),
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  totpCode: z.string().trim().optional(),
  backupCode: z.string().trim().optional(),
  label: z.string().trim().max(64).optional(),
});

const totpEnrollSchema = z.object({
  currentPassword: z.string().min(1).max(256).optional(),
  totpCode: z.string().trim().optional(),
  code: z.string().trim().optional(),
  backupCode: z.string().trim().optional(),
});

const totpConfirmSchema = z.object({
  code: z.string().trim().min(6).max(12),
});

const totpDisableSchema = z.object({
  password: z.string().min(1).max(256),
  code: z.string().trim().optional(),
  backupCode: z.string().trim().optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at_ms: number;
  totp_enabled: number | null;
  secret_base32: string | null;
  pending_secret_base32: string | null;
}

interface BackupCodeRow {
  id: string;
  code_hash: string;
}

function consumeBackupCode(db: DatabaseSync, userId: string, candidateCode: string): boolean {
  const candidateHashHex = hashBackupCode(candidateCode);
  const candidateBuf = Buffer.from(candidateHashHex, 'hex');
  const rows = db
    .prepare(`SELECT id, code_hash FROM auth_backup_codes WHERE user_id = ? AND used_at_ms IS NULL`)
    .all(userId) as unknown as BackupCodeRow[];

  for (const row of rows) {
    const storedBuf = Buffer.from(row.code_hash, 'hex');
    if (storedBuf.length === candidateBuf.length && crypto.timingSafeEqual(storedBuf, candidateBuf)) {
      const result = db
        .prepare(`UPDATE auth_backup_codes SET used_at_ms = ? WHERE id = ? AND used_at_ms IS NULL`)
        .run(Date.now(), row.id);
      return Number(result.changes) === 1;
    }
  }
  return false;
}

function consumeTotpStep(db: DatabaseSync, userId: string, matchedStep: number): boolean {
  const result = db
    .prepare(
      `UPDATE auth_totp
       SET last_used_step = ?
       WHERE user_id = ?
         AND enabled = 1
         AND (last_used_step IS NULL OR last_used_step < ?)`,
    )
    .run(matchedStep, userId, matchedStep);
  return Number(result.changes) === 1;
}

export function registerPublicAuthRoutes(
  fastify: FastifyInstance,
  deps: { db: DatabaseSync; config: ServerConfig; rateLimiter: RateLimiter },
): void {
  const { db, config, rateLimiter } = deps;

  fastify.get('/api/v1/auth/status', async (_request, reply) => {
    const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    const totpRow = db.prepare(`SELECT COUNT(*) AS cnt FROM auth_totp WHERE enabled = 1`).get() as { cnt: number };
    const response: AuthStatusResponse = {
      initialized: Number(countRow.cnt) > 0,
      totpEnabled: Number(totpRow.cnt) > 0,
    };
    return reply.send(response);
  });

  fastify.post('/api/v1/auth/setup', async (request, reply) => {
    const ip = resolveClientIp(request);
    const burst = rateLimiter.checkAuthBurst(ip);
    if (!burst.allowed) {
      return reply
        .header('Retry-After', String(burst.retryAfterSec))
        .code(429)
        .send({ error: 'Too many requests', code: 'RATE_LIMITED', retryAfterSec: burst.retryAfterSec });
    }

    const parsed = setupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid setup payload', code: 'VALIDATION_ERROR' });
    }

    const existing = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    if (Number(existing.cnt) > 0) {
      return reply.code(409).send({ error: 'Owner account is already initialized', code: 'ALREADY_INITIALIZED' });
    }

    const now = Date.now();
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(parsed.data.password);

    try {
      db.prepare(
        `INSERT INTO users (id, username, display_name, password_hash, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(userId, parsed.data.username, parsed.data.displayName, passwordHash, now, now);
    } catch {
      return reply.code(409).send({ error: 'Owner account is already initialized', code: 'ALREADY_INITIALIZED' });
    }

    const session = createSession(db, userId, config.sessionTtlMs, 'initial-setup');
    const user: AuthUserDto = {
      id: userId,
      username: parsed.data.username,
      displayName: parsed.data.displayName,
      totpEnabled: false,
      createdAtMs: now,
      vaultDir: config.vaultDir,
    };

    const payload: AuthLoginResponse = {
      token: session.token,
      expiresAtMs: session.expiresAtMs,
      user,
    };
    return reply.code(201).send(payload);
  });

  fastify.post('/api/v1/auth/login', async (request, reply) => {
    const ip = resolveClientIp(request);
    const burst = rateLimiter.checkAuthBurst(ip);
    if (!burst.allowed) {
      return reply
        .header('Retry-After', String(burst.retryAfterSec))
        .code(429)
        .send({ error: 'Too many requests', code: 'RATE_LIMITED', retryAfterSec: burst.retryAfterSec });
    }

    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid login payload', code: 'VALIDATION_ERROR' });
    }

    const { username, password, totpCode, backupCode, label } = parsed.data;
    const lockout = rateLimiter.checkLoginLockout(ip, username);
    if (!lockout.allowed) {
      return reply
        .header('Retry-After', String(lockout.retryAfterSec))
        .code(429)
        .send({
          error: 'Too many failed login attempts. Try again later.',
          code: 'RATE_LIMITED',
          retryAfterSec: lockout.retryAfterSec,
        });
    }

    const row = db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.created_at_ms,
                t.enabled AS totp_enabled, t.secret_base32, t.pending_secret_base32
         FROM users u
         LEFT JOIN auth_totp t ON t.user_id = u.id
         WHERE LOWER(u.username) = LOWER(?)`,
      )
      .get(username) as UserRow | undefined;

    if (!row) {
      rateLimiter.recordLoginFailure(ip, username);
      return reply.code(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    }

    const passwordOk = await verifyPassword(password, row.password_hash);
    if (!passwordOk) {
      rateLimiter.recordLoginFailure(ip, username);
      return reply.code(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    }

    const totpEnabled = Boolean(row.totp_enabled && row.secret_base32);
    if (totpEnabled) {
      if (!totpCode && !backupCode) {
        return reply.code(401).send({
          error: 'Two-factor authentication code required',
          code: 'TOTP_REQUIRED',
          totpRequired: true,
        });
      }

      let secondFactorOk = false;
      if (totpCode && row.secret_base32) {
        const verified = verifyTotpCode(row.secret_base32, totpCode);
        if (verified.valid && verified.matchedStep !== undefined) {
          secondFactorOk = consumeTotpStep(db, row.id, verified.matchedStep);
        }
      } else if (backupCode) {
        secondFactorOk = consumeBackupCode(db, row.id, backupCode);
      }

      if (!secondFactorOk) {
        rateLimiter.recordLoginFailure(ip, username);
        return reply.code(401).send({
          error: 'Invalid two-factor code',
          code: 'INVALID_TOTP',
          totpRequired: true,
        });
      }
    }

    rateLimiter.resetLoginFailures(ip, username);
    const session = createSession(db, row.id, config.sessionTtlMs, label);
    const response: AuthLoginResponse = {
      token: session.token,
      expiresAtMs: session.expiresAtMs,
      user: {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        totpEnabled,
        createdAtMs: Number(row.created_at_ms),
        vaultDir: config.vaultDir,
      },
    };
    return reply.send(response);
  });
}

export function registerProtectedAuthRoutes(
  fastify: FastifyInstance,
  deps: { db: DatabaseSync; config: ServerConfig; rateLimiter?: RateLimiter },
): void {
  const { db, config } = deps;
  const rateLimiter = deps.rateLimiter ?? new RateLimiter();

  function enforceProtectedAuthRateLimits(
    request: Parameters<typeof resolveClientIp>[0],
    reply: { header: (k: string, v: string) => { code: (c: number) => { send: (b: unknown) => unknown } } },
    username: string,
  ): { ip: string; blocked: boolean } {
    const ip = resolveClientIp(request);
    const burst = rateLimiter.checkAuthBurst(ip);
    if (!burst.allowed) {
      reply
        .header('Retry-After', String(burst.retryAfterSec))
        .code(429)
        .send({ error: 'Too many requests', code: 'RATE_LIMITED', retryAfterSec: burst.retryAfterSec });
      return { ip, blocked: true };
    }
    const lockout = rateLimiter.checkLoginLockout(ip, username);
    if (!lockout.allowed) {
      reply
        .header('Retry-After', String(lockout.retryAfterSec))
        .code(429)
        .send({
          error: 'Too many failed authentication attempts. Try again later.',
          code: 'RATE_LIMITED',
          retryAfterSec: lockout.retryAfterSec,
        });
      return { ip, blocked: true };
    }
    return { ip, blocked: false };
  }

  fastify.get('/api/v1/auth/me', async (request, reply) => {
    return reply.send({
      ...request.authUser!,
      vaultDir: config.vaultDir,
    });
  });

  fastify.post('/api/v1/auth/logout', async (request, reply) => {
    if (request.sessionId) {
      revokeSessionById(db, request.sessionId);
    }
    return reply.send({ ok: true });
  });

  fastify.post('/api/v1/auth/password', async (request, reply) => {
    const { ip, blocked } = enforceProtectedAuthRateLimits(
      request,
      reply,
      request.authUser!.username,
    );
    if (blocked) return;

    const parsed = changePasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid password payload', code: 'VALIDATION_ERROR' });
    }

    const userId = request.authUser!.id;
    const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(userId) as
      | { password_hash: string }
      | undefined;
    if (!row) {
      return reply.code(404).send({ error: 'User not found' });
    }

    const ok = await verifyPassword(parsed.data.currentPassword, row.password_hash);
    if (!ok) {
      rateLimiter.recordLoginFailure(ip, request.authUser!.username);
      return reply.code(401).send({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
    }

    rateLimiter.resetLoginFailures(ip, request.authUser!.username);
    const newHash = await hashPassword(parsed.data.newPassword);
    db.prepare(`UPDATE users SET password_hash = ?, updated_at_ms = ? WHERE id = ?`).run(
      newHash,
      Date.now(),
      userId,
    );
    revokeAllUserSessions(db, userId);
    return reply.send({ ok: true });
  });

  fastify.post('/api/v1/auth/totp/enroll', async (request, reply) => {
    const user = request.authUser!;
    const existingRow = db
      .prepare(
        `SELECT u.password_hash, t.enabled, t.secret_base32
         FROM users u
         LEFT JOIN auth_totp t ON t.user_id = u.id
         WHERE u.id = ?`,
      )
      .get(user.id) as
      | { password_hash: string; enabled: number | null; secret_base32: string | null }
      | undefined;

    if (!existingRow) {
      return reply.code(404).send({ error: 'User not found' });
    }

    const alreadyEnabled = Boolean(existingRow.enabled && existingRow.secret_base32);
    if (alreadyEnabled) {
      const { ip, blocked } = enforceProtectedAuthRateLimits(request, reply, user.username);
      if (blocked) return;

      const parsed = totpEnrollSchema.safeParse(request.body ?? {});
      if (!parsed.success || !parsed.data.currentPassword) {
        rateLimiter.recordLoginFailure(ip, user.username);
        return reply.code(401).send({
          error: 'Current password and valid two-factor code required to rotate 2FA secret',
          code: 'INVALID_CREDENTIALS',
        });
      }

      const passwordOk = await verifyPassword(parsed.data.currentPassword, existingRow.password_hash);
      if (!passwordOk) {
        rateLimiter.recordLoginFailure(ip, user.username);
        return reply.code(401).send({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
      }

      const candidateCode = parsed.data.totpCode ?? parsed.data.code;
      let secondFactorOk = false;
      if (candidateCode && existingRow.secret_base32) {
        const verified = verifyTotpCode(existingRow.secret_base32, candidateCode);
        if (verified.valid && verified.matchedStep !== undefined) {
          secondFactorOk = consumeTotpStep(db, user.id, verified.matchedStep);
        }
      } else if (parsed.data.backupCode) {
        secondFactorOk = consumeBackupCode(db, user.id, parsed.data.backupCode);
      }

      if (!secondFactorOk) {
        rateLimiter.recordLoginFailure(ip, user.username);
        return reply.code(401).send({ error: 'Valid TOTP or backup code required', code: 'INVALID_TOTP' });
      }
      rateLimiter.resetLoginFailures(ip, user.username);
    }

    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(user.username, secret);
    const qrDataUrl = await generateQrDataUrl(otpauthUri);
    const now = Date.now();

    if (alreadyEnabled) {
      db.prepare(
        `UPDATE auth_totp
         SET pending_secret_base32 = ?, updated_at_ms = ?
         WHERE user_id = ?`,
      ).run(secret, now, user.id);
    } else {
      db.prepare(
        `INSERT INTO auth_totp (user_id, secret_base32, enabled, pending_secret_base32, last_used_step, updated_at_ms)
         VALUES (?, ?, 0, ?, NULL, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           secret_base32 = excluded.secret_base32,
           enabled = 0,
           pending_secret_base32 = excluded.pending_secret_base32,
           last_used_step = NULL,
           updated_at_ms = excluded.updated_at_ms`,
      ).run(user.id, secret, secret, now);
    }

    const response: TotpEnrollResponse = {
      secret,
      otpauthUri,
      qrDataUrl,
    };
    return reply.send(response);
  });

  fastify.post('/api/v1/auth/totp/confirm', async (request, reply) => {
    const { ip, blocked } = enforceProtectedAuthRateLimits(
      request,
      reply,
      request.authUser!.username,
    );
    if (blocked) return;

    const parsed = totpConfirmSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid confirmation code', code: 'VALIDATION_ERROR' });
    }

    const userId = request.authUser!.id;
    const totpRow = db
      .prepare(`SELECT enabled, pending_secret_base32, secret_base32 FROM auth_totp WHERE user_id = ?`)
      .get(userId) as
      | { enabled: number; pending_secret_base32: string | null; secret_base32: string }
      | undefined;

    if (!totpRow || (totpRow.enabled === 1 && !totpRow.pending_secret_base32)) {
      return reply.code(400).send({ error: 'TOTP enrollment has not been initiated', code: 'NOT_ENROLLED' });
    }

    const candidateSecret = totpRow.pending_secret_base32 ?? totpRow.secret_base32;
    if (!candidateSecret) {
      return reply.code(400).send({ error: 'TOTP enrollment has not been initiated', code: 'NOT_ENROLLED' });
    }

    const verified = verifyTotpCode(candidateSecret, parsed.data.code);
    if (!verified.valid || verified.matchedStep === undefined) {
      rateLimiter.recordLoginFailure(ip, request.authUser!.username);
      return reply.code(401).send({ error: 'Invalid TOTP verification code', code: 'INVALID_TOTP' });
    }

    rateLimiter.resetLoginFailures(ip, request.authUser!.username);
    const now = Date.now();
    const backupCodes = generateBackupCodes(8);

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `UPDATE auth_totp
         SET secret_base32 = ?, enabled = 1, pending_secret_base32 = NULL, last_used_step = ?, updated_at_ms = ?
         WHERE user_id = ?`,
      ).run(candidateSecret, verified.matchedStep, now, userId);

      db.prepare(`DELETE FROM auth_backup_codes WHERE user_id = ?`).run(userId);
      const insertCode = db.prepare(
        `INSERT INTO auth_backup_codes (id, user_id, code_hash, used_at_ms, created_at_ms)
         VALUES (?, ?, ?, NULL, ?)`,
      );
      for (const code of backupCodes) {
        insertCode.run(crypto.randomUUID(), userId, hashBackupCode(code), now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const response: TotpConfirmResponse = {
      enabled: true,
      backupCodes,
    };
    return reply.send(response);
  });

  fastify.post('/api/v1/auth/totp/disable', async (request, reply) => {
    const { ip, blocked } = enforceProtectedAuthRateLimits(
      request,
      reply,
      request.authUser!.username,
    );
    if (blocked) return;

    const parsed = totpDisableSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid disable payload', code: 'VALIDATION_ERROR' });
    }

    const userId = request.authUser!.id;
    const row = db
      .prepare(
        `SELECT u.password_hash, t.enabled, t.secret_base32
         FROM users u
         LEFT JOIN auth_totp t ON t.user_id = u.id
         WHERE u.id = ?`,
      )
      .get(userId) as
      | { password_hash: string; enabled: number | null; secret_base32: string | null }
      | undefined;

    if (!row) {
      return reply.code(404).send({ error: 'User not found' });
    }

    const passwordOk = await verifyPassword(parsed.data.password, row.password_hash);
    if (!passwordOk) {
      rateLimiter.recordLoginFailure(ip, request.authUser!.username);
      return reply.code(401).send({ error: 'Invalid password', code: 'INVALID_CREDENTIALS' });
    }

    if (row.enabled && row.secret_base32) {
      let codeOk = false;
      if (parsed.data.code) {
        const verified = verifyTotpCode(row.secret_base32, parsed.data.code);
        if (verified.valid && verified.matchedStep !== undefined) {
          codeOk = consumeTotpStep(db, userId, verified.matchedStep);
        }
      } else if (parsed.data.backupCode) {
        codeOk = consumeBackupCode(db, userId, parsed.data.backupCode);
      }
      if (!codeOk) {
        rateLimiter.recordLoginFailure(ip, request.authUser!.username);
        return reply.code(401).send({ error: 'Valid TOTP or backup code required', code: 'INVALID_TOTP' });
      }
    }

    rateLimiter.resetLoginFailures(ip, request.authUser!.username);
    db.prepare(`DELETE FROM auth_backup_codes WHERE user_id = ?`).run(userId);
    db.prepare(`DELETE FROM auth_totp WHERE user_id = ?`).run(userId);
    return reply.send({ enabled: false });
  });
}
