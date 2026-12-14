import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { computeDidAnalytics, parseAnalyticsBoundMs } from './analytics.js';
import {
  DidNotFoundError,
  DidRepository,
  DidValidationError,
  formatJournalRelPath,
  serializeJournalMarkdown,
} from './repository.js';
import { exportSimplyPluralBundle, importSimplyPluralBundle } from './simplyPlural.js';

const privacySchema = z.enum(['public', 'private', 'friends', 'trusted']);

const createAlterSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  displayName: z.string().nullable().optional(),
  pronouns: z.string().nullable().optional(),
  role: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  desc: z.string().nullable().optional(),
  color: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  birthday: z.string().nullable().optional(),
  subsystemId: z.string().nullable().optional(),
  subsystemIds: z.array(z.string()).optional(),
  privacy: privacySchema.optional(),
  isArchived: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

const updateAlterSchema = createAlterSchema.partial().extend({
  name: z.string().trim().min(1, 'Name cannot be empty').optional(),
});

const createSubsystemSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  description: z.string().nullable().optional(),
  desc: z.string().nullable().optional(),
  color: z.string().optional(),
  emoji: z.string().nullable().optional(),
  parentSubsystemId: z.string().nullable().optional(),
  memberIds: z.array(z.string()).optional(),
});

const updateSubsystemSchema = createSubsystemSchema.partial().extend({
  name: z.string().trim().min(1, 'Name cannot be empty').optional(),
});

const upsertCustomFieldSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, 'Name is required'),
  type: z.number().int().optional(),
  order: z.number().int().optional(),
});

const upsertCustomFrontSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, 'Name is required'),
  color: z.string().optional(),
  description: z.string().nullable().optional(),
  desc: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
});

const setFrontSchema = z.object({
  memberIds: z.array(z.string()).optional(),
  customFrontIds: z.array(z.string()).optional(),
  customStatus: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
});

const addRemoveFrontSchema = z.object({
  memberId: z.string().min(1).optional(),
  customFrontId: z.string().min(1).optional(),
  customStatus: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
});

const createSwitchSchema = z.object({
  memberIds: z.array(z.string()).optional(),
  customFrontIds: z.array(z.string()).optional(),
  customStatus: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  startTimeMs: z.number().finite().nonnegative(),
  endTimeMs: z.number().finite().nonnegative().nullable().optional(),
});

const updateSwitchSchema = createSwitchSchema.partial();

const createJournalSchema = z.object({
  authorMemberIds: z.array(z.string()).optional(),
  fronterIds: z.array(z.string()).optional(),
  title: z.string().trim().min(1, 'Title is required'),
  content: z.string(),
  tags: z.array(z.string()).optional(),
  mood: z.string().nullable().optional(),
  isPrivate: z.boolean().optional(),
});

const updateJournalSchema = createJournalSchema.partial().extend({
  title: z.string().trim().min(1, 'Title cannot be empty').optional(),
});

const createPollSchema = z
  .object({
    question: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).optional(),
    description: z.string().nullable().optional(),
    desc: z.string().nullable().optional(),
    allowMultiple: z.boolean().optional(),
    options: z
      .array(
        z.union([
          z.string().trim().min(1),
          z.object({
            id: z.string().optional(),
            label: z.string().trim().min(1),
          }),
        ]),
      )
      .min(1, 'At least one option is required'),
    expiresAtMs: z.number().finite().nonnegative().nullable().optional(),
  })
  .refine((v) => Boolean((v.question ?? v.name ?? '').trim()), {
    message: 'Poll question or name is required',
  });

const updatePollSchema = z.object({
  question: z.string().trim().min(1).optional(),
  description: z.string().nullable().optional(),
  isClosed: z.boolean().optional(),
  expiresAtMs: z.number().finite().nonnegative().nullable().optional(),
});

const votePollSchema = z
  .object({
    memberId: z.string().trim().min(1, 'memberId is required'),
    optionId: z.string().trim().min(1).optional(),
    option: z.string().trim().min(1).optional(),
    comment: z.string().nullable().optional(),
  })
  .refine((v) => Boolean(v.optionId || v.option), {
    message: 'optionId or option is required',
  });

