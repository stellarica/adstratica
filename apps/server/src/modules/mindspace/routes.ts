import fs from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type {
  CodeExecRequest,
  FloatingZNoteCreateRequest,
  FloatingZNoteUpdateRequest,
  LatexCompileRequest,
  ManimRenderRequest,
  MindspaceCrossLayerLinkCreateRequest,
  MindspaceEdgeCreateRequest,
  MindspaceLayerCreateRequest,
  MindspaceLayerUpdateRequest,
  MindspaceNodeCreateRequest,
  MindspaceNodeUpdateRequest,
  MindspaceVaultNoteCreateRequest,
  MindspaceCalendarLinkCreateRequest,
  MindspaceCalendarNodeUpdateRequest,
  MindspaceCreateDiagramNodeRequest,
  MindspacePlaceCalendarNodeRequest,
  MindspaceUpdateDiagramNodeRequest,
  PdfExportRequest,
  VectorStrokeCreateRequest,
} from '@adstratica/shared';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import {
  createMindspaceCalendarLink,
  deleteMindspaceCalendarLinkById,
  deleteMindspaceCalendarLinkByMatch,
  listMindspaceCalendarLinks,
  normalizeCalendarSourceKind,
  placeCalendarNodeOnLayer,
  updateCalendarEventFromMindspaceNode,
} from './calendarBridge.js';
import { compileLatex } from './latex.js';
import { isValidManimCacheKey, ManimRenderManager } from './manim.js';
import { exportMindspacePdf } from './pdfExport.js';
import { executeSandboxedCode } from './sandbox.js';
import { MindspaceError, MindspaceService } from './service.js';

function handleMindspaceError(reply: FastifyReply, err: unknown) {
  if (err instanceof MindspaceError) {
    return reply.code(err.statusCode).send({
      error: err.message,
      code: err.code,
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: msg, code: 'INTERNAL_ERROR' });
}

function sendValidationError(reply: FastifyReply, issueMessage: string) {
  return reply.code(400).send({
    error: issueMessage,
    code: 'VALIDATION_ERROR',
  });
}

const createLayerSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, 'Layer name is required'),
  parentLayerId: z.string().trim().min(1).nullable().optional(),
  parentId: z.string().trim().min(1).nullable().optional(),
  folderPath: z.string().optional(),
  folder: z.string().optional(),
  canvasRelPath: z.string().trim().min(1).nullable().optional(),
  sortOrder: z.number().int().optional(),
  globalNotesVisible: z.boolean().optional(),
});

const updateLayerSchema = z.object({
  name: z.string().trim().min(1).optional(),
  parentLayerId: z.string().trim().min(1).nullable().optional(),
  parentId: z.string().trim().min(1).nullable().optional(),
  folderPath: z.string().optional(),
  folder: z.string().optional(),
  sortOrder: z.number().int().optional(),
  globalNotesVisible: z.boolean().optional(),
});

const nodeTypeSchema = z.enum(['text', 'file', 'link', 'group']);
const displayModeSchema = z.enum(['sticky', 'inline', 'full-file']);
const backgroundStyleSchema = z.enum(['cover', 'ratio', 'repeat']);

const createNodeSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    layerId: z.string().trim().min(1).optional(),
    type: nodeTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
    color: z.string().nullable().optional(),
    text: z.string().optional(),
    file: z.string().nullable().optional(),
    subpath: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    label: z.string().nullable().optional(),
    background: z.string().nullable().optional(),
    backgroundStyle: backgroundStyleSchema.nullable().optional(),
    displayMode: displayModeSchema.optional(),
    childLayerId: z.string().trim().min(1).nullable().optional(),
    targetLayerId: z.string().trim().min(1).nullable().optional(),
    linkedNoteId: z.string().trim().min(1).nullable().optional(),
    linkedFromNodeId: z.string().trim().min(1).nullable().optional(),
    zIndex: z.number().finite().optional(),
    showGhostPreview: z.boolean().optional(),
    ghostPreview: z.boolean().optional(),
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const updateNodeSchema = z
  .object({
    canvasPath: z.string().trim().min(1).optional(),
    layerId: z.string().trim().min(1).optional(),
    type: nodeTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
    color: z.string().nullable().optional(),
    text: z.string().optional(),
    file: z.string().nullable().optional(),
    subpath: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    label: z.string().nullable().optional(),
    background: z.string().nullable().optional(),
    backgroundStyle: backgroundStyleSchema.nullable().optional(),
    displayMode: displayModeSchema.optional(),
    childLayerId: z.string().trim().min(1).nullable().optional(),
    targetLayerId: z.string().trim().min(1).nullable().optional(),
    linkedNoteId: z.string().trim().min(1).nullable().optional(),
    linkedFromNodeId: z.string().trim().min(1).nullable().optional(),
    zIndex: z.number().finite().optional(),
    showGhostPreview: z.boolean().optional(),
    ghostPreview: z.boolean().optional(),
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const edgeSideSchema = z.enum(['top', 'right', 'bottom', 'left']);
const edgeEndSchema = z.enum(['none', 'arrow']);

const createEdgeSchema = z.object({
  id: z.string().trim().min(1).optional(),
  layerId: z.string().trim().min(1),
  fromNode: z.string().trim().min(1),
  toNode: z.string().trim().min(1),
  fromSide: edgeSideSchema.optional(),
  fromEnd: edgeEndSchema.optional(),
  toSide: edgeSideSchema.optional(),
  toEnd: edgeEndSchema.optional(),
  color: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
});

const updateEdgeSchema = z.object({
  fromNode: z.string().trim().min(1).optional(),
  toNode: z.string().trim().min(1).optional(),
  fromSide: edgeSideSchema.optional(),
  fromEnd: edgeEndSchema.optional(),
  toSide: edgeSideSchema.optional(),
  toEnd: edgeEndSchema.optional(),
  color: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
});

const createLinkSchema = z.object({
  sourceLayerId: z.string().trim().min(1).optional(),
  fromLayerId: z.string().trim().min(1).optional(),
  sourceNodeId: z.string().trim().min(1).optional(),
  fromNodeId: z.string().trim().min(1).optional(),
  targetLayerId: z.string().trim().min(1).optional(),
  toLayerId: z.string().trim().min(1).optional(),
  targetNodeId: z.string().trim().min(1).optional(),
  toNodeId: z.string().trim().min(1).optional(),
  isInvisible: z.boolean().optional(),
  invisible: z.boolean().optional(),
  visibility: z.enum(['visible', 'invisible']).optional(),
  isShared: z.boolean().optional(),
  shared: z.boolean().optional(),
  sharedEntity: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
});

const pointInputSchema = z.union([
  z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    pressure: z.number().finite().optional(),
  }),
  z.array(z.number().finite()).min(2),
]);

const createDrawingSchema = z.object({
  id: z.string().trim().min(1).optional(),
  layerId: z.string().trim().min(1),
  color: z.string().optional(),
  width: z.number().finite().positive().optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  points: z.array(pointInputSchema).min(1),
  zIndex: z.number().finite().optional(),
});

const targetTypeSchema = z.enum([
  'canvas_node',
  'full_file',
  'z_note',
  'node',
  'full-file',
  'note',
]);

const createZNoteSchema = z.object({
  id: z.string().trim().min(1).optional(),
  layerId: z.string().trim().min(1),
  targetType: targetTypeSchema.optional(),
  targetId: z.string().trim().min(1).optional(),
  parentId: z.string().trim().min(1).optional(),
  isFloatingNote: z.boolean().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  zIndex: z.number().finite().optional(),
  content: z.string().optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  isVisible: z.boolean().optional(),
  visible: z.boolean().optional(),
});

const updateZNoteSchema = z.object({
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  zIndex: z.number().finite().optional(),
  bringToFront: z.boolean().optional(),
  sendToBack: z.boolean().optional(),
  content: z.string().optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  isVisible: z.boolean().optional(),
  visible: z.boolean().optional(),
});

const createVaultNoteSchema = z.object({
  path: z.string().trim().min(1),
  title: z.string().optional(),
  content: z.string(),
  layerId: z.string().trim().min(1).optional(),
  displayMode: displayModeSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
});

const latexCompileSchema = z.object({
  engine: z.enum(['pdflatex', 'xelatex', 'lualatex']).optional(),
  preamble: z.string().max(16_384).optional(),
  body: z.string().max(131_072).optional(),
  source: z.string().max(131_072).optional(),
  outputFormat: z.enum(['svg', 'pdf', 'png']).optional(),
});

