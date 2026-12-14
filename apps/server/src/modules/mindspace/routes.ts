import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type {
  CodeExecRequest,
  FloatingZNoteCreateRequest,
  FloatingZNoteUpdateRequest,
  LatexCompileRequest,
  MindspaceCrossLayerLinkCreateRequest,
  MindspaceEdgeCreateRequest,
  MindspaceLayerCreateRequest,
  MindspaceLayerUpdateRequest,
  MindspaceNodeCreateRequest,
  MindspaceNodeUpdateRequest,
  MindspaceVaultNoteCreateRequest,
  PdfExportRequest,
  VectorStrokeCreateRequest,
} from '@adstratica/shared';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { compileLatex } from './latex.js';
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

export async function mindspaceRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const service = new MindspaceService(opts.db, opts.vaultService);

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
