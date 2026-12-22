import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ServerApplyRequest,
  UpdateChannel,
  UpdateCheckRequest,
  UpdateConfigPatchRequest,
} from '@adstratica/shared';
import { authenticateBearerToken } from '../../auth/tokens.js';
import type { ServerConfig } from '../../config.js';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { UpdateError, UpdatesService } from './service.js';

const channelSchema = z.enum(['stable', 'beta']);

const configPatchSchema = z.object({
  channel: channelSchema.optional(),
  upstreamUrl: z.string().trim().min(1).optional(),
  publicKeyBase64: z.string().trim().min(1).optional(),
  autoCheckEnabled: z.boolean().optional(),
});

const checkRequestSchema = z.object({
  channel: channelSchema.optional(),
  upstreamUrl: z.string().trim().min(1).optional(),
  publicKeyBase64: z.string().trim().min(1).optional(),
});

const serverApplySchema = z.object({
  confirm: z.boolean().optional().default(false),
  createBackup: z.boolean().optional().default(false),
  targetVersion: z.string().trim().min(1).optional(),
  archivePath: z.string().trim().min(1).optional(),
});

function resolveRequestBaseOrigin(request: FastifyRequest, config: ServerConfig): string {
  const envPublic = process.env.ADSTRATICA_PUBLIC_URL?.trim();
  if (envPublic && /^https?:\/\//i.test(envPublic)) {
    return envPublic.replace(/\/+$/, '');
  }
  const rawHost = typeof request.headers.host === 'string' ? request.headers.host.trim() : '';
  if (rawHost && /^[a-zA-Z0-9.\-[\]]+(?::\d{1,5})?$/.test(rawHost)) {
    const xfProto = request.headers['x-forwarded-proto'];
    const isLoopbackPeer =
      request.ip === '127.0.0.1' || request.ip === '::1' || request.ip === '::ffff:127.0.0.1';
    const proto =
      isLoopbackPeer && xfProto === 'https'
        ? 'https'
        : request.protocol === 'https'
          ? 'https'
          : 'http';
    return `${proto}://${rawHost}`;
  }
  return `http://${config.host}:${config.port}`;
}

