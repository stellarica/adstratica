import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUserDto } from '@adstratica/shared';

export interface AuthenticatedContext {
  user: AuthUserDto;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUserDto;
    sessionId?: string;
  }
}

export function generateSessionToken(): string {
  return `ads_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createSession(
  db: DatabaseSync,
  userId: string,
  ttlMs: number,
  label?: string,
): { token: string; sessionId: string; expiresAtMs: number } {
  const now = Date.now();
  const expiresAtMs = now + ttlMs;
  const sessionId = crypto.randomUUID();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);

  db.prepare(
    `INSERT INTO auth_sessions (id, user_id, token_hash, label, created_at_ms, last_used_at_ms, expires_at_ms, revoked_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(sessionId, userId, tokenHash, label ?? null, now, now, expiresAtMs);

  return { token, sessionId, expiresAtMs };
}

export function revokeSessionById(db: DatabaseSync, sessionId: string): void {
  db.prepare(`UPDATE auth_sessions SET revoked_at_ms = ? WHERE id = ? AND revoked_at_ms IS NULL`).run(
    Date.now(),
    sessionId,
  );
}

export function revokeAllUserSessions(db: DatabaseSync, userId: string): void {
  db.prepare(`UPDATE auth_sessions SET revoked_at_ms = ? WHERE user_id = ? AND revoked_at_ms IS NULL`).run(
    Date.now(),
    userId,
  );
}

interface SessionLookupRow {
  session_id: string;
  token_hash: string;
  expires_at_ms: number;
  user_id: string;
  username: string;
  display_name: string;
  created_at_ms: number;
  totp_enabled: number | null;
}

export function authenticateBearerToken(
  db: DatabaseSync,
  authorizationHeader: string | undefined,
): AuthenticatedContext | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) return null;
  const token = match[1].trim();
  if (!token.startsWith('ads_') || token.length < 46) return null;

  const candidateHashHex = hashSessionToken(token);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.token_hash, s.expires_at_ms,
              u.id AS user_id, u.username, u.display_name, u.created_at_ms,
              COALESCE(t.enabled, 0) AS totp_enabled
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN auth_totp t ON t.user_id = u.id
       WHERE s.token_hash = ?
         AND s.revoked_at_ms IS NULL
         AND s.expires_at_ms > ?`,
    )
    .get(candidateHashHex, now) as SessionLookupRow | undefined;

  if (!row) return null;

  const storedBuf = Buffer.from(row.token_hash, 'hex');
  const candidateBuf = Buffer.from(candidateHashHex, 'hex');
  if (storedBuf.length !== candidateBuf.length || !crypto.timingSafeEqual(storedBuf, candidateBuf)) {
    return null;
  }

  db.prepare(`UPDATE auth_sessions SET last_used_at_ms = ? WHERE id = ?`).run(now, row.session_id);

  return {
    sessionId: row.session_id,
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      totpEnabled: Boolean(row.totp_enabled),
      createdAtMs: Number(row.created_at_ms),
    },
  };
}

export function createRequireAuthHook(db: DatabaseSync) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let authHeader = request.headers.authorization;
    if (!authHeader) {
      const isWsAttempt =
        Boolean((request as { ws?: boolean }).ws) ||
        request.headers.upgrade?.toLowerCase() === 'websocket';
      if (isWsAttempt) {
        const query = request.query as Record<string, unknown> | undefined;
        const queryToken = typeof query?.token === 'string' ? query.token.trim() : '';
        if (queryToken) {
          authHeader = `Bearer ${queryToken}`;
        }
      }
    }
    const auth = authenticateBearerToken(db, authHeader);
    if (!auth) {
      await reply.code(401).send({
        error: 'Authentication required',
        code: 'UNAUTHORIZED',
      });
      return;
    }
    request.authUser = auth.user;
    request.sessionId = auth.sessionId;
  };
}