const codeExecuteSchema = z.object({
  language: z.string().trim().min(1),
  code: z.string().max(262_144),
  stdin: z.string().max(65_536).optional(),
  approved: z.boolean().optional().default(false),
  blockId: z.string().optional(),
  codeHash: z.string().optional().default(''),
  timeoutMs: z.number().finite().positive().optional(),
});

const manimRenderSchema = z.object({
  code: z.string().max(262_144),
  sceneName: z.string().trim().max(128).optional(),
  quality: z.enum(['ql', 'qm', 'qh']).optional().default('ql'),
  format: z.enum(['mp4', 'gif']).optional().default('mp4'),
  approved: z.boolean().optional().default(false),
  codeHash: z.string().optional().default(''),
  blockId: z.string().optional(),
  timeoutMs: z.number().finite().positive().optional(),
});

const SSE_ALLOWED_EXACT_ORIGINS = new Set([
  'http://localhost',
  'https://localhost',
  'http://127.0.0.1',
  'https://127.0.0.1',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'capacitor://localhost',
]);

function isAllowedSseOrigin(origin: string): boolean {
  if (SSE_ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(origin)) return true;
  const configured = (process.env.ADSTRATICA_CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.includes(origin);
}

function parseByteRangeHeader(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | null {
  if (totalSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  if (!rawStart && rawEnd) {
    // Suffix byte range: bytes=-500
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    const start = Math.max(0, totalSize - suffixLen);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(rawStart!, 10);
  const end = rawEnd ? Math.min(totalSize - 1, Number.parseInt(rawEnd, 10)) : totalSize - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    start > end
  ) {
    return null;
  }
  return { start, end };
}

const pdfExportSchema = z.object({
  scope: z.enum(['selection', 'layer', 'multi_layer', 'multi-layer']).optional(),
  mode: z.enum(['selection', 'layer', 'multi-layer', 'multi_layer']).optional(),
  layerId: z.string().trim().min(1).optional(),
  layerIds: z.array(z.string().trim().min(1)).optional(),
  nodeIds: z.array(z.string().trim().min(1)).optional(),
  objectIds: z.array(z.string().trim().min(1)).optional(),
  includeLinkedFullFiles: z.boolean().optional(),
  includeLinkedExpansions: z.boolean().optional(),
  includeFloatingNotes: z.boolean().optional(),
  showNotes: z.boolean().optional(),
  globalNotesVisible: z.boolean().optional(),
  title: z.string().optional(),
});

const layersQuerySchema = z.object({
  ensureDefault: z.string().optional(),
});

const layerIdQuerySchema = z.object({
  layerId: z.string().trim().min(1).optional(),
});

const linksQuerySchema = z.object({
  layerId: z.string().trim().min(1).optional(),
  nodeId: z.string().trim().min(1).optional(),
});

const calendarSourceKindSchema = z.enum([
  'mihogar_activity',
  'mihogar_task',
  'mihogar_chore',
  'mihogar_day_off',
  'mihogar_dayoff',
  'finance_deadline',
]);

const createCalendarEventInlineSchema = z.object({
  sourceKind: calendarSourceKindSchema,
  title: z.string().trim().min(1, 'Event title is required'),
  homeId: z.string().trim().min(1).optional(),
  startDateIso: z.string().trim().optional(),
  endDateIso: z.string().trim().optional(),
  dueDateIso: z.string().trim().optional(),
  nextDueDateIso: z.string().trim().optional(),
  startTimeText: z.string().optional(),
  endTimeText: z.string().optional(),
  dueTimeText: z.string().optional(),
  scheduledTimeText: z.string().optional(),
  isAllDay: z.boolean().optional(),
  isFullDay: z.boolean().optional(),
  activityType: z.string().optional(),
  priority: z.string().optional(),
  scheduleMode: z.string().optional(),
  repeatEveryDays: z.number().finite().positive().optional(),
  daysOfWeekCsv: z.string().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
  amount: z.number().finite().positive().optional(),
  amountClp: z.number().finite().positive().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  accountId: z.string().trim().optional(),
});

const placeCalendarNodeSchema = z.object({
  sourceKind: calendarSourceKindSchema.optional(),
  sourceId: z.union([z.string().trim().min(1), z.number().int().positive()]).optional(),
  homeId: z.string().trim().min(1).nullable().optional(),
  createEvent: createCalendarEventInlineSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  color: z.string().nullable().optional(),
  displayMode: displayModeSchema.optional(),
  linkedNodeIds: z.array(z.string().trim().min(1)).optional(),
});

const createCalendarLinkSchema = z.object({
  sourceKind: calendarSourceKindSchema,
  sourceId: z.union([z.string().trim().min(1), z.number().int().positive()]),
  homeId: z.string().trim().min(1).nullable().optional(),
  layerId: z.string().trim().min(1).optional(),
  nodeId: z.string().trim().min(1).nullable().optional(),
  noteRelPath: z.string().trim().min(1).nullable().optional(),
  linkRole: z.enum(['card', 'reference']).optional(),
  label: z.string().nullable().optional(),
});

const updateCalendarNodeSchema = z.object({
  title: z.string().trim().min(1).optional(),
  startDateIso: z.string().trim().optional(),
  endDateIso: z.string().trim().optional(),
  dueDateIso: z.string().trim().optional(),
  nextDueDateIso: z.string().trim().optional(),
  startTimeText: z.string().optional(),
  endTimeText: z.string().optional(),
  isAllDay: z.boolean().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
  completed: z.boolean().optional(),
  completedDateIso: z.string().trim().optional(),
  accountId: z.string().trim().optional(),
});

const calendarLinksQuerySchema = z.object({
  layerId: z.string().trim().min(1).optional(),
  nodeId: z.string().trim().min(1).optional(),
  sourceKind: calendarSourceKindSchema.optional(),
  sourceId: z.string().trim().min(1).optional(),
});

const createDiagramNodeSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  path: z.string().trim().min(1).optional(),
  doc: z.record(z.string(), z.unknown()).optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
  color: z.string().nullable().optional(),
  displayMode: displayModeSchema.optional(),
});

const updateDiagramNodeSchema = z.object({
  doc: z.record(z.string(), z.unknown()),
  title: z.string().trim().min(1).max(160).optional(),
  displayMode: displayModeSchema.optional(),
});

export async function mindspaceRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const service = new MindspaceService(opts.db, opts.vaultService);
  const manimManager = new ManimRenderManager(opts.config.dataDir);

  fastify.addHook('onClose', async () => {
    manimManager.shutdown();
  });

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'mindspace', milestone: 'M5' });
  });

  // -------------------------------------------------------------------------
  // Layers
  // -------------------------------------------------------------------------

  fastify.get('/layers', async (request, reply) => {
    const parsedQuery = layersQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid layers query parameters',
      );
    }
    try {
      let layers = service.listLayers();
      if (layers.length === 0 && parsedQuery.data.ensureDefault === '1') {
        await service.ensureDefaultLayer();
        layers = service.listLayers();
      }
      return reply.send({ layers });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.get('/layers/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const bundle = service.getLayerBundle(id);
      if (!bundle) {
        return reply.code(404).send({ error: `Layer not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send(bundle);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/layers', async (request, reply) => {
    const parsed = createLayerSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid layer payload');
    }
    try {
      const layer = await service.createLayer(parsed.data as MindspaceLayerCreateRequest);
      return reply.code(201).send({ ...layer, layer, id: layer.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleLayerPatch = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { id } = request.params as { id: string };
    const parsed = updateLayerSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid layer update');
    }
    try {
      const layer = service.updateLayer(id, parsed.data as MindspaceLayerUpdateRequest);
      return reply.send({ ...layer, layer, id: layer.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/layers/:id', handleLayerPatch);
  fastify.put('/layers/:id', handleLayerPatch);

  fastify.delete('/layers/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = await service.deleteLayer(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Layer not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Nodes
  // -------------------------------------------------------------------------

  fastify.get('/nodes', async (request, reply) => {
    const parsedQuery = layerIdQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      const layerId = parsedQuery.data.layerId;
      const nodes = service.listNodes(layerId);
      const ghostPreviews = layerId ? service.computeGhostPreviews(layerId, nodes) : [];
      return reply.send({ nodes, ghostPreviews });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.get('/nodes/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const node = service.getNode(id);
      if (!node) {
        return reply.code(404).send({ error: `Node not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ node, id: node.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/nodes', async (request, reply) => {
    const parsed = createNodeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid node payload');
    }
    try {
      const node = await service.createNode(parsed.data as MindspaceNodeCreateRequest);
      return reply.code(201).send({ node, id: node.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleNodePatch = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { id } = request.params as { id: string };
    const parsed = updateNodeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid node update');
    }
    try {
      const node = await service.updateNode(id, parsed.data as MindspaceNodeUpdateRequest);
      return reply.send({ node, id: node.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/nodes/:id', handleNodePatch);
  fastify.put('/nodes/:id', handleNodePatch);

  fastify.delete('/nodes/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = await service.deleteNode(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Node not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Edges
  // -------------------------------------------------------------------------

  fastify.get('/edges', async (request, reply) => {
    const parsedQuery = layerIdQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      return reply.send({ edges: service.listEdges(parsedQuery.data.layerId) });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/edges', async (request, reply) => {
    const parsed = createEdgeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid edge payload');
    }
    try {
      const edge = await service.createEdge(parsed.data as MindspaceEdgeCreateRequest);
      return reply.code(201).send({ edge, id: edge.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleEdgePatch = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { id } = request.params as { id: string };
    const parsed = updateEdgeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid edge update');
    }
    try {
      const edge = await service.updateEdge(
        id,
        parsed.data as Partial<Omit<MindspaceEdgeCreateRequest, 'id' | 'layerId'>>,
      );
      return reply.send({ edge, id: edge.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/edges/:id', handleEdgePatch);
  fastify.put('/edges/:id', handleEdgePatch);

  fastify.delete('/edges/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = await service.deleteEdge(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Edge not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Cross-Layer Links
  // -------------------------------------------------------------------------

  fastify.get('/links', async (request, reply) => {
    const parsedQuery = linksQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      return reply.send({ links: service.listLinks(parsedQuery.data) });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/links', async (request, reply) => {
    const parsed = createLinkSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid link payload');
    }
    try {
      const link = service.createLink(parsed.data as MindspaceCrossLayerLinkCreateRequest);
      return reply.code(201).send({ link, id: link.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.delete('/links/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = service.deleteLink(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Link not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Freehand Vector Drawings
  // -------------------------------------------------------------------------

  fastify.get('/drawings', async (request, reply) => {
    const parsedQuery = layerIdQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      const drawings = service.listDrawings(parsedQuery.data.layerId);
      return reply.send({ drawings, strokes: drawings });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/drawings', async (request, reply) => {
    const parsed = createDrawingSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid drawing payload');
    }
    try {
      const drawing = service.createDrawing(parsed.data as VectorStrokeCreateRequest);
      return reply.code(201).send({ drawing, stroke: drawing, id: drawing.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.delete('/drawings/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = service.deleteDrawing(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Drawing not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Floating Z-Notes (/znotes) & Dual-Purpose Notes (/notes)
  // -------------------------------------------------------------------------

  fastify.get('/znotes', async (request, reply) => {
    const parsedQuery = layerIdQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      return reply.send({ notes: service.listZNotes(parsedQuery.data.layerId) });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/znotes', async (request, reply) => {
    const parsed = createZNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid z-note payload');
    }
    try {
      const note = service.createZNote(parsed.data as FloatingZNoteCreateRequest);
      return reply.code(201).send({ note, id: note.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleZNotePatch = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { id } = request.params as { id: string };
    const parsed = updateZNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid z-note update');
    }
    try {
      const note = service.updateZNote(id, parsed.data as FloatingZNoteUpdateRequest);
      return reply.send({ note, id: note.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/znotes/:id', handleZNotePatch);
  fastify.put('/znotes/:id', handleZNotePatch);

  fastify.delete('/znotes/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = service.deleteZNote(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Floating note not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.get('/notes', async (request, reply) => {
    const parsedQuery = layerIdQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return sendValidationError(
        reply,
        parsedQuery.error.issues[0]?.message ?? 'Invalid query parameters',
      );
    }
    try {
      return reply.send({
        notes: service.listZNotes(parsedQuery.data.layerId),
        vaultNotes: opts.vaultService.listNotes(),
      });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/notes', async (request, reply) => {
    const raw = (request.body ?? {}) as Record<string, unknown>;
    const wantsVaultNote =
      raw.isFloatingNote !== true &&
      typeof raw.path === 'string' &&
      typeof raw.content === 'string' &&
      raw.targetId === undefined &&
      raw.parentId === undefined &&
      raw.targetType === undefined;

    if (wantsVaultNote) {
      const parsed = createVaultNoteSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(
          reply,
          parsed.error.issues[0]?.message ?? 'Invalid vault note payload',
        );
      }
      try {
        const res = await service.createVaultMindspaceNote(
          parsed.data as MindspaceVaultNoteCreateRequest,
        );
        return reply.code(201).send(res);
      } catch (err) {
        return handleMindspaceError(reply, err);
      }
    }

    const parsed = createZNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid note payload');
    }
    try {
      const note = service.createZNote(parsed.data as FloatingZNoteCreateRequest);
      return reply.code(201).send({ note, id: note.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.patch('/notes/:id', handleZNotePatch);
  fastify.put('/notes/:id', handleZNotePatch);

  fastify.delete('/notes/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = service.deleteZNote(id);
      if (!deleted) {
        return reply.code(404).send({ error: `Note not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // TeX Live Compilation (F10)
  // -------------------------------------------------------------------------

  fastify.post('/latex/compile', async (request, reply) => {
    const parsed = latexCompileSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid LaTeX payload');
    }
    try {
      const { statusCode, result } = await compileLatex(
        opts.db,
        parsed.data as LatexCompileRequest,
      );
      return reply.code(statusCode).send(result);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Bubblewrap Sandboxed Code Execution (F11)
  // -------------------------------------------------------------------------

  fastify.post('/code/execute', async (request, reply) => {
    const parsed = codeExecuteSchema.safeParse(request.body);
    if (!parsed.success) {
      // Never bypass 403 approval gate if approved is false or missing
      const raw = (request.body ?? {}) as Record<string, unknown>;
      if (raw.approved !== true) {
        return reply.code(403).send({
          error: 'Explicit per-block Run approval required',
          code: 'APPROVAL_REQUIRED',
        });
      }
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid code execution payload',
      );
    }
    try {
      const { statusCode, body } = await executeSandboxedCode(
        parsed.data as Partial<CodeExecRequest>,
      );
      return reply.code(statusCode).send(body);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // Calendar <-> Mind Space Bridge (Phase 3)
  // -------------------------------------------------------------------------

  fastify.post('/layers/:layerId/calendar-nodes', async (request, reply) => {
    const { layerId } = request.params as { layerId: string };
    const parsed = placeCalendarNodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid calendar node placement payload',
      );
    }
    try {
      const normalizedReq: MindspacePlaceCalendarNodeRequest = {
        ...parsed.data,
        sourceKind: parsed.data.sourceKind
          ? normalizeCalendarSourceKind(parsed.data.sourceKind)
          : undefined,
        createEvent: parsed.data.createEvent
          ? {
              ...parsed.data.createEvent,
              sourceKind: normalizeCalendarSourceKind(parsed.data.createEvent.sourceKind),
            }
          : undefined,
      };
      const result = await placeCalendarNodeOnLayer(opts.db, service, layerId, normalizedReq);
      return reply.code(201).send(result);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleCalendarNodeUpdate = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { nodeId } = request.params as { nodeId: string };
    const parsed = updateCalendarNodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid calendar node update payload',
      );
    }
    try {
      const result = await updateCalendarEventFromMindspaceNode(
        opts.db,
        service,
        nodeId,
        parsed.data as MindspaceCalendarNodeUpdateRequest,
      );
      return reply.send(result);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/calendar-nodes/:nodeId', handleCalendarNodeUpdate);
  fastify.put('/calendar-nodes/:nodeId', handleCalendarNodeUpdate);

  fastify.get('/calendar-links', async (request, reply) => {
    const parsed = calendarLinksQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid calendar-links query',
      );
    }
    try {
      const links = listMindspaceCalendarLinks(opts.db, {
        layerId: parsed.data.layerId,
        nodeId: parsed.data.nodeId,
        sourceKind: parsed.data.sourceKind
          ? normalizeCalendarSourceKind(parsed.data.sourceKind)
          : undefined,
        sourceId: parsed.data.sourceId,
      });
      return reply.send({ links, calendarLinks: links });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/calendar-links', async (request, reply) => {
    const parsed = createCalendarLinkSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid calendar link payload',
      );
    }
    try {
      const link = createMindspaceCalendarLink(opts.db, service, {
        ...parsed.data,
        sourceKind: normalizeCalendarSourceKind(parsed.data.sourceKind),
      } as MindspaceCalendarLinkCreateRequest);
      return reply.code(201).send({ link, id: link.id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.delete('/calendar-links/:id', async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const deleted = deleteMindspaceCalendarLinkById(opts.db, id);
      if (!deleted) {
        return reply.code(404).send({ error: `Calendar link not found: ${id}`, code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true, id });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.delete('/calendar-links', async (request, reply) => {
    const raw = {
      ...((request.query as Record<string, unknown>) ?? {}),
      ...((request.body as Record<string, unknown>) ?? {}),
    };
    try {
      if (typeof raw.id === 'string' && raw.id.trim()) {
        const deleted = deleteMindspaceCalendarLinkById(opts.db, raw.id.trim());
        if (!deleted) {
          return reply
            .code(404)
            .send({ error: `Calendar link not found: ${raw.id}`, code: 'NOT_FOUND' });
        }
        return reply.send({ ok: true, deleted: 1 });
      }
      const sourceKind = normalizeCalendarSourceKind(raw.sourceKind);
      const sourceId = String(raw.sourceId ?? '').trim();
      if (!sourceId) {
        return sendValidationError(reply, 'id or (sourceKind + sourceId) is required');
      }
      const count = deleteMindspaceCalendarLinkByMatch(opts.db, {
        sourceKind,
        sourceId,
        nodeId: typeof raw.nodeId === 'string' ? raw.nodeId.trim() : undefined,
        layerId: typeof raw.layerId === 'string' ? raw.layerId.trim() : undefined,
      });
      if (count === 0) {
        return reply.code(404).send({ error: 'Matching calendar link not found', code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true, deleted: count });
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  // -------------------------------------------------------------------------
  // IT Standard Diagrams (Phase 4)
  // -------------------------------------------------------------------------

  fastify.post('/layers/:layerId/diagrams', async (request, reply) => {
    const { layerId } = request.params as { layerId: string };
    const parsed = createDiagramNodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid diagram node payload',
      );
    }
    try {
      const result = await service.createDiagramNode(
        layerId,
        parsed.data as unknown as MindspaceCreateDiagramNodeRequest,
      );
      return reply.code(201).send(result);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  const handleDiagramNodeUpdate = async (
    request: { params: unknown; body: unknown },
    reply: FastifyReply,
  ) => {
    const { nodeId } = request.params as { nodeId: string };
    const parsed = updateDiagramNodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid diagram update payload',
      );
    }
    try {
      const result = await service.updateDiagramNode(
        nodeId,
        parsed.data as unknown as MindspaceUpdateDiagramNodeRequest,
      );
      return reply.send(result);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  };

  fastify.patch('/diagrams/:nodeId', handleDiagramNodeUpdate);
  fastify.put('/diagrams/:nodeId', handleDiagramNodeUpdate);

  // -------------------------------------------------------------------------
  // Sandboxed Manim Community Edition Rendering (Phase 5)
  // -------------------------------------------------------------------------

  fastify.get('/manim/status', async (_request, reply) => {
    try {
      return reply.send(manimManager.getStatus());
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.post('/manim/render', async (request, reply) => {
    const raw = (request.body ?? {}) as Record<string, unknown>;
    if (raw.approved !== true) {
      return reply.code(403).send({
        error: 'Explicit per-block Run approval required',
        code: 'APPROVAL_REQUIRED',
      });
    }
    const parsed = manimRenderSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(
        reply,
        parsed.error.issues[0]?.message ?? 'Invalid Manim render payload',
      );
    }
    try {
      const { statusCode, body } = manimManager.submitRender(
        parsed.data as Partial<ManimRenderRequest>,
      );
      return reply.code(statusCode).send(body);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });

  fastify.get<{ Params: { jobId: string } }>('/manim/jobs/:jobId', async (request, reply) => {
    const job = manimManager.getJob(request.params.jobId);
    if (!job) {
      return reply.code(404).send({ error: `Manim job not found: ${request.params.jobId}`, code: 'NOT_FOUND' });
    }
    return reply.send({ job });
  });

  fastify.get<{ Params: { jobId: string } }>('/manim/jobs/:jobId/events', async (request, reply) => {
    const { jobId } = request.params;
    const job = manimManager.getJob(jobId);
    if (!job) {
      return reply.code(404).send({ error: `Manim job not found: ${jobId}`, code: 'NOT_FOUND' });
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
    res.write(`event: snapshot\ndata: ${JSON.stringify({ job })}\n\n`);

    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      res.end();
      return;
    }

    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.write(`: ping\n\n`);
        } catch {
          // ignore
        }
      }
    }, 15_000);

    let unsubscribe: (() => void) | null = null;
    const cleanup = () => {
      clearInterval(keepalive);
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    };

    unsubscribe = manimManager.subscribe(jobId, (event, payload) => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
        return;
      }
      if (event === 'completed' || event === 'failed' || event === 'cancelled') {
        cleanup();
      }
    });

    request.raw.on('close', cleanup);
  });

  fastify.post<{ Params: { jobId: string } }>('/manim/jobs/:jobId/cancel', async (request, reply) => {
    const job = manimManager.cancelJob(request.params.jobId);
    if (!job) {
      return reply.code(404).send({ error: `Manim job not found: ${request.params.jobId}`, code: 'NOT_FOUND' });
    }
    return reply.send({ ok: true, job });
  });

  fastify.get<{ Params: { cacheKey: string }; Querystring: { variant?: string } }>(
    '/manim/media/:cacheKey',
    async (request, reply) => {
      const { cacheKey } = request.params;
      if (!isValidManimCacheKey(cacheKey)) {
        return reply.code(400).send({
          error: 'Invalid Manim media cacheKey; expected 64-character lowercase hex digest',
          code: 'INVALID_CACHE_KEY',
        });
      }

      const variant = request.query?.variant === 'poster' ? 'poster' : 'media';
      const media = manimManager.cache.getMediaFile(cacheKey, variant);
      if (!media) {
        return reply.code(404).send({
          error: 'Manim media artifact not found',
          code: 'NOT_FOUND',
        });
      }

      const rangeHeader = request.headers.range;
      reply.header('Accept-Ranges', 'bytes');

      if (typeof rangeHeader === 'string' && rangeHeader.trim().length > 0) {
        const parsedRange = parseByteRangeHeader(rangeHeader, media.sizeBytes);
        if (!parsedRange) {
          return reply
            .code(416)
            .header('Content-Range', `bytes */${media.sizeBytes}`)
            .send({ error: 'Requested Range Not Satisfiable', code: 'RANGE_NOT_SATISFIABLE' });
        }
        const chunkLength = parsedRange.end - parsedRange.start + 1;
        return reply
          .code(206)
          .header('Content-Type', media.mimeType)
          .header('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${media.sizeBytes}`)
          .header('Content-Length', String(chunkLength))
          .send(fs.createReadStream(media.filePath, { start: parsedRange.start, end: parsedRange.end }));
      }

      return reply
        .code(200)
        .header('Content-Type', media.mimeType)
        .header('Content-Length', String(media.sizeBytes))
        .send(fs.createReadStream(media.filePath));
    },
  );

  // -------------------------------------------------------------------------
  // Print & PDF Export (F12)
  // -------------------------------------------------------------------------

  fastify.post('/export/pdf', async (request, reply) => {
    const parsed = pdfExportSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid PDF export payload');
    }
    try {
      const pdfBuf = await exportMindspacePdf(
        opts.db,
        service,
        opts.vaultService,
        parsed.data as PdfExportRequest,
        { dataDir: opts.config.dataDir },
      );
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', 'attachment; filename="mindspace-export.pdf"')
        .send(pdfBuf);
    } catch (err) {
      return handleMindspaceError(reply, err);
    }
  });
}