function handleUpdateError(reply: FastifyReply, err: unknown) {
  if (err instanceof UpdateError) {
    return reply.code(err.statusCode).send({
      error: err.message,
      code: err.code,
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({
    error: msg,
    code: 'INTERNAL_ERROR',
  });
}

function extractAuthorizedFeedToken(
  request: FastifyRequest,
  db: DatabaseSync,
  service: UpdatesService,
): { authorized: boolean; feedToken?: string } {
  // 1. Standard Bearer header (owner session ads_... OR feed token ufeed_...)
  const authHeader = request.headers.authorization;
  if (authHeader) {
    const sessionAuth = authenticateBearerToken(db, authHeader);
    if (sessionAuth) {
      return { authorized: true, feedToken: service.issueFeedToken().token };
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && service.verifyFeedToken(match[1]!.trim())) {
      return { authorized: true, feedToken: match[1]!.trim() };
    }
  }

  // 2. X-Update-Token header
  const headerFeedTok = request.headers['x-update-token'];
  if (typeof headerFeedTok === 'string' && service.verifyFeedToken(headerFeedTok)) {
    return { authorized: true, feedToken: headerFeedTok.trim() };
  }

  // 3. Signed query token (?token=ufeed_... or ?token=ads_...)
  const query = request.query as Record<string, unknown> | undefined;
  const queryToken = typeof query?.token === 'string' ? query.token.trim() : '';
  if (queryToken) {
    if (service.verifyFeedToken(queryToken)) {
      return { authorized: true, feedToken: queryToken };
    }
    if (authenticateBearerToken(db, `Bearer ${queryToken}`)) {
      return { authorized: true, feedToken: service.issueFeedToken().token };
    }
  }

  return { authorized: false };
}

/**
 * Registers public client updater manifest & artifact feed routes.
 *
 * Feeds and artifacts are public: every artifact is SHA-256 + Ed25519 signed and clients verify
 * signatures before installing, and the Firefox `update_url` baked into AMO-signed builds cannot
 * carry a per-user token. A valid owner session or feed token (`ufeed_...`) is still honoured and
 * propagated into locally served artifact URLs; a missing, expired or invalid token is treated as
 * anonymous rather than rejected, so clients holding stale tokens keep receiving updates.
 * Owner administration endpoints (`updatesRoutes`) remain authenticated.
 */
export async function registerUpdateFeedRoutes(
  app: FastifyInstance,
  opts: { db: DatabaseSync; config: ServerConfig; updatesService: UpdatesService },
): Promise<void> {
  const { db, config, updatesService } = opts;

  await app.register(
    async (feedApp) => {
      const feedTokensByReq = new WeakMap<FastifyRequest, string>();

      feedApp.addHook('preHandler', async (request) => {
        const check = extractAuthorizedFeedToken(request, db, updatesService);
        if (check.authorized && check.feedToken) {
          feedTokensByReq.set(request, check.feedToken);
        }
      });

      feedApp.get<{ Querystring: { currentVersion?: string; token?: string } }>(
        '/feeds/tauri',
        async (request, reply) => {
          try {
            const origin = resolveRequestBaseOrigin(request, config);
            const tok = feedTokensByReq.get(request);
            const manifest = updatesService.getTauriFeed(
              origin,
              request.query.currentVersion,
              tok,
            );
            if (!manifest) {
              return reply.code(204).send();
            }
            return reply.send(manifest);
          } catch (err) {
            return handleUpdateError(reply, err);
          }
        },
      );

      feedApp.get<{
        Params: { target: string; arch: string; currentVersion: string };
      }>('/feeds/tauri/:target/:arch/:currentVersion', async (request, reply) => {
        try {
          const origin = resolveRequestBaseOrigin(request, config);
          const tok = feedTokensByReq.get(request);
          const manifest = updatesService.getTauriFeed(
            origin,
            request.params.currentVersion,
            tok,
          );
          if (!manifest) {
            return reply.code(204).send();
          }
          return reply.send(manifest);
        } catch (err) {
          return handleUpdateError(reply, err);
        }
      });

      feedApp.get('/feeds/android', async (request, reply) => {
        try {
          const origin = resolveRequestBaseOrigin(request, config);
          const tok = feedTokensByReq.get(request);
          const manifest = updatesService.getAndroidFeed(origin, tok);
          if (!manifest) {
            return reply.code(204).send();
          }
          return reply.send(manifest);
        } catch (err) {
          return handleUpdateError(reply, err);
        }
      });

      feedApp.get('/feeds/firefox/updates.json', async (request, reply) => {
        try {
          const origin = resolveRequestBaseOrigin(request, config);
          const tok = feedTokensByReq.get(request);
          const manifest = updatesService.getFirefoxFeed(origin, tok);
          return reply.send(manifest);
        } catch (err) {
          return handleUpdateError(reply, err);
        }
      });

      feedApp.get<{ Params: { platform: string; filename: string } }>(
        '/artifacts/:platform/:filename',
        async (request, reply) => {
          try {
            const resolved = updatesService.resolveVerifiedArtifactForDownload(
              request.params.platform,
              request.params.filename,
            );
            const stat = fs.statSync(resolved.filePath);
            reply
              .header('Content-Type', resolved.contentType)
              .header('Content-Length', String(stat.size))
              .header('X-Artifact-Sha256', resolved.artifact.sha256)
              .header('X-Artifact-Signature', resolved.artifact.ed25519Signature);
            return reply.send(fs.createReadStream(resolved.filePath));
          } catch (err) {
            return handleUpdateError(reply, err);
          }
        },
      );
    },
    { prefix: '/api/v1/updates' },
  );
}

/**
 * Registers owner-protected `/api/v1/updates/*` administration endpoints.
 */
export async function updatesRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext & { updatesService?: UpdatesService },
): Promise<void> {
  const service = opts.updatesService ?? new UpdatesService(opts.db, opts.config);

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'updates' });
  });

  fastify.get('/status', async (request, reply) => {
    try {
      const origin = resolveRequestBaseOrigin(request, opts.config);
      const status = await service.getStatus(origin);
      return reply.send(status);
    } catch (err) {
      return handleUpdateError(reply, err);
    }
  });

  const handleUpdateConfig = async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = configPatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid update configuration payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const origin = resolveRequestBaseOrigin(request, opts.config);
      const status = await service.updateConfig(
        parsed.data as UpdateConfigPatchRequest,
        origin,
      );
      return reply.send(status);
    } catch (err) {
      return handleUpdateError(reply, err);
    }
  };

  fastify.put('/config', handleUpdateConfig);
  fastify.patch('/config', handleUpdateConfig);

  fastify.post('/check', async (request, reply) => {
    const parsed = checkRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid update check payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const origin = resolveRequestBaseOrigin(request, opts.config);
      const status = await service.checkForUpdates(
        parsed.data as UpdateCheckRequest,
        origin,
      );
      return reply.send(status);
    } catch (err) {
      return handleUpdateError(reply, err);
    }
  });

  fastify.post('/server/apply', async (request, reply) => {
    const parsed = serverApplySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid server update apply payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const result = await service.applyServerUpdate(parsed.data as ServerApplyRequest);
      if (!result.ok) {
        return reply.code(500).send(result);
      }
      return reply.send(result);
    } catch (err) {
      return handleUpdateError(reply, err);
    }
  });

  fastify.get<{ Querystring: { limit?: string } }>('/history', async (request, reply) => {
    try {
      const rawLimit = request.query.limit ? Number(request.query.limit) : 50;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
      return reply.send({ history: service.getHistory(limit) });
    } catch (err) {
      return handleUpdateError(reply, err);
    }
  });

  fastify.post<{ Body?: { ttlHours?: number } }>('/feed-token', async (request, reply) => {
    const ttlHours = Math.max(1, Math.min(24 * 90, Number(request.body?.ttlHours ?? 168) || 168));
    const issued = service.issueFeedToken(ttlHours * 60 * 60 * 1000);
    const channel: UpdateChannel = (await service.getStatus()).channel;
    return reply.code(201).send({
      ...issued,
      channel,
    });
  });
}
