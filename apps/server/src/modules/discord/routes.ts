import fastifyMultipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  DiscordQueryDslError,
  getDiscordQueryCompletions,
  queryToGuiFilter,
  type CreateDiscordScanRuleRequest,
  type DiscordCatalogKind,
  type DiscordCatalogSyncItem,
  type DiscordCopilotMode,
  type DiscordIngestRequest,
  type DiscordNormalizedMessage,
  type DiscordPairingTokenResponse,
  type DiscordProfileProposalStatus,
  type UpdateDiscordConfigRequest,
  type UpdateDiscordScanRuleRequest,
} from '@adstratica/shared';
import { createSession } from '../../auth/tokens.js';
import { VaultPathError } from '../../vault/syncService.js';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { DiscordJobEventHub, DiscordModuleError, DiscordService } from './service.js';
import { DiscordZipParseError } from './zipParser.js';

const MAX_ZIP_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB

const modeSchema = z.enum([
  'note_taking',
  'knowledge_saving',
  'person_profile_editing',
  'ttrpg_mode',
  'custom',
]);

const sourceSchema = z.enum([
  'discord_app',
  'firefox_extension',
  'data_package_zip',
  'manual',
]);

const catalogKindSchema = z.enum(['guild', 'channel', 'thread', 'dm', 'user']);

const configUpdateSchema = z.object({
  botToken: z.string().nullable().optional(),
  applicationId: z.string().nullable().optional(),
  guildBotEnabled: z.boolean().optional(),
  userInstallEnabled: z.boolean().optional(),
  defaultMode: modeSchema.optional(),
  defaultProfileId: z.string().nullable().optional(),
  defaultTargetNote: z.string().nullable().optional(),
  defaultLayerId: z.string().nullable().optional(),
  autoApplyProfileDiffs: z.boolean().optional(),
});

