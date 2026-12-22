import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { HealthResponse } from '@adstratica/shared';
import { resolveServerConfig, type ServerConfig } from './config.js';
import { initDatabase } from './db/index.js';
import { RateLimiter, resolveClientIp } from './auth/rateLimit.js';
import { authenticateBearerToken, createRequireAuthHook } from './auth/tokens.js';
import { registerProtectedAuthRoutes, registerPublicAuthRoutes } from './auth/routes.js';
import { VaultService } from './vault/syncService.js';
import { registerVaultRoutes } from './vault/routes.js';
import { calendarRoutes, mihogarRoutes } from './modules/mihogar/routes.js';
import { didRoutes } from './modules/did/routes.js';
import { financeRoutes } from './modules/finance/routes.js';
import { mindspaceRoutes } from './modules/mindspace/routes.js';
import { copilotRoutes } from './modules/copilot/routes.js';
import { relationshipsRoutes } from './modules/relationships/routes.js';
import { discordRoutes } from './modules/discord/routes.js';
import { registerUpdateFeedRoutes, updatesRoutes } from './modules/updates/routes.js';
import { UpdatesService } from './modules/updates/service.js';
import { publishingRoutes, registerPublicPublishingRoutes } from './modules/publishing/routes.js';

export interface AdstraticaAppContext {
  app: FastifyInstance;
  db: DatabaseSync;
  vaultService: VaultService;
  updatesService: UpdatesService;
  config: ServerConfig;
}

const PUBLIC_API_PATHS = new Set([
  '/api/v1/health',
  '/api/v1/auth/status',
  '/api/v1/auth/setup',
  '/api/v1/auth/login',
]);

const EXACT_ALLOWED_CORS_ORIGINS = new Set([
  'http://localhost',
  'https://localhost',
  'http://127.0.0.1',
  'https://127.0.0.1',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'capacitor://localhost',
]);

function normalizeUrlPathname(rawUrl: string): string {
  const pathOnly = rawUrl.split('?')[0].split('#')[0];
  let decoded = pathOnly;
  for (let i = 0; i < 2; i += 1) {
    const next = decoded.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
    if (next === decoded) break;
    decoded = next;
  }
  const slashed = decoded.replace(/\\/g, '/').replace(/\/+/g, '/');
  const anchored = slashed.startsWith('/') ? slashed : `/${slashed}`;
  return path.posix.normalize(anchored).replace(/\/+/g, '/').toLowerCase();
}

function isApiRequestUrl(rawUrl: string): boolean {
  const norm = normalizeUrlPathname(rawUrl);
  return norm === '/api' || norm.startsWith('/api/');
}

function isAllowedCorsOrigin(origin: string, configuredOrigins: Set<string>): boolean {
  if (EXACT_ALLOWED_CORS_ORIGINS.has(origin) || configuredOrigins.has(origin)) {
    return true;
  }
  return (
    /^https?:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(origin) ||
    /^moz-extension:\/\/[0-9a-f-]+$/i.test(origin)
  );
}

