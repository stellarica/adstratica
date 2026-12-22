import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  REL_RELATIONSHIP_TYPES,
  type AddRelGroupMembershipRequest,
  type CreateRelEdgeRequest,
  type CreateRelEntityRequest,
  type CreateRelGroupRequest,
  type CreateRelSystemMemberRequest,
  type UpdateRelEdgeRequest,
  type UpdateRelEntityRequest,
  type UpdateRelGroupRequest,
  type UpdateRelSystemMemberRequest,
} from '@adstratica/shared';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { RelationshipsError, RelationshipsService } from './service.js';

const entityKindSchema = z.enum(['system', 'person']);
const relationshipTypeSchema = z.enum([
  ...REL_RELATIONSHIP_TYPES,
] as [typeof REL_RELATIONSHIP_TYPES[number], ...typeof REL_RELATIONSHIP_TYPES[number][]]);

const createEntitySchema = z.object({
  id: z.string().trim().min(1).optional(),
  kind: entityKindSchema,
  name: z.string().trim().min(1, 'Name is required'),
  affinityLevel: z.number().int().nullable().optional(),
  pronouns: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  color: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  isSelf: z.boolean().optional(),
  didSyncEnabled: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const updateEntitySchema = createEntitySchema.partial().extend({
  name: z.string().trim().min(1, 'Name cannot be empty').optional(),
});

const createMemberSchema = z.object({
  id: z.string().trim().min(1).optional(),
  systemEntityId: z.string().trim().min(1, 'systemEntityId is required'),
  name: z.string().trim().min(1, 'Member name is required'),
  affinityLevel: z.number().int().nullable().optional(),
  pronouns: z.string().nullable().optional(),
  role: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  color: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
  didMemberId: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const updateMemberSchema = createMemberSchema.omit({ systemEntityId: true }).partial().extend({
  name: z.string().trim().min(1, 'Member name cannot be empty').optional(),
});

const createEdgeSchema = z.object({
  id: z.string().trim().min(1).optional(),
  sourceEntityId: z.string().trim().min(1, 'sourceEntityId is required'),
  sourceMemberId: z.string().trim().min(1).nullable().optional(),
  targetEntityId: z.string().trim().min(1, 'targetEntityId is required'),
  targetMemberId: z.string().trim().min(1).nullable().optional(),
  relationshipType: relationshipTypeSchema.optional(),
  label: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().nullable().optional(),
  directed: z.boolean().optional(),
  sourceToTargetAffinity: z.number().int().nullable().optional(),
  targetToSourceAffinity: z.number().int().nullable().optional(),
  color: z.string().nullable().optional(),
  weight: z.number().finite().positive().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const updateEdgeSchema = createEdgeSchema.partial();

const createGroupSchema = z.object({
  id: z.string().trim().min(1).optional(),
  label: z.string().nullable().optional(),
  color: z.string().optional(),
  description: z.string().nullable().optional(),
});

const updateGroupSchema = createGroupSchema.partial();

const membershipSchema = z.object({
  groupId: z.string().trim().min(1, 'groupId is required'),
  entityId: z.string().trim().min(1, 'entityId is required'),
  memberId: z.string().trim().min(1).nullable().optional(),
});

function handleRelError(reply: FastifyReply, err: unknown) {
  if (err instanceof RelationshipsError) {
    return reply.code(err.statusCode).send({ error: err.message, code: err.code });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: msg, code: 'INTERNAL_ERROR' });
}

export async function relationshipsRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const service = new RelationshipsService(opts.db, opts.vaultService);

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'relationships', milestone: 'M8' });
  });

  // ==================== Full Graph & Self DID Sync ====================

  fastify.get<{ Querystring: { ensureSelf?: string } }>('/graph', async (request, reply) => {
    try {
      const ensureSelf =
        request.query.ensureSelf === '1' || request.query.ensureSelf === 'true';
      const graph = await service.getGraph({ ensureSelf });
      return reply.send(graph);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  fastify.post('/self/sync-did', async (_request, reply) => {
    try {
      const result = await service.syncSelfFromDid();
      return reply.send(result);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  // ==================== Entities ====================

  fastify.get('/entities', async (_request, reply) => {
    return reply.send({ entities: service.listEntities() });
  });

  fastify.post('/entities', async (request, reply) => {
    const parsed = createEntitySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid entity payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = await service.createEntity(parsed.data as CreateRelEntityRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/entities/:id', async (request, reply) => {
    const entity = service.getEntity(request.params.id);
    if (!entity) {
      return reply.code(404).send({ error: 'Entity not found', code: 'NOT_FOUND' });
    }
    return reply.send(entity);
  });

  const handleUpdateEntity = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateEntitySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid entity update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = await service.updateEntity(
        request.params.id,
        parsed.data as UpdateRelEntityRequest,
      );
      return reply.send(updated);
    } catch (err) {
      return handleRelError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/entities/:id', handleUpdateEntity);
  fastify.patch<{ Params: { id: string } }>('/entities/:id', handleUpdateEntity);

  fastify.delete<{ Params: { id: string } }>('/entities/:id', async (request, reply) => {
    const deleted = service.deleteEntity(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Entity not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  fastify.post<{ Params: { id: string } }>('/entities/:id/mindspace', async (request, reply) => {
    try {
      const res = await service.ensureEnclosedMindspaceLayer(request.params.id);
      return reply.send(res);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  // ==================== System Members ====================

  fastify.get<{ Querystring: { systemEntityId?: string } }>('/members', async (request, reply) => {
    return reply.send({
      members: service.listMembers(request.query.systemEntityId || undefined),
    });
  });

  fastify.post('/members', async (request, reply) => {
    const parsed = createMemberSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid member payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = service.createMember(parsed.data as CreateRelSystemMemberRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/members/:id', async (request, reply) => {
    const member = service.getMember(request.params.id);
    if (!member) {
      return reply.code(404).send({ error: 'System member not found', code: 'NOT_FOUND' });
    }
    return reply.send(member);
  });

  const handleUpdateMember = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateMemberSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid member update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = service.updateMember(
        request.params.id,
        parsed.data as UpdateRelSystemMemberRequest,
      );
      return reply.send(updated);
    } catch (err) {
      return handleRelError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/members/:id', handleUpdateMember);
  fastify.patch<{ Params: { id: string } }>('/members/:id', handleUpdateMember);

  fastify.delete<{ Params: { id: string } }>('/members/:id', async (request, reply) => {
    const deleted = service.deleteMember(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'System member not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Edges ====================

  fastify.get('/edges', async (_request, reply) => {
    return reply.send({ edges: service.listEdges() });
  });

  fastify.post('/edges', async (request, reply) => {
    const parsed = createEdgeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid edge payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = service.createEdge(parsed.data as CreateRelEdgeRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  fastify.get<{ Params: { id: string } }>('/edges/:id', async (request, reply) => {
    const edge = service.getEdge(request.params.id);
    if (!edge) {
      return reply.code(404).send({ error: 'Edge not found', code: 'NOT_FOUND' });
    }
    return reply.send(edge);
  });

  const handleUpdateEdge = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateEdgeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid edge update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = service.updateEdge(request.params.id, parsed.data as UpdateRelEdgeRequest);
      return reply.send(updated);
    } catch (err) {
      return handleRelError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/edges/:id', handleUpdateEdge);
  fastify.patch<{ Params: { id: string } }>('/edges/:id', handleUpdateEdge);

  fastify.delete<{ Params: { id: string } }>('/edges/:id', async (request, reply) => {
    const deleted = service.deleteEdge(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Edge not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  // ==================== Groups & Memberships ====================

  fastify.get('/groups', async (_request, reply) => {
    return reply.send({ groups: service.listGroups() });
  });

  fastify.post('/groups', async (request, reply) => {
    const parsed = createGroupSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid group payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = service.createGroup(parsed.data as CreateRelGroupRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  const handleUpdateGroup = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const parsed = updateGroupSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid group update payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = service.updateGroup(request.params.id, parsed.data as UpdateRelGroupRequest);
      return reply.send(updated);
    } catch (err) {
      return handleRelError(reply, err);
    }
  };

  fastify.put<{ Params: { id: string } }>('/groups/:id', handleUpdateGroup);
  fastify.patch<{ Params: { id: string } }>('/groups/:id', handleUpdateGroup);

  fastify.delete<{ Params: { id: string } }>('/groups/:id', async (request, reply) => {
    const deleted = service.deleteGroup(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Group not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  fastify.get<{ Querystring: { groupId?: string } }>('/memberships', async (request, reply) => {
    return reply.send({
      memberships: service.listMemberships(request.query.groupId || undefined),
    });
  });

  fastify.post('/memberships', async (request, reply) => {
    const parsed = membershipSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid membership payload',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = service.addMembership(parsed.data as AddRelGroupMembershipRequest);
      return reply.code(201).send(created);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });

  fastify.delete<{ Params: { id: string } }>('/memberships/:id', async (request, reply) => {
    const deleted = service.removeMembership(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: 'Membership not found', code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, id: request.params.id });
  });

  fastify.post('/memberships/remove', async (request, reply) => {
    const parsed = membershipSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? 'Invalid membership removal payload',
        code: 'VALIDATION_ERROR',
      });
    }
    const deleted = service.removeMembershipByKey(parsed.data as AddRelGroupMembershipRequest);
    return reply.send({ ok: deleted });
  });

  // ==================== JSON Import & Export ====================

  fastify.get<{ Querystring: { format?: string } }>('/export', async (request, reply) => {
    const format = (request.query.format ?? 'adstratica').toLowerCase();
    if (format === 'polycules' || format === 'polycul.es') {
      return reply.send(service.exportPolyculesJson());
    }
    return reply.send(service.exportAdstraticaJson());
  });

  fastify.post<{ Querystring: { replace?: string } }>('/import', async (request, reply) => {
    try {
      const replace = request.query.replace === '1' || request.query.replace === 'true';
      const report = await service.importJson(request.body, { replace });
      return reply.send(report);
    } catch (err) {
      return handleRelError(reply, err);
    }
  });
}