function handleDidError(reply: FastifyReply, err: unknown) {
  if (err instanceof DidValidationError) {
    return reply.code(400).send({ error: err.message, code: 'VALIDATION_ERROR' });
  }
  if (err instanceof DidNotFoundError) {
    return reply.code(404).send({ error: err.message, code: 'NOT_FOUND' });
  }
  throw err;
}

export async function didRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const { db, vaultService } = opts;
  const repo = new DidRepository(db);

  async function syncJournalToVault(journalId: string): Promise<void> {
    const journal = repo.getJournal(journalId);
    if (!journal) return;
    const relPath = journal.vaultRelPath ?? formatJournalRelPath(journal.id);
    const authorNames = repo.getAuthorNamesForJournal(journal.authorMemberIds);
    const markdown = serializeJournalMarkdown(journal, authorNames);
    await vaultService.upsertNote(relPath, markdown);
  }

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'did', milestone: 'M3' });
  });

  // ==================== Alters ====================

  fastify.get<{
    Querystring: { subsystemId?: string; includeArchived?: string; q?: string };
  }>('/alters', async (request, reply) => {
    const alters = repo.listAlters({
      subsystemId: request.query.subsystemId || undefined,
      includeArchived:
        request.query.includeArchived === 'true' || request.query.includeArchived === '1',
      q: request.query.q || undefined,
    });
    return reply.send({ alters });
  });

  fastify.post('/alters', async (request, reply) => {
    const parsed = createAlterSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid alter payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = repo.createAlter(parsed.data);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/alters/:id', async (request, reply) => {
    const alter = repo.getAlter(request.params.id);
    if (!alter) {
      return reply.code(404).send({ error: 'Alter not found', code: 'NOT_FOUND' });
    }
    return reply.send(alter);
  });

  const handleUpdateAlter = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateAlterSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid alter update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.updateAlter(request.params.id, parsed.data);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/alters/:id', handleUpdateAlter);
  fastify.patch<{ Params: { id: string } }>('/alters/:id', handleUpdateAlter);

  fastify.delete<{ Params: { id: string } }>('/alters/:id', async (request, reply) => {
    const deleted = repo.deleteAlter(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Alter not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Subsystems ====================

  fastify.get('/subsystems', async (_request, reply) => {
    return reply.send({ subsystems: repo.listSubsystems() });
  });

  fastify.post('/subsystems', async (request, reply) => {
    const parsed = createSubsystemSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid subsystem payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = repo.createSubsystem(parsed.data);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/subsystems/:id', async (request, reply) => {
    const sub = repo.getSubsystem(request.params.id);
    if (!sub) {
      return reply.code(404).send({ error: 'Subsystem not found', code: 'NOT_FOUND' });
    }
    return reply.send(sub);
  });

  const handleUpdateSubsystem = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateSubsystemSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid subsystem update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.updateSubsystem(request.params.id, parsed.data);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/subsystems/:id', handleUpdateSubsystem);
  fastify.patch<{ Params: { id: string } }>('/subsystems/:id', handleUpdateSubsystem);

  fastify.delete<{ Params: { id: string } }>('/subsystems/:id', async (request, reply) => {
    const deleted = repo.deleteSubsystem(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Subsystem not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Custom Fields & Custom Fronts ====================

  fastify.get('/custom-fields', async (_request, reply) => {
    return reply.send({ customFields: repo.listCustomFields() });
  });

  fastify.post('/custom-fields', async (request, reply) => {
    const parsed = upsertCustomFieldSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid custom field payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const field = repo.upsertCustomField(parsed.data);
      return reply.code(201).send(field);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.put<{ Params: { id: string } }>('/custom-fields/:id', async (request, reply) => {
    const parsed = upsertCustomFieldSchema.safeParse({
      ...(typeof request.body === 'object' && request.body !== null ? request.body : {}),
      id: request.params.id,
    });
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid custom field payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const field = repo.upsertCustomField(parsed.data);
      return reply.send(field);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.delete<{ Params: { id: string } }>('/custom-fields/:id', async (request, reply) => {
    const deleted = repo.deleteCustomField(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Custom field not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  fastify.get('/custom-fronts', async (_request, reply) => {
    return reply.send({ customFronts: repo.listCustomFronts() });
  });

  fastify.post('/custom-fronts', async (request, reply) => {
    const parsed = upsertCustomFrontSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid custom front payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const cf = repo.upsertCustomFront({
        ...parsed.data,
        description: parsed.data.description ?? parsed.data.desc ?? null,
      });
      return reply.code(201).send(cf);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.put<{ Params: { id: string } }>('/custom-fronts/:id', async (request, reply) => {
    const parsed = upsertCustomFrontSchema.safeParse({
      ...(typeof request.body === 'object' && request.body !== null ? request.body : {}),
      id: request.params.id,
    });
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid custom front payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const cf = repo.upsertCustomFront({
        ...parsed.data,
        description: parsed.data.description ?? parsed.data.desc ?? null,
      });
      return reply.send(cf);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.delete<{ Params: { id: string } }>('/custom-fronts/:id', async (request, reply) => {
    const deleted = repo.deleteCustomFront(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Custom front not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Live Co-Fronting & Switches ====================

  fastify.get('/front', async (_request, reply) => {
    return reply.send(repo.getLiveFrontState());
  });

  fastify.post('/front', async (request, reply) => {
    const parsed = setFrontSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid front state payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const state = repo.setLiveFront(parsed.data);
      return reply.send(state);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.post('/front/add', async (request, reply) => {
    const parsed = addRemoveFrontSchema.safeParse(request.body);
    if (!parsed.success || (!parsed.data.memberId && !parsed.data.customFrontId)) {
      return reply.code(400).send({
        error: 'memberId or customFrontId is required',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const state = repo.addToFront(parsed.data);
      return reply.send(state);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.post('/front/remove', async (request, reply) => {
    const parsed = addRemoveFrontSchema.safeParse(request.body);
    if (!parsed.success || (!parsed.data.memberId && !parsed.data.customFrontId)) {
      return reply.code(400).send({
        error: 'memberId or customFrontId is required',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const state = repo.removeFromFront(parsed.data);
      return reply.send(state);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  type SwitchListQuerystring = {
    from?: string;
    to?: string;
    memberId?: string;
    subsystemId?: string;
    limit?: string;
  };

  const handleListSwitches = async (
    request: FastifyRequest<{ Querystring: SwitchListQuerystring }>,
    reply: FastifyReply,
  ) => {
    const fromMs = parseAnalyticsBoundMs(request.query.from, 'start');
    const toMs = parseAnalyticsBoundMs(request.query.to, 'end');
    if ((fromMs !== null && Number.isNaN(fromMs)) || (toMs !== null && Number.isNaN(toMs))) {
      return reply.code(400).send({
        error: 'Invalid from/to date range',
        code: 'VALIDATION_ERROR',
      });
    }
    if (fromMs !== null && toMs !== null && toMs < fromMs) {
      return reply.code(400).send({
        error: 'to cannot be earlier than from',
        code: 'VALIDATION_ERROR',
      });
    }
    const parsedLimit = request.query.limit ? Number(request.query.limit) : undefined;
    const switches = repo.listSwitches({
      fromMs,
      toMs,
      memberId: request.query.memberId || undefined,
      subsystemId: request.query.subsystemId || undefined,
      limit: parsedLimit && Number.isFinite(parsedLimit) ? Math.trunc(parsedLimit) : undefined,
    });
    return reply.send({ switches });
  };

  fastify.get<{ Querystring: SwitchListQuerystring }>('/switches', handleListSwitches);
  fastify.get<{ Querystring: SwitchListQuerystring }>('/history', handleListSwitches);

  fastify.post('/switches', async (request, reply) => {
    const parsed = createSwitchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid switch payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = repo.createSwitch(parsed.data);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  const handleUpdateSwitch = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateSwitchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid switch update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.updateSwitch(request.params.id, parsed.data);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/switches/:id', handleUpdateSwitch);
  fastify.patch<{ Params: { id: string } }>('/switches/:id', handleUpdateSwitch);

  fastify.delete<{ Params: { id: string } }>('/switches/:id', async (request, reply) => {
    const deleted = repo.deleteSwitch(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Switch not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Analytics ====================

  fastify.get<{ Querystring: { from?: string; to?: string } }>(
    '/analytics',
    async (request, reply) => {
      const fromMs = parseAnalyticsBoundMs(request.query.from, 'start');
      const toMs = parseAnalyticsBoundMs(request.query.to, 'end');
      if ((fromMs !== null && Number.isNaN(fromMs)) || (toMs !== null && Number.isNaN(toMs))) {
        return reply.code(400).send({
          error: 'Invalid from/to date parameter',
          code: 'VALIDATION_ERROR',
        });
      }
      const nowMs = Date.now();
      const effectiveStart = fromMs ?? 0;
      const effectiveEnd = toMs ?? nowMs;
      if (effectiveEnd < effectiveStart) {
        return reply.code(400).send({
          error: 'Analytics "to" bound cannot be earlier than "from" bound',
          code: 'VALIDATION_ERROR',
        });
      }

      const alters = repo.listAlters({ includeArchived: true });
      const subsystems = repo.listSubsystems();
      const switches = repo.listSwitches();
      const result = computeDidAnalytics({
        alters,
        subsystems,
        switches,
        fromMs: effectiveStart,
        toMs: effectiveEnd,
        nowMs,
      });
      return reply.send(result);
    },
  );

  // ==================== Journals ====================

  fastify.get<{
    Querystring: { memberId?: string; tag?: string; includePrivate?: string };
  }>('/journals', async (request, reply) => {
    const includePrivate =
      request.query.includePrivate === undefined
        ? true
        : request.query.includePrivate === 'true' || request.query.includePrivate === '1';
    const journals = repo.listJournals({
      memberId: request.query.memberId || undefined,
      tag: request.query.tag || undefined,
      includePrivate,
    });
    return reply.send({ journals });
  });

  fastify.post('/journals', async (request, reply) => {
    const parsed = createJournalSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid journal payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = repo.createJournal(parsed.data);
      await syncJournalToVault(created.id);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/journals/:id', async (request, reply) => {
    const journal = repo.getJournal(request.params.id);
    if (!journal) {
      return reply.code(404).send({ error: 'Journal not found', code: 'NOT_FOUND' });
    }
    return reply.send(journal);
  });

  const handleUpdateJournal = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateJournalSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid journal update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.updateJournal(request.params.id, parsed.data);
      await syncJournalToVault(updated.id);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/journals/:id', handleUpdateJournal);
  fastify.patch<{ Params: { id: string } }>('/journals/:id', handleUpdateJournal);

  fastify.delete<{ Params: { id: string } }>('/journals/:id', async (request, reply) => {
    const res = repo.deleteJournal(request.params.id);
    if (!res.deleted) {
      return reply.code(404).send({ error: 'Journal not found', code: 'NOT_FOUND' });
    }
    if (res.vaultRelPath) {
      await vaultService.deleteNote(res.vaultRelPath);
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Polls ====================

  fastify.get('/polls', async (_request, reply) => {
    return reply.send({ polls: repo.listPolls() });
  });

  fastify.post('/polls', async (request, reply) => {
    const parsed = createPollSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid poll payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = repo.createPoll(parsed.data);
      return reply.code(201).send(created);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/polls/:id', async (request, reply) => {
    const poll = repo.getPoll(request.params.id);
    if (!poll) {
      return reply.code(404).send({ error: 'Poll not found', code: 'NOT_FOUND' });
    }
    return reply.send(poll);
  });

  const handleUpdatePoll = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updatePollSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid poll update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.updatePoll(request.params.id, parsed.data);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/polls/:id', handleUpdatePoll);
  fastify.patch<{ Params: { id: string } }>('/polls/:id', handleUpdatePoll);

  fastify.post<{ Params: { id: string } }>('/polls/:id/vote', async (request, reply) => {
    const parsed = votePollSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid poll vote payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = repo.votePoll(request.params.id, parsed.data);
      return reply.send(updated);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.delete<{ Params: { id: string } }>('/polls/:id', async (request, reply) => {
    const deleted = repo.deletePoll(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Poll not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Simply Plural Import / Export ====================

  fastify.post('/import/simply-plural', async (request, reply) => {
    try {
      const { report, journalIds } = importSimplyPluralBundle(db, request.body);
      for (const jId of journalIds) {
        await syncJournalToVault(jId);
      }
      return reply.send(report);
    } catch (err) {
      return handleDidError(reply, err);
    }
  });

  fastify.get('/export/simply-plural', async (_request, reply) => {
    const bundle = exportSimplyPluralBundle(db);
    return reply.send(bundle);
  });
}