const catalogSyncSchema = z.object({
  items: z.array(
    z.object({
      kind: catalogKindSchema,
      externalId: z.string().trim().min(1),
      name: z.string().trim().min(1),
      parentId: z.string().nullable().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

const createRuleSchema = z.object({
  name: z.string().trim().min(1, 'Rule name is required'),
  description: z.string().optional(),
  queryDsl: z.string().trim().min(1, 'Query DSL is required'),
  mode: modeSchema,
  profileId: z.string().nullable().optional(),
  targetNotePath: z.string().nullable().optional(),
  targetLayerId: z.string().nullable().optional(),
  autoApplyProfileDiffs: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const updateRuleSchema = createRuleSchema.partial();

const normalizedMessageSchema = z.object({
  messageId: z.string().trim().min(1),
  channelId: z.string().trim().min(1),
  channelName: z.string().optional(),
  guildId: z.string().nullable().optional(),
  guildName: z.string().nullable().optional(),
  threadId: z.string().nullable().optional(),
  threadName: z.string().nullable().optional(),
  isDm: z.boolean().optional(),
  authorId: z.string().trim().min(1),
  authorUsername: z.string().trim().min(1),
  authorDisplayName: z.string().optional(),
  authorNickname: z.string().optional(),
  authorIsBot: z.boolean().optional(),
  content: z.string(),
  timestampMs: z.number().finite(),
  timestamp: z.string().optional(),
  editedTimestampMs: z.number().finite().nullable().optional(),
  attachments: z
    .array(
      z.object({
        id: z.string(),
        filename: z.string(),
        url: z.string().optional(),
        contentType: z.string().optional(),
        size: z.number().optional(),
      }),
    )
    .optional(),
  embeds: z
    .array(
      z.object({
        title: z.string().optional(),
        description: z.string().optional(),
        url: z.string().optional(),
      }),
    )
    .optional(),
  reactions: z
    .array(
      z.object({
        emoji: z.string(),
        count: z.number(),
        users: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  mentions: z
    .array(
      z.object({
        id: z.string(),
        username: z.string().optional(),
        displayName: z.string().optional(),
      }),
    )
    .optional(),
  replyToMessageId: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
  isThreadStarter: z.boolean().optional(),
  jumpUrl: z.string().optional(),
});

const ingestRequestSchema = z.object({
  source: sourceSchema,
  ruleId: z.string().nullable().optional(),
  mode: modeSchema.optional(),
  profileId: z.string().nullable().optional(),
  queryDsl: z.string().nullable().optional(),
  targetNotePath: z.string().nullable().optional(),
  targetLayerId: z.string().nullable().optional(),
  autoApplyProfileDiffs: z.boolean().optional(),
  messages: z.array(normalizedMessageSchema),
});

const zipJsonIngestSchema = z.object({
  zipBase64: z.string().min(1, 'zipBase64 is required'),
  ruleId: z.string().nullable().optional(),
  mode: modeSchema.optional(),
  profileId: z.string().nullable().optional(),
  queryDsl: z.string().nullable().optional(),
  targetNotePath: z.string().nullable().optional(),
  targetLayerId: z.string().nullable().optional(),
  autoApplyProfileDiffs: z.boolean().optional(),
});

function handleDiscordError(reply: FastifyReply, err: unknown) {
  if (err instanceof DiscordQueryDslError) {
    return reply.code(400).send({
      error: err.message,
      code: err.code,
      position: err.position,
    });
  }
  if (err instanceof VaultPathError) {
    return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
  }
  if (err instanceof DiscordZipParseError) {
    return reply.code(err.statusCode).send({ error: err.message, code: 'ZIP_PARSE_ERROR' });
  }
  if (err instanceof DiscordModuleError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: msg, code: 'INTERNAL_ERROR' });
}

function isAllowedSseOrigin(origin: string): boolean {
  const configured = new Set(
    (process.env.ADSTRATICA_CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (
    configured.has(origin) ||
    origin === 'http://localhost' ||
    origin === 'https://localhost' ||
    origin === 'http://127.0.0.1' ||
    origin === 'https://127.0.0.1' ||
    origin === 'tauri://localhost' ||
    origin === 'http://tauri.localhost' ||
    origin === 'https://tauri.localhost' ||
    origin === 'capacitor://localhost'
  ) {
    return true;
  }
  return (
    /^https?:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(origin) ||
    /^moz-extension:\/\/[0-9a-f-]+$/i.test(origin)
  );
}

export async function discordRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const hub = new DiscordJobEventHub();
  const service = new DiscordService(opts.db, opts.vaultService, opts.config, hub);

  await fastify.register(fastifyMultipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: MAX_ZIP_UPLOAD_BYTES,
      files: 1,
      fields: 16,
      fieldSize: 256 * 1024,
    },
  });

  fastify.addHook('onClose', async () => {
    hub.closeAll();
  });

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'discord', phase: 7 });
  });

  // ==================== Config & Pairing Token ====================

  fastify.get('/config', async (_request, reply) => {
    return reply.send(service.getConfig());
  });

  fastify.put('/config', async (request, reply) => {
    const parsed = configUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid Discord config payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = service.updateConfig(parsed.data as UpdateDiscordConfigRequest);
      return reply.send(updated);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });

  fastify.post<{ Body?: { label?: string; ttlDays?: number } }>(
    '/pairing-token',
    async (request, reply) => {
      if (!request.authUser) {
        return reply.code(401).send({ error: 'Authentication required', code: 'UNAUTHORIZED' });
      }
      const rawLabel = typeof request.body?.label === 'string' ? request.body.label.trim() : '';
      const label = rawLabel || 'Discord Bridge (Firefox Extension / Bot)';
      const ttlDays = Math.max(1, Math.min(365, Number(request.body?.ttlDays ?? 90) || 90));
      const ttlMs = ttlDays * 24 * 60 * 60 * 1000;
      const created = createSession(opts.db, request.authUser.id, ttlMs, label);
      const response: DiscordPairingTokenResponse = {
        token: created.token,
        sessionId: created.sessionId,
        label,
        expiresAtMs: created.expiresAtMs,
      };
      return reply.code(201).send(response);
    },
  );

  // ==================== Catalog ====================

  fastify.get<{ Querystring: { kind?: string } }>('/catalog', async (request, reply) => {
    const rawKind = request.query.kind?.trim();
    const kind =
      rawKind && catalogKindSchema.safeParse(rawKind).success
        ? (rawKind as DiscordCatalogKind)
        : undefined;
    return reply.send({
      entries: service.listCatalog(kind),
      autocomplete: service.getAutocompleteCatalog(),
    });
  });

  fastify.post('/catalog/sync', async (request, reply) => {
    const parsed = catalogSyncSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid catalog sync payload',
        code: 'VALIDATION_ERROR',
      });
    }
    const result = service.syncCatalog(parsed.data.items as DiscordCatalogSyncItem[]);
    return reply.send(result);
  });

  // ==================== DSL Validate & Live Autocomplete ====================

  fastify.post<{ Body?: { query?: string } }>('/dsl/validate', async (request, reply) => {
    const query = typeof request.body?.query === 'string' ? request.body.query : '';
    const result = queryToGuiFilter(query);
    if (!result.ok) {
      return reply.code(400).send(result);
    }
    return reply.send(result);
  });

  fastify.post<{ Body?: { query?: string; cursor?: number } }>(
    '/dsl/autocomplete',
    async (request, reply) => {
      const query = typeof request.body?.query === 'string' ? request.body.query : '';
      const cursor =
        typeof request.body?.cursor === 'number' ? request.body.cursor : query.length;
      const catalog = service.getAutocompleteCatalog();
      const completions = getDiscordQueryCompletions(query, cursor, catalog);
      return reply.send(completions);
    },
  );

  // ==================== Scan Rules CRUD ====================

  fastify.get('/rules', async (_request, reply) => {
    return reply.send({ rules: service.listRules() });
  });

  fastify.post('/rules', async (request, reply) => {
    const parsed = createRuleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid scan rule payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = service.createRule(parsed.data as CreateDiscordScanRuleRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });

  const handleUpdateRule = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateRuleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid scan rule update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = service.updateRule(
        request.params.id,
        parsed.data as UpdateDiscordScanRuleRequest,
      );
      return reply.send(updated);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/rules/:id', handleUpdateRule);
  fastify.patch<{ Params: { id: string } }>('/rules/:id', handleUpdateRule);

  fastify.delete<{ Params: { id: string } }>('/rules/:id', async (request, reply) => {
    const deleted = service.deleteRule(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Scan rule not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Ingestion (Normalized Batch & Data Package ZIP) ====================

  fastify.post('/ingest', async (request, reply) => {
    const parsed = ingestRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid ingest payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const result = await service.ingestMessages({
        ...parsed.data,
        messages: parsed.data.messages as DiscordNormalizedMessage[],
      } as DiscordIngestRequest);
      return reply.code(201).send(result);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });

  fastify.post('/ingest/zip', async (request, reply) => {
    try {
      const ct = (request.headers['content-type'] ?? '').toLowerCase();
      if (ct.includes('multipart/form-data')) {
        const parts = request.parts();
        let zipBuf: Buffer | null = null;
        const fields: Record<string, string> = {};
        for await (const part of parts) {
          if (part.type === 'file') {
            zipBuf = await part.toBuffer();
          } else {
            fields[part.fieldname] = String(part.value ?? '');
          }
        }
        if (!zipBuf || zipBuf.length === 0) {
          return reply.code(400).send({ error: 'Missing ZIP file upload', code: 'MISSING_FILE' });
        }
        const modeVal = fields.mode && modeSchema.safeParse(fields.mode).success
          ? (fields.mode as DiscordCopilotMode)
          : undefined;
        const result = await service.ingestDataPackageZip(zipBuf, {
          ruleId: fields.ruleId || null,
          mode: modeVal,
          profileId: fields.profileId || null,
          queryDsl: fields.queryDsl || null,
          targetNotePath: fields.targetNotePath || null,
          targetLayerId: fields.targetLayerId || null,
          autoApplyProfileDiffs:
            fields.autoApplyProfileDiffs === 'true' || fields.autoApplyProfileDiffs === '1',
        });
        return reply.code(201).send(result);
      }

      const parsed = zipJsonIngestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid ZIP ingest payload',
          code: 'VALIDATION_ERROR',
        });
      }
      const zipBuf = Buffer.from(parsed.data.zipBase64, 'base64');
      const result = await service.ingestDataPackageZip(zipBuf, {
        ruleId: parsed.data.ruleId,
        mode: parsed.data.mode,
        profileId: parsed.data.profileId,
        queryDsl: parsed.data.queryDsl,
        targetNotePath: parsed.data.targetNotePath,
        targetLayerId: parsed.data.targetLayerId,
        autoApplyProfileDiffs: parsed.data.autoApplyProfileDiffs,
      });
      return reply.code(201).send(result);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });

  // ==================== Scan Jobs & Live SSE ====================

  fastify.get<{ Querystring: { limit?: string } }>('/jobs', async (request, reply) => {
    const limit = request.query.limit ? Number(request.query.limit) : 50;
    return reply.send({ jobs: service.listJobs(Number.isFinite(limit) ? limit : 50) });
  });

  fastify.get<{ Params: { id: string } }>('/jobs/:id', async (request, reply) => {
    const job = service.getJob(request.params.id);
    if (!job) {
      return reply.code(404).send({ error: 'Scan job not found', code: 'NOT_FOUND' });
    }
    return reply.send(job);
  });

  fastify.get<{ Params: { id: string } }>('/jobs/:id/events', async (request, reply) => {
    const jobId = request.params.id;
    const job = jobId === 'all' ? null : service.getJob(jobId);
    if (jobId !== 'all' && !job) {
      return reply.code(404).send({ error: 'Scan job not found', code: 'NOT_FOUND' });
    }

    reply.hijack();
    const res = reply.raw;
    const origin = request.headers.origin;
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    };
    if (origin) {
      headers.Vary = 'Origin';
      if (isAllowedSseOrigin(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
      }
    }
    res.writeHead(200, headers);

    if (job) {
      res.write(`event: snapshot\ndata: ${JSON.stringify({ job })}\n\n`);
      if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
        res.end();
        return;
      }
    } else {
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    }

    const subKey = jobId === 'all' ? '*' : jobId;
    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.write(`: ping\n\n`);
        } catch {
          // ignore
        }
      }
    }, 20_000);

    const cleanup = () => {
      clearInterval(keepalive);
      hub.remove(subKey, res, cleanup);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    };

    hub.add(subKey, res, cleanup);
    request.raw.on('close', cleanup);
  });

  // ==================== Person Profile Proposals (Review Queue) ====================

  fastify.get<{ Querystring: { status?: string } }>('/proposals', async (request, reply) => {
    const raw = request.query.status?.trim();
    const validStatuses = new Set(['pending', 'approved', 'rejected', 'applied']);
    const status =
      raw && validStatuses.has(raw) ? (raw as DiscordProfileProposalStatus) : undefined;
    return reply.send({ proposals: service.listProposals(status) });
  });

  fastify.post<{ Params: { id: string } }>('/proposals/:id/approve', async (request, reply) => {
    try {
      const result = await service.approveProposal(request.params.id);
      return reply.send(result);
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });

  fastify.post<{ Params: { id: string } }>('/proposals/:id/reject', async (request, reply) => {
    try {
      const proposal = service.rejectProposal(request.params.id);
      return reply.send({ proposal });
    } catch (err) {
      return handleDiscordError(reply, err);
    }
  });
}
