import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  CreatePublishedShareRequest,
  UpdatePublishedShareRequest,
} from '@adstratica/shared';
import { RateLimiter, resolveClientIp } from '../../auth/rateLimit.js';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { PublishingError, PublishingService } from './service.js';

const createShareSchema = z.object({
  layerId: z.string().trim().min(1, 'layerId is required'),
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  slug: z.string().trim().min(4).max(64).optional(),
  passphrase: z.string().max(256).optional(),
  isPublished: z.boolean().optional(),
  allowFloatingNotes: z.boolean().optional(),
  includeCalendarCards: z.boolean().optional(),
  includeDiagrams: z.boolean().optional(),
  includeManimSnapshots: z.boolean().optional(),
  expiresAtMs: z.number().finite().positive().nullable().optional(),
});

const updateShareSchema = z.object({
  title: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  isPublished: z.boolean().optional(),
  passphrase: z.string().max(256).nullable().optional(),
  allowFloatingNotes: z.boolean().optional(),
  includeCalendarCards: z.boolean().optional(),
  includeDiagrams: z.boolean().optional(),
  includeManimSnapshots: z.boolean().optional(),
  expiresAtMs: z.number().finite().positive().nullable().optional(),
});

const unlockShareSchema = z.object({
  passphrase: z.string().max(256),
});

const listSharesQuerySchema = z.object({
  layerId: z.string().trim().min(1).optional(),
});

function handlePublishingError(reply: FastifyReply, err: unknown) {
  if (err instanceof PublishingError) {
    return reply.code(err.statusCode).send({
      error: err.message,
      code: err.code,
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: msg, code: 'INTERNAL_ERROR' });
}

/**
 * Registers owner-protected `/api/v1/publishing/*` management routes.
 */
export async function publishingRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const service = new PublishingService(opts.db, opts.vaultService, opts.config);

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'publishing' });
  });

  fastify.get('/shares', async (request, reply) => {
    const parsed = listSharesQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid query parameters',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const shares = service.listShares(parsed.data.layerId);
      return reply.send({ shares });
    } catch (err) {
      return handlePublishingError(reply, err);
    }
  });

  fastify.post('/shares', async (request, reply) => {
    const parsed = createShareSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid share payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const share = service.createShare(parsed.data as CreatePublishedShareRequest);
      return reply.code(201).send({ share, id: share.id });
    } catch (err) {
      return handlePublishingError(reply, err);
    }
  });

  const handleUpdateShare = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const parsed = updateShareSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid share update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const share = service.updateShare(id, parsed.data as UpdatePublishedShareRequest);
      return reply.send({ share, id: share.id });
    } catch (err) {
      return handlePublishingError(reply, err);
    }
  };

  fastify.patch('/shares/:id', handleUpdateShare);
  fastify.put('/shares/:id', handleUpdateShare);

  fastify.delete('/shares/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = service.deleteShare(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Published share not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handlePublishingError(reply, err);
    }
  });
}

/**
 * Registers unauthenticated read-only `/api/v1/public/shares/*` routes
 * with an isolated RateLimiter instance for passphrase verification.
 */
export async function registerPublicPublishingRoutes(
  app: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const service = new PublishingService(opts.db, opts.vaultService, opts.config);
  const shareRateLimiter = new RateLimiter();

  await app.register(
    async (publicApp) => {
      publicApp.get<{ Params: { slug: string } }>(
        '/shares/:slug',
        async (request, reply) => {
          const slug = request.params.slug;
          const ip = resolveClientIp(request);

          const burst = shareRateLimiter.checkAuthBurst(ip);
          if (!burst.allowed) {
            return reply
              .header('Retry-After', String(burst.retryAfterSec))
              .code(429)
              .send({
                error: 'Too many requests',
                code: 'RATE_LIMITED',
                retryAfterSec: burst.retryAfterSec,
              });
          }

          const meta = service.getShareAccessMeta(slug);
          if (meta.found && !meta.expired && meta.requirePassphrase) {
            const lockout = shareRateLimiter.checkLoginLockout(ip, slug);
            if (!lockout.allowed) {
              return reply
                .header('Retry-After', String(lockout.retryAfterSec))
                .code(429)
                .send({
                  error: 'Too many failed passphrase attempts. Please try again later.',
                  code: 'RATE_LIMITED',
                  retryAfterSec: lockout.retryAfterSec,
                });
            }
          }

          const headerPass = request.headers['x-share-passphrase'];
          const passphrase = typeof headerPass === 'string' ? headerPass : undefined;

          try {
            const payload = service.resolvePublicShare(slug, passphrase);
            if (meta.requirePassphrase) {
              shareRateLimiter.resetLoginFailures(ip, slug);
            }
            return reply.send(payload);
          } catch (err) {
            if (err instanceof PublishingError && err.code === 'INVALID_PASSPHRASE') {
              shareRateLimiter.recordLoginFailure(ip, slug);
            }
            return handlePublishingError(reply, err);
          }
        },
      );

      publicApp.post<{ Params: { slug: string } }>(
        '/shares/:slug/unlock',
        async (request, reply) => {
          const slug = request.params.slug;
          const ip = resolveClientIp(request);

          const burst = shareRateLimiter.checkAuthBurst(ip);
          if (!burst.allowed) {
            return reply
              .header('Retry-After', String(burst.retryAfterSec))
              .code(429)
              .send({
                error: 'Too many requests',
                code: 'RATE_LIMITED',
                retryAfterSec: burst.retryAfterSec,
              });
          }

          const meta = service.getShareAccessMeta(slug);
          if (meta.found && !meta.expired && meta.requirePassphrase) {
            const lockout = shareRateLimiter.checkLoginLockout(ip, slug);
            if (!lockout.allowed) {
              return reply
                .header('Retry-After', String(lockout.retryAfterSec))
                .code(429)
                .send({
                  error: 'Too many failed passphrase attempts. Please try again later.',
                  code: 'RATE_LIMITED',
                  retryAfterSec: lockout.retryAfterSec,
                });
            }
          }

          const parsed = unlockShareSchema.safeParse(request.body ?? {});
          if (!parsed.success) {
            if (meta.found && !meta.expired && meta.requirePassphrase) {
              shareRateLimiter.recordLoginFailure(ip, slug);
            }
            return reply.code(400).send({
              error: parsed.error.issues[0]?.message ?? 'Passphrase is required',
              code: 'VALIDATION_ERROR',
            });
          }

          try {
            const payload = service.resolvePublicShare(slug, parsed.data.passphrase);
            if (meta.requirePassphrase) {
              shareRateLimiter.resetLoginFailures(ip, slug);
            }
            return reply.send(payload);
          } catch (err) {
            if (
              err instanceof PublishingError &&
              (err.code === 'INVALID_PASSPHRASE' || err.code === 'PASSPHRASE_REQUIRED')
            ) {
              shareRateLimiter.recordLoginFailure(ip, slug);
            }
            return handlePublishingError(reply, err);
          }
        },
      );
    },
    { prefix: '/api/v1/public' },
  );
}