export async function buildServer(
  overrides?: Partial<ServerConfig>,
): Promise<AdstraticaAppContext> {
  const config = resolveServerConfig(overrides);
  const startedAtMs = Date.now();
  const configuredCorsOrigins = new Set(
    (process.env.ADSTRATICA_CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

  const app = Fastify({
    logger: false,
    bodyLimit: 5 * 1024 * 1024,
    trustProxy: false,
  });

  await app.register(fastifyWebsocket);

  app.addHook('onRoute', (routeOptions) => {
    const opts = routeOptions as { websocket?: boolean; wsHandler?: unknown; config?: Record<string, unknown> };
    if (opts.websocket || opts.wsHandler) {
      opts.config = {
        ...opts.config,
        isWebsocketRoute: true,
      };
    }
  });

  const db = initDatabase(config.dbPath);
  const vaultService = new VaultService(db, config);
  const updatesService = new UpdatesService(db, config);
  const rateLimiter = new RateLimiter();
  const requireAuth = createRequireAuthHook(db);

  // Sync existing vault + TTRPG non-fatally at startup
  await vaultService.sync({ importTtrpg: true });
  if (config.enableWatcher) {
    vaultService.startWatcher();
  }

  // Global security headers + general API rate limit
  app.addHook('onRequest', async (request, reply) => {
    if (isApiRequestUrl(request.url)) {
      const ip = resolveClientIp(request);
      const check = rateLimiter.checkGeneral(ip);
      if (!check.allowed) {
        await reply
          .header('Retry-After', String(check.retryAfterSec))
          .code(429)
          .send({
            error: 'Rate limit exceeded',
            code: 'RATE_LIMITED',
            retryAfterSec: check.retryAfterSec,
          });
        return;
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    if (isApiRequestUrl(request.url)) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // Restrict CORS origin reflection to safe local/native/configured origins
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (origin) {
      reply.header('Vary', 'Origin');
      if (isAllowedCorsOrigin(origin, configuredCorsOrigins)) {
        reply.header('Access-Control-Allow-Origin', origin);
        reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range, X-Share-Passphrase');
        reply.header('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
        reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    }
    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  // Reject WebSocket upgrade attempts on routes without a WS handler before @fastify/websocket upgrades
  app.addHook('preHandler', async (request, reply) => {
    const isWsAttempt =
      Boolean((request as { ws?: boolean }).ws) ||
      request.headers.upgrade?.toLowerCase() === 'websocket';
    if (!isWsAttempt) return;

    const routeCfg = request.routeOptions?.config as { isWebsocketRoute?: boolean } | undefined;
    if (routeCfg?.isWebsocketRoute) return;

    const normPath = normalizeUrlPathname(request.url);
    if (isApiRequestUrl(request.url) && !PUBLIC_API_PATHS.has(normPath)) {
      const auth = authenticateBearerToken(db, request.headers.authorization);
      if (!auth) {
        return reply.code(401).send({
          error: 'Authentication required',
          code: 'UNAUTHORIZED',
        });
      }
    }

    return reply.code(426).send({
      error: 'WebSocket upgrade is not supported on this route',
      code: 'UPGRADE_NOT_SUPPORTED',
    });
  });

  // Public routes (strictly limited to health, status, setup, login)
  app.get('/api/v1/health', async (_request, reply) => {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    const payload: HealthResponse = {
      status: 'ok',
      version: config.serverVersion,
      initialized: Number(row.cnt) > 0,
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
    };
    return reply.send(payload);
  });

  registerPublicAuthRoutes(app, { db, config, rateLimiter });
  await registerUpdateFeedRoutes(app, { db, config, updatesService });
  await registerPublicPublishingRoutes(app, { db, vaultService, config });

  // Protected /api/v1 scope
  await app.register(async (protectedApp) => {
    protectedApp.addHook('preHandler', requireAuth);

    registerProtectedAuthRoutes(protectedApp, { db, config, rateLimiter });
    registerVaultRoutes(protectedApp, { vaultService });

    const moduleCtx = { db, vaultService, config };
    await protectedApp.register(mihogarRoutes, { prefix: '/api/v1/mihogar', ...moduleCtx });
    await protectedApp.register(calendarRoutes, { prefix: '/api/v1/calendar', ...moduleCtx });
    await protectedApp.register(didRoutes, { prefix: '/api/v1/did', ...moduleCtx });
    await protectedApp.register(financeRoutes, { prefix: '/api/v1/finance', ...moduleCtx });
    await protectedApp.register(mindspaceRoutes, { prefix: '/api/v1/mindspace', ...moduleCtx });
    await protectedApp.register(copilotRoutes, { prefix: '/api/v1/copilot', ...moduleCtx });
    await protectedApp.register(relationshipsRoutes, {
      prefix: '/api/v1/relationships',
      ...moduleCtx,
    });
    await protectedApp.register(discordRoutes, {
      prefix: '/api/v1/discord',
      ...moduleCtx,
    });
    await protectedApp.register(updatesRoutes, {
      prefix: '/api/v1/updates',
      ...moduleCtx,
      updatesService,
    });
    await protectedApp.register(publishingRoutes, {
      prefix: '/api/v1/publishing',
      ...moduleCtx,
    });

    protectedApp.all('/api/*', async (_request, reply) => {
      return reply.code(404).send({ error: 'Not Found', code: 'NOT_FOUND' });
    });
  });

  const handleNotFound = async (
    request: FastifyRequest,
    reply: FastifyReply,
    serveSpa: boolean,
  ) => {
    const isWsAttempt =
      Boolean((request as { ws?: boolean }).ws) ||
      request.headers.upgrade?.toLowerCase() === 'websocket';

    if (isApiRequestUrl(request.url)) {
      const auth = authenticateBearerToken(db, request.headers.authorization);
      if (!auth) {
        return reply.code(401).send({
          error: 'Authentication required',
          code: 'UNAUTHORIZED',
        });
      }
      if (isWsAttempt) {
        return reply.code(426).send({
          error: 'WebSocket upgrade is not supported on this route',
          code: 'UPGRADE_NOT_SUPPORTED',
        });
      }
      return reply.code(404).send({ error: 'Not Found', code: 'NOT_FOUND' });
    }

    if (isWsAttempt) {
      return reply.code(426).send({
        error: 'WebSocket upgrade is not supported on this route',
        code: 'UPGRADE_NOT_SUPPORTED',
      });
    }

    // Only client-side routes get the SPA shell; missing files (hashed assets, *.js, *.png, ...)
    // must 404 so a stale or broken bundle fails loudly instead of rendering a blank page.
    const pathname = request.url.split('?')[0] ?? '';
    const looksLikeFile = pathname.startsWith('/assets/') || /\.[a-z0-9]{1,8}$/i.test(pathname);
    if (serveSpa && request.method === 'GET' && !looksLikeFile) {
      const indexPath = path.join(config.webDistDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexPath, 'utf8'));
      }
    }
    return reply.code(404).send({ error: 'Not Found' });
  };

  // Serve built web app if available
  if (fs.existsSync(config.webDistDir)) {
    // wildcard: true resolves files per request. With `wildcard: false` @fastify/static snapshots the
    // directory at startup, so a rebuilt or OTA-swapped web bundle (new hashed asset names) is never
    // served and the SPA fallback answers asset requests with index.html -> blank page.
    // Never let the static catch-all answer API-looking paths (//api, /API, /%61pi, /foo/../api):
    // they must reach handleNotFound, which enforces auth (401 + no-store) instead of a 403/HTML.
    app.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.url === '/*' && isApiRequestUrl(request.url)) {
        return handleNotFound(request, reply, false);
      }
    });
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: '/',
      wildcard: true,
    });

    app.setNotFoundHandler(async (request, reply) => handleNotFound(request, reply, true));
  } else {
    app.setNotFoundHandler(async (request, reply) => handleNotFound(request, reply, false));
  }

  app.addHook('onClose', async () => {
    vaultService.stopWatcher();
    db.close();
  });

  return { app, db, vaultService, updatesService, config };
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const { app, config } = await buildServer();
  await app.listen({ port: config.port, host: config.host });
  console.log(`Adstratica server listening on http://${config.host}:${config.port}`);
}
