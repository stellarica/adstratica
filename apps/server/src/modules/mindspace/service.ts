import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AdstraticaDiagramDoc,
  FloatingZNote,
  FloatingZNoteCreateRequest,
  FloatingZNoteTargetType,
  FloatingZNoteUpdateRequest,
  JsonCanvasDocument,
  JsonCanvasEdge,
  JsonCanvasNode,
  MindspaceCreateDiagramNodeRequest,
  MindspaceCrossLayerLink,
  MindspaceCrossLayerLinkCreateRequest,
  MindspaceDiagramNodeResponse,
  MindspaceEdge,
  MindspaceEdgeCreateRequest,
  MindspaceGhostPreview,
  MindspaceLayer,
  MindspaceLayerBundle,
  MindspaceLayerCreateRequest,
  MindspaceLayerUpdateRequest,
  MindspaceNode,
  MindspaceNodeCreateRequest,
  MindspaceNodeUpdateRequest,
  MindspaceUpdateDiagramNodeRequest,
  MindspaceVaultNoteCreateRequest,
  ObjectDisplayMode,
  VectorPointObj,
  VectorStroke,
  VectorStrokeCreateRequest,
} from '@adstratica/shared';
import {
  createEmptyDiagramDoc,
  parseDiagramJson,
  validateAndNormalizeDiagramDoc,
} from '@adstratica/shared';
import { VaultPathError, VaultValidationError, type VaultService } from '../../vault/syncService.js';
import {
  hydrateMindspaceNodesWithCalendar,
  listMindspaceCalendarLinks,
} from './calendarBridge.js';

export class MindspaceError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = 'MindspaceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function mapSqliteInsertError(err: unknown, resourceName: string, id: string): never {
  const e = err as { code?: unknown; errcode?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const errcode = typeof e?.errcode === 'number' ? e.errcode : null;
  const msg = err instanceof Error ? err.message : String(err);
  if (
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    errcode === 1555 ||
    errcode === 2067 ||
    /UNIQUE constraint failed/i.test(msg)
  ) {
    throw new MindspaceError(409, `${resourceName} already exists: ${id}`, 'ALREADY_EXISTS');
  }
  if (
    code === 'SQLITE_CONSTRAINT_FOREIGNKEY' ||
    errcode === 787 ||
    /FOREIGN KEY constraint failed/i.test(msg)
  ) {
    throw new MindspaceError(
      404,
      `Referenced resource not found for ${resourceName}`,
      'NOT_FOUND',
    );
  }
  throw err;
}

interface LayerRow {
  id: string;
  parent_layer_id: string | null;
  name: string;
  folder_path: string;
  canvas_rel_path: string | null;
  sort_order: number;
  global_notes_visible: number;
  created_at_ms: number;
  updated_at_ms: number;
}

interface NodeRow {
  id: string;
  layer_id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color: string | null;
  text: string;
  file_rel_path: string | null;
  subpath: string | null;
  url: string | null;
  label: string | null;
  background: string | null;
  background_style: 'cover' | 'ratio' | 'repeat' | null;
  display_mode: ObjectDisplayMode;
  child_layer_id: string | null;
  linked_note_id: string | null;
  linked_from_node_id: string | null;
  z_index: number;
  show_ghost_preview: number;
  extra_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface EdgeRow {
  id: string;
  layer_id: string;
  from_node: string;
  to_node: string;
  from_side: 'top' | 'right' | 'bottom' | 'left' | null;
  to_side: 'top' | 'right' | 'bottom' | 'left' | null;
  from_end: 'none' | 'arrow' | null;
  to_end: 'none' | 'arrow' | null;
  color: string | null;
  label: string | null;
  extra_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface CrossLinkRow {
  id: string;
  source_layer_id: string;
  source_node_id: string;
  target_layer_id: string;
  target_node_id: string;
  is_invisible: number;
  is_shared: number;
  shared_entity: string | null;
  label: string | null;
  created_at_ms: number;
}

interface DrawingRow {
  id: string;
  layer_id: string;
  color: string;
  width: number;
  opacity: number;
  points_json: string;
  z_index: number;
  created_at_ms: number;
}

interface ZNoteRow {
  id: string;
  layer_id: string;
  target_type: FloatingZNoteTargetType;
  target_id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z_index: number;
  content: string;
  color: string;
  is_visible: number;
  created_at_ms: number;
  updated_at_ms: number;
}

const KNOWN_NODE_PAYLOAD_KEYS = new Set([
  'id',
  'layerId',
  'type',
  'x',
  'y',
  'width',
  'height',
  'color',
  'text',
  'file',
  'subpath',
  'url',
  'label',
  'background',
  'backgroundStyle',
  'displayMode',
  'childLayerId',
  'targetLayerId',
  'noteRelPath',
  'linkedNoteId',
  'linkedFromNodeId',
  'zIndex',
  'showGhostPreview',
  'ghostPreview',
  'canvasPath',
  'extra',
  'diagramDoc',
  'calendarEvent',
  'linkedCalendarEvents',
  'createdAtMs',
  'updatedAtMs',
]);

function mapLayerRow(row: LayerRow): MindspaceLayer {
  return {
    id: row.id,
    parentLayerId: row.parent_layer_id,
    parentId: row.parent_layer_id,
    name: row.name,
    folderPath: row.folder_path,
    folder: row.folder_path,
    canvasRelPath: row.canvas_rel_path,
    sortOrder: Number(row.sort_order),
    globalNotesVisible: Boolean(row.global_notes_visible),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapNodeRow(row: NodeRow): MindspaceNode {
  let extra: Record<string, unknown> = {};
  try {
    extra = JSON.parse(row.extra_json) as Record<string, unknown>;
  } catch {
    extra = {};
  }
  const showGhost = Boolean(row.show_ghost_preview);
  return {
    id: row.id,
    layerId: row.layer_id,
    type: row.type,
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: Number(row.height),
    color: row.color,
    text: row.text,
    file: row.file_rel_path,
    subpath: row.subpath,
    url: row.url,
    label: row.label,
    background: row.background,
    backgroundStyle: row.background_style,
    displayMode: row.display_mode,
    childLayerId: row.child_layer_id,
    targetLayerId: row.child_layer_id,
    noteRelPath: row.file_rel_path,
    linkedNoteId: row.linked_note_id,
    linkedFromNodeId: row.linked_from_node_id,
    zIndex: Number(row.z_index),
    showGhostPreview: showGhost,
    ghostPreview: showGhost,
    extra,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapEdgeRow(row: EdgeRow): MindspaceEdge {
  let extra: Record<string, unknown> = {};
  try {
    extra = JSON.parse(row.extra_json) as Record<string, unknown>;
  } catch {
    extra = {};
  }
  return {
    id: row.id,
    layerId: row.layer_id,
    fromNode: row.from_node,
    fromSide: row.from_side,
    fromEnd: row.from_end,
    toNode: row.to_node,
    toSide: row.to_side,
    toEnd: row.to_end,
    color: row.color,
    label: row.label,
    extra,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapZNoteRow(row: ZNoteRow): FloatingZNote {
  const vis = Boolean(row.is_visible);
  return {
    id: row.id,
    layerId: row.layer_id,
    targetType: row.target_type,
    targetId: row.target_id,
    parentId: row.target_id,
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: Number(row.height),
    zIndex: Number(row.z_index),
    content: row.content,
    text: row.content,
    color: row.color,
    isVisible: vis,
    visible: vis,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function sanitizeSegment(input: string, fallback: string): string {
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function sanitizeFolderPrefix(folderPath: string): string {
  if (!folderPath.trim()) return 'mindspace';
  const segments = folderPath
    .split('/')
    .map((s) => sanitizeSegment(s, ''))
    .filter(Boolean);
  return segments.length > 0 ? `mindspace/${segments.join('/')}` : 'mindspace';
}

export class MindspaceService {
  private readonly db: DatabaseSync;
  private readonly vaultService: VaultService;

  constructor(db: DatabaseSync, vaultService: VaultService) {
    this.db = db;
    this.vaultService = vaultService;
  }

  listLayers(): MindspaceLayer[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM mindspace_layers
         ORDER BY sort_order ASC, created_at_ms ASC`,
      )
      .all() as unknown as LayerRow[];
    return rows.map(mapLayerRow);
  }

  getLayer(id: string): MindspaceLayer | null {
    const row = this.db
      .prepare(`SELECT * FROM mindspace_layers WHERE id = ?`)
      .get(id) as LayerRow | undefined;
    return row ? mapLayerRow(row) : null;
  }

  getBreadcrumbs(layerId: string): MindspaceLayer[] {
    const chain: MindspaceLayer[] = [];
    const visited = new Set<string>();
    let currentId: string | null = layerId;
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const layer = this.getLayer(currentId);
      if (!layer) break;
      chain.unshift(layer);
      currentId = layer.parentLayerId;
    }
    return chain;
  }

  async ensureDefaultLayer(): Promise<MindspaceLayer> {
    const existing = this.db
      .prepare(
        `SELECT * FROM mindspace_layers
         ORDER BY CASE WHEN parent_layer_id IS NULL THEN 0 ELSE 1 END, sort_order ASC, created_at_ms ASC
         LIMIT 1`,
      )
      .get() as LayerRow | undefined;
    if (existing) return mapLayerRow(existing);
    return this.createLayer({ name: 'Root', folderPath: '' });
  }

  async createLayer(input: MindspaceLayerCreateRequest): Promise<MindspaceLayer> {
    const id = input.id?.trim() || `layer_${crypto.randomUUID().slice(0, 12)}`;
    const parentLayerId = input.parentLayerId ?? input.parentId ?? null;
    if (parentLayerId) {
      const parent = this.getLayer(parentLayerId);
      if (!parent) {
        throw new MindspaceError(404, `Parent layer not found: ${parentLayerId}`, 'PARENT_LAYER_NOT_FOUND');
      }
    }

    const folderPath = (input.folderPath ?? input.folder ?? '').trim();
    const now = Date.now();
    const slug = sanitizeSegment(input.name, 'layer');
    let canvasRelPath = input.canvasRelPath ?? null;
    if (!canvasRelPath) {
      canvasRelPath = `${sanitizeFolderPrefix(folderPath)}/${slug}-${id.slice(-6)}.canvas`;
    }

    try {
      this.vaultService.resolveSafeVaultPath(canvasRelPath, { requiredExt: '.canvas' });
    } catch (err) {
      throw new MindspaceError(
        400,
        err instanceof Error ? err.message : 'Invalid canvas path',
        'INVALID_CANVAS_PATH',
      );
    }

    const sortOrder = input.sortOrder ?? 0;
    const globalNotesVisible = input.globalNotesVisible === false ? 0 : 1;

    try {
      this.db
        .prepare(
          `INSERT INTO mindspace_layers
             (id, parent_layer_id, name, folder_path, canvas_rel_path, sort_order, global_notes_visible, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parentLayerId,
          input.name.trim(),
          folderPath,
          canvasRelPath,
          sortOrder,
          globalNotesVisible,
          now,
          now,
        );
    } catch (err) {
      mapSqliteInsertError(err, 'Layer', id);
    }

    await this.syncLayerCanvas(id);
    return this.getLayer(id)!;
  }

  updateLayer(id: string, patch: MindspaceLayerUpdateRequest): MindspaceLayer {
    const existing = this.getLayer(id);
    if (!existing) {
      throw new MindspaceError(404, `Layer not found: ${id}`, 'NOT_FOUND');
    }

    let nextParentId = existing.parentLayerId;
    if (patch.parentLayerId !== undefined || patch.parentId !== undefined) {
      nextParentId = (patch.parentLayerId !== undefined ? patch.parentLayerId : patch.parentId) ?? null;
      if (nextParentId !== null) {
        if (nextParentId === id) {
          throw new MindspaceError(409, 'Layer cannot be its own parent', 'CYCLIC_LAYER');
        }
        const targetParent = this.getLayer(nextParentId);
        if (!targetParent) {
          throw new MindspaceError(404, `Parent layer not found: ${nextParentId}`, 'PARENT_LAYER_NOT_FOUND');
        }
        // Walk ancestors of nextParentId; if id is reached, reject cycle.
        const visited = new Set<string>([id]);
        let cursor: string | null = nextParentId;
        while (cursor) {
          if (visited.has(cursor)) {
            throw new MindspaceError(409, 'Cyclic layer hierarchy detected', 'CYCLIC_LAYER');
          }
          visited.add(cursor);
          const anc = this.getLayer(cursor);
          cursor = anc?.parentLayerId ?? null;
        }
      }
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextFolder =
      patch.folderPath !== undefined
        ? patch.folderPath.trim()
        : patch.folder !== undefined
          ? patch.folder.trim()
          : existing.folderPath;
    const nextSortOrder = patch.sortOrder ?? existing.sortOrder;
    const nextGlobalNotesVisible =
      patch.globalNotesVisible !== undefined
        ? patch.globalNotesVisible
          ? 1
          : 0
        : existing.globalNotesVisible === false
          ? 0
          : 1;
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE mindspace_layers
         SET parent_layer_id = ?, name = ?, folder_path = ?, sort_order = ?, global_notes_visible = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(nextParentId, nextName, nextFolder, nextSortOrder, nextGlobalNotesVisible, now, id);

    return this.getLayer(id)!;
  }

  async deleteLayer(id: string): Promise<boolean> {
    const existing = this.getLayer(id);
    if (!existing) return false;
    const res = this.db.prepare(`DELETE FROM mindspace_layers WHERE id = ?`).run(id);
    if (existing.canvasRelPath) {
      try {
        await this.vaultService.deleteCanvas(existing.canvasRelPath);
      } catch {
        // ignore if already deleted on disk
      }
    }
    return Number(res.changes) > 0;
  }

  getLayerBundle(id: string): MindspaceLayerBundle | null {
    const layer = this.getLayer(id);
    if (!layer) return null;
    const breadcrumbs = this.getBreadcrumbs(id);
    const nodes = this.listNodes(id);
    const edges = this.listEdges(id);
    const links = this.listLinks({ layerId: id });
    const ghostPreviews = this.computeGhostPreviews(id, nodes, links);
    const drawings = this.listDrawings(id);
    const notes = this.listZNotes(id);
    const calendarLinks = listMindspaceCalendarLinks(this.db, { layerId: id });
    return {
      layer,
      breadcrumbs,
      nodes,
      edges,
      links,
      ghostPreviews,
      drawings,
      notes,
      calendarLinks,
    };
  }

  listNodes(layerId?: string): MindspaceNode[] {
    const rows = layerId
      ? (this.db
          .prepare(
            `SELECT * FROM mindspace_nodes
             WHERE layer_id = ?
             ORDER BY z_index ASC, created_at_ms ASC`,
          )
          .all(layerId) as unknown as NodeRow[])
      : (this.db
          .prepare(
            `SELECT * FROM mindspace_nodes
             ORDER BY z_index ASC, created_at_ms ASC`,
          )
          .all() as unknown as NodeRow[]);
    const calendarHydrated = hydrateMindspaceNodesWithCalendar(
      this.db,
      rows.map(mapNodeRow),
      layerId,
    );
    return calendarHydrated.map((node) => this.hydrateNodeDiagram(node));
  }

  getNode(id: string): MindspaceNode | null {
    const row = this.db
      .prepare(`SELECT * FROM mindspace_nodes WHERE id = ?`)
      .get(id) as NodeRow | undefined;
    if (!row) return null;
    const [hydrated] = hydrateMindspaceNodesWithCalendar(this.db, [mapNodeRow(row)], row.layer_id);
    return hydrated ? this.hydrateNodeDiagram(hydrated) : null;
  }

  resolveNodeDiagramDoc(node: MindspaceNode): AdstraticaDiagramDoc | null {
    if (node.diagramDoc) return node.diagramDoc;
    const isDiagramNode =
      node.extra?.adstraticaKind === 'diagram' ||
      Boolean(node.file && node.file.toLowerCase().endsWith('.diagram.json'));
    if (!isDiagramNode) return null;

    const relPath =
      (typeof node.extra?.diagramPath === 'string' && node.extra.diagramPath.trim()
        ? node.extra.diagramPath.trim()
        : null) ??
      (node.file && node.file.toLowerCase().endsWith('.diagram.json') ? node.file : null);

    if (relPath) {
      try {
        const dto = this.vaultService.getDiagram(relPath);
        if (dto?.doc) return dto.doc;
      } catch {
        // fall through to inline fallback
      }
    }

    if (node.extra?.diagramDoc && typeof node.extra.diagramDoc === 'object') {
      const parsed = validateAndNormalizeDiagramDoc(node.extra.diagramDoc);
      if (parsed.ok) return parsed.doc;
    }

    if (node.text.trim().startsWith('{')) {
      const parsed = parseDiagramJson(node.text);
      if (parsed.ok) return parsed.doc;
    }

    return createEmptyDiagramDoc({
      title: node.label || relPath || 'Architecture Diagram',
    });
  }

  private hydrateNodeDiagram(node: MindspaceNode): MindspaceNode {
    const doc = this.resolveNodeDiagramDoc(node);
    if (!doc) return node;
    return {
      ...node,
      label: node.label || doc.title,
      diagramDoc: doc,
    };
  }

  async createNode(input: MindspaceNodeCreateRequest): Promise<MindspaceNode> {
    let layerId = input.layerId?.trim();
    if (!layerId) {
      const def = await this.ensureDefaultLayer();
      layerId = def.id;
    } else if (!this.getLayer(layerId)) {
      throw new MindspaceError(404, `Layer not found: ${layerId}`, 'LAYER_NOT_FOUND');
    }

    const id = input.id?.trim() || `node_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const type = input.type ?? (input.file ? 'file' : input.url ? 'link' : 'text');
    const childLayerId = input.childLayerId ?? input.targetLayerId ?? null;
    if (childLayerId && !this.getLayer(childLayerId)) {
      throw new MindspaceError(404, `Child layer not found: ${childLayerId}`, 'CHILD_LAYER_NOT_FOUND');
    }

    let fileRelPath = input.file ?? null;
    if (!fileRelPath && input.linkedNoteId) {
      const linked = this.getNode(input.linkedNoteId);
      if (linked?.file) {
        fileRelPath = linked.file;
      }
    }

    let text = input.text ?? '';
      if (!text && type === 'file' && fileRelPath) {
      if (fileRelPath.toLowerCase().endsWith('.diagram.json')) {
        try {
          const diag = this.vaultService.getDiagram(fileRelPath);
          if (diag) {
            text = `# ${diag.title}\n\nIT Diagram (${diag.doc.nodes.length} shapes, ${diag.doc.connectors.length} connectors)`;
          }
        } catch {
          // ignore invalid vault path during hydration
        }
      } else {
        try {
          const note = this.vaultService.getNote(fileRelPath);
          if (note) {
            text = note.rawMarkdown;
          }
        } catch {
          // ignore invalid vault path during hydration
        }
      }
    }

    const extra: Record<string, unknown> =
      input.extra && typeof input.extra === 'object' ? { ...input.extra } : {};
    if (fileRelPath && fileRelPath.toLowerCase().endsWith('.diagram.json') && !extra.adstraticaKind) {
      extra.adstraticaKind = 'diagram';
      extra.diagramPath = fileRelPath;
    }
    for (const [k, v] of Object.entries(input)) {
      if (!KNOWN_NODE_PAYLOAD_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }

    const showGhost = Boolean(input.showGhostPreview ?? input.ghostPreview ?? Boolean(childLayerId));
    const displayMode: ObjectDisplayMode = input.displayMode ?? 'sticky';

    try {
      this.db
        .prepare(
          `INSERT INTO mindspace_nodes (
             id, layer_id, type, x, y, width, height, color, text,
             file_rel_path, subpath, url, label, background, background_style,
             display_mode, child_layer_id, linked_note_id, linked_from_node_id,
             z_index, show_ghost_preview, extra_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          layerId,
          type,
          Number(input.x ?? 100),
          Number(input.y ?? 100),
          Number(input.width ?? 280),
          Number(input.height ?? 160),
          input.color ?? null,
          text,
          fileRelPath,
          input.subpath ?? null,
          input.url ?? null,
          input.label ?? null,
          input.background ?? null,
          input.backgroundStyle ?? null,
          displayMode,
          childLayerId,
          input.linkedNoteId ?? null,
          input.linkedFromNodeId ?? null,
          Math.round(Number(input.zIndex ?? 1)),
          showGhost ? 1 : 0,
          JSON.stringify(extra),
          now,
          now,
        );
    } catch (err) {
      mapSqliteInsertError(err, 'Node', id);
    }

    await this.syncLayerCanvas(layerId);
    return this.getNode(id)!;
  }

  async updateNode(id: string, patch: MindspaceNodeUpdateRequest): Promise<MindspaceNode> {
    const existing = this.getNode(id);

    // Handle direct .canvas file patch (preserves x-externalMeta & x-nodeTag)
    let patchedCanvasNode: Record<string, unknown> | null = null;
    if (patch.canvasPath) {
      try {
        this.vaultService.resolveSafeVaultPath(patch.canvasPath, { requiredExt: '.canvas' });
      } catch (err) {
        throw new MindspaceError(
          400,
          err instanceof Error ? err.message : 'Invalid canvas path',
          'INVALID_CANVAS_PATH',
        );
      }
      let canvas = this.vaultService.getCanvas(patch.canvasPath);
      if (!canvas) {
        await this.vaultService.sync();
        canvas = this.vaultService.getCanvas(patch.canvasPath);
      }
      if (!canvas) {
        throw new MindspaceError(404, `Canvas not found: ${patch.canvasPath}`, 'CANVAS_NOT_FOUND');
      }
      const idx = canvas.nodes.findIndex((n) => n.id === id);
      if (idx === -1) {
        throw new MindspaceError(404, `Node ${id} not found in ${patch.canvasPath}`, 'NOT_FOUND');
      }
      const prevNode = canvas.nodes[idx]!;
      const nextCanvasNode: Record<string, unknown> = { ...prevNode };
      if (patch.x !== undefined) nextCanvasNode.x = Number(patch.x);
      if (patch.y !== undefined) nextCanvasNode.y = Number(patch.y);
      if (patch.width !== undefined) nextCanvasNode.width = Number(patch.width);
      if (patch.height !== undefined) nextCanvasNode.height = Number(patch.height);
      if (patch.text !== undefined) nextCanvasNode.text = patch.text;
      if (patch.color !== undefined) nextCanvasNode.color = patch.color;
      if (patch.file !== undefined) nextCanvasNode.file = patch.file;
      if (patch.subpath !== undefined) nextCanvasNode.subpath = patch.subpath;
      if (patch.url !== undefined) nextCanvasNode.url = patch.url;
      if (patch.label !== undefined) nextCanvasNode.label = patch.label;
      for (const [k, v] of Object.entries(patch)) {
        if (!KNOWN_NODE_PAYLOAD_KEYS.has(k) && v !== undefined) {
          nextCanvasNode[k] = v;
        }
      }
      const nextNodes = [...canvas.nodes];
      nextNodes[idx] = nextCanvasNode;
      await this.vaultService.upsertCanvas(canvas.relPath, {
        ...canvas.extra,
        nodes: nextNodes as unknown as JsonCanvasNode[],
        edges: canvas.edges as unknown as JsonCanvasEdge[],
      });
      patchedCanvasNode = nextCanvasNode;
    }

    if (!existing) {
      if (patchedCanvasNode) {
        const now = Date.now();
        return {
          id,
          layerId: patch.layerId ?? 'vault-canvas',
          type: (patchedCanvasNode.type as MindspaceNode['type']) ?? 'text',
          x: Number(patchedCanvasNode.x ?? 0),
          y: Number(patchedCanvasNode.y ?? 0),
          width: Number(patchedCanvasNode.width ?? 280),
          height: Number(patchedCanvasNode.height ?? 160),
          color: (patchedCanvasNode.color as string | undefined) ?? null,
          text: String(patchedCanvasNode.text ?? ''),
          file: (patchedCanvasNode.file as string | undefined) ?? null,
          subpath: (patchedCanvasNode.subpath as string | undefined) ?? null,
          url: (patchedCanvasNode.url as string | undefined) ?? null,
          label: (patchedCanvasNode.label as string | undefined) ?? null,
          background: (patchedCanvasNode.background as string | undefined) ?? null,
          backgroundStyle:
            (patchedCanvasNode.backgroundStyle as MindspaceNode['backgroundStyle']) ?? null,
          displayMode: patch.displayMode ?? 'sticky',
          childLayerId: null,
          targetLayerId: null,
          noteRelPath: (patchedCanvasNode.file as string | undefined) ?? null,
          linkedNoteId: null,
          linkedFromNodeId: null,
          zIndex: 1,
          showGhostPreview: false,
          ghostPreview: false,
          extra: patchedCanvasNode,
          createdAtMs: now,
          updatedAtMs: now,
        };
      }
      throw new MindspaceError(404, `Node not found: ${id}`, 'NOT_FOUND');
    }

    const nextChildLayer =
      patch.childLayerId !== undefined
        ? patch.childLayerId
        : patch.targetLayerId !== undefined
          ? patch.targetLayerId
          : existing.childLayerId;
    if (nextChildLayer && !this.getLayer(nextChildLayer)) {
      throw new MindspaceError(404, `Child layer not found: ${nextChildLayer}`, 'CHILD_LAYER_NOT_FOUND');
    }

    const nextExtra: Record<string, unknown> = { ...(existing.extra ?? {}) };
    if (patch.extra && typeof patch.extra === 'object') {
      Object.assign(nextExtra, patch.extra);
    }
    for (const [k, v] of Object.entries(patch)) {
      if (!KNOWN_NODE_PAYLOAD_KEYS.has(k) && v !== undefined) {
        nextExtra[k] = v;
      }
    }

    const nextShowGhost =
      patch.showGhostPreview !== undefined
        ? patch.showGhostPreview
        : patch.ghostPreview !== undefined
          ? patch.ghostPreview
          : existing.showGhostPreview;

    const nextLayerId = patch.layerId ?? existing.layerId;
    if (nextLayerId !== existing.layerId && !this.getLayer(nextLayerId)) {
      throw new MindspaceError(404, `Layer not found: ${nextLayerId}`, 'LAYER_NOT_FOUND');
    }

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE mindspace_nodes
         SET layer_id = ?, type = ?, x = ?, y = ?, width = ?, height = ?, color = ?, text = ?,
             file_rel_path = ?, subpath = ?, url = ?, label = ?, background = ?, background_style = ?,
             display_mode = ?, child_layer_id = ?, linked_note_id = ?, linked_from_node_id = ?,
             z_index = ?, show_ghost_preview = ?, extra_json = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        nextLayerId,
        patch.type ?? existing.type,
        patch.x !== undefined ? Number(patch.x) : existing.x,
        patch.y !== undefined ? Number(patch.y) : existing.y,
        patch.width !== undefined ? Number(patch.width) : existing.width,
        patch.height !== undefined ? Number(patch.height) : existing.height,
        patch.color !== undefined ? patch.color : existing.color ?? null,
        patch.text !== undefined ? patch.text : existing.text,
        patch.file !== undefined ? patch.file : existing.file ?? null,
        patch.subpath !== undefined ? patch.subpath : existing.subpath ?? null,
        patch.url !== undefined ? patch.url : existing.url ?? null,
        patch.label !== undefined ? patch.label : existing.label ?? null,
        patch.background !== undefined ? patch.background : existing.background ?? null,
        patch.backgroundStyle !== undefined ? patch.backgroundStyle : existing.backgroundStyle ?? null,
        patch.displayMode ?? existing.displayMode,
        nextChildLayer,
        patch.linkedNoteId !== undefined ? patch.linkedNoteId : existing.linkedNoteId,
        patch.linkedFromNodeId !== undefined ? patch.linkedFromNodeId : existing.linkedFromNodeId,
        patch.zIndex !== undefined ? Math.round(Number(patch.zIndex)) : existing.zIndex,
        nextShowGhost ? 1 : 0,
        JSON.stringify(nextExtra),
        now,
        id,
      );

    if (!patch.canvasPath) {
      await this.syncLayerCanvas(nextLayerId);
      if (nextLayerId !== existing.layerId) {
        await this.syncLayerCanvas(existing.layerId);
      }
    }
    return this.getNode(id)!;
  }

  async deleteNode(id: string): Promise<boolean> {
    const existing = this.getNode(id);
    if (!existing) return false;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`DELETE FROM mindspace_edges WHERE from_node = ? OR to_node = ?`).run(id, id);
      this.db
        .prepare(`DELETE FROM mindspace_cross_links WHERE source_node_id = ? OR target_node_id = ?`)
        .run(id, id);

      const directNotes = this.db
        .prepare(`SELECT id FROM mindspace_z_notes WHERE target_id = ?`)
        .all(id) as unknown as Array<{ id: string }>;
      const toDeleteIds = directNotes.map((r) => r.id);
      const seen = new Set(toDeleteIds);
      const queue = [...toDeleteIds];
      while (queue.length > 0) {
        const parentNoteId = queue.shift()!;
        const childNotes = this.db
          .prepare(`SELECT id FROM mindspace_z_notes WHERE target_id = ?`)
          .all(parentNoteId) as unknown as Array<{ id: string }>;
        for (const ch of childNotes) {
          if (!seen.has(ch.id)) {
            seen.add(ch.id);
            queue.push(ch.id);
            toDeleteIds.push(ch.id);
          }
        }
      }
      for (const noteId of toDeleteIds) {
        this.db.prepare(`DELETE FROM mindspace_z_notes WHERE id = ?`).run(noteId);
      }

      this.db
        .prepare(`UPDATE mindspace_nodes SET linked_from_node_id = NULL WHERE linked_from_node_id = ?`)
        .run(id);
      this.db
        .prepare(`UPDATE mindspace_nodes SET linked_note_id = NULL WHERE linked_note_id = ?`)
        .run(id);
      this.db.prepare(`DELETE FROM mindspace_calendar_links WHERE node_id = ?`).run(id);
      this.db.prepare(`DELETE FROM mindspace_nodes WHERE id = ?`).run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    await this.syncLayerCanvas(existing.layerId);
    return true;
  }

  listEdges(layerId?: string): MindspaceEdge[] {
    const rows = layerId
      ? (this.db
          .prepare(`SELECT * FROM mindspace_edges WHERE layer_id = ? ORDER BY created_at_ms ASC`)
          .all(layerId) as unknown as EdgeRow[])
      : (this.db
          .prepare(`SELECT * FROM mindspace_edges ORDER BY created_at_ms ASC`)
          .all() as unknown as EdgeRow[]);
    return rows.map(mapEdgeRow);
  }

  async createEdge(input: MindspaceEdgeCreateRequest): Promise<MindspaceEdge> {
    if (!this.getLayer(input.layerId)) {
      throw new MindspaceError(404, `Layer not found: ${input.layerId}`, 'LAYER_NOT_FOUND');
    }
    const id = input.id?.trim() || `edge_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    try {
      this.db
        .prepare(
          `INSERT INTO mindspace_edges
             (id, layer_id, from_node, to_node, from_side, to_side, from_end, to_end, color, label, extra_json, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        )
        .run(
          id,
          input.layerId,
          input.fromNode,
          input.toNode,
          input.fromSide ?? null,
          input.toSide ?? null,
          input.fromEnd ?? null,
          input.toEnd ?? 'arrow',
          input.color ?? null,
          input.label ?? null,
          now,
          now,
        );
    } catch (err) {
      mapSqliteInsertError(err, 'Edge', id);
    }
    await this.syncLayerCanvas(input.layerId);
    const row = this.db
      .prepare(`SELECT * FROM mindspace_edges WHERE id = ?`)
      .get(id) as unknown as EdgeRow;
    return mapEdgeRow(row);
  }

  async updateEdge(
    id: string,
    patch: Partial<Omit<MindspaceEdgeCreateRequest, 'id' | 'layerId'>>,
  ): Promise<MindspaceEdge> {
    const row = this.db
      .prepare(`SELECT * FROM mindspace_edges WHERE id = ?`)
      .get(id) as unknown as EdgeRow | undefined;
    if (!row) {
      throw new MindspaceError(404, `Edge not found: ${id}`, 'NOT_FOUND');
    }
    const existing = mapEdgeRow(row);
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE mindspace_edges
         SET from_node = ?, to_node = ?, from_side = ?, to_side = ?, from_end = ?, to_end = ?, color = ?, label = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        patch.fromNode ?? existing.fromNode,
        patch.toNode ?? existing.toNode,
        patch.fromSide !== undefined ? patch.fromSide : existing.fromSide ?? null,
        patch.toSide !== undefined ? patch.toSide : existing.toSide ?? null,
        patch.fromEnd !== undefined ? patch.fromEnd : existing.fromEnd ?? null,
        patch.toEnd !== undefined ? patch.toEnd : existing.toEnd ?? null,
        patch.color !== undefined ? patch.color : existing.color ?? null,
        patch.label !== undefined ? patch.label : existing.label ?? null,
        now,
        id,
      );
    await this.syncLayerCanvas(existing.layerId);
    const updated = this.db
      .prepare(`SELECT * FROM mindspace_edges WHERE id = ?`)
      .get(id) as unknown as EdgeRow;
    return mapEdgeRow(updated);
  }

  async deleteEdge(id: string): Promise<boolean> {
    const row = this.db.prepare(`SELECT layer_id FROM mindspace_edges WHERE id = ?`).get(id) as
      | { layer_id: string }
      | undefined;
    if (!row) return false;
    this.db.prepare(`DELETE FROM mindspace_edges WHERE id = ?`).run(id);
    await this.syncLayerCanvas(row.layer_id);
    return true;
  }

  listLinks(filter?: { layerId?: string; nodeId?: string }): MindspaceCrossLayerLink[] {
    let rows: CrossLinkRow[];
    if (filter?.nodeId) {
      rows = this.db
        .prepare(
          `SELECT * FROM mindspace_cross_links
           WHERE source_node_id = ? OR target_node_id = ?
           ORDER BY created_at_ms ASC`,
        )
        .all(filter.nodeId, filter.nodeId) as unknown as CrossLinkRow[];
    } else if (filter?.layerId) {
      rows = this.db
        .prepare(
          `SELECT * FROM mindspace_cross_links
           WHERE source_layer_id = ? OR target_layer_id = ?
           ORDER BY created_at_ms ASC`,
        )
        .all(filter.layerId, filter.layerId) as unknown as CrossLinkRow[];
    } else {
      rows = this.db
        .prepare(`SELECT * FROM mindspace_cross_links ORDER BY created_at_ms ASC`)
        .all() as unknown as CrossLinkRow[];
    }

    return rows.map((row) => {
      const srcNode = this.getNode(row.source_node_id);
      const dstNode = this.getNode(row.target_node_id);
      const isInvisible = Boolean(row.is_invisible);
      const isShared = Boolean(row.is_shared);
      return {
        id: row.id,
        sourceLayerId: row.source_layer_id,
        sourceNodeId: row.source_node_id,
        targetLayerId: row.target_layer_id,
        targetNodeId: row.target_node_id,
        fromLayerId: row.source_layer_id,
        fromNodeId: row.source_node_id,
        toLayerId: row.target_layer_id,
        toNodeId: row.target_node_id,
        isInvisible,
        isShared,
        visibility: isInvisible ? 'invisible' : 'visible',
        sharedEntity: row.shared_entity,
        label: row.label,
        sourceNodeText: srcNode?.text ?? null,
        targetNodeText: dstNode?.text ?? null,
        createdAtMs: Number(row.created_at_ms),
      };
    });
  }

  createLink(input: MindspaceCrossLayerLinkCreateRequest): MindspaceCrossLayerLink {
    const sourceNodeId = (input.fromNodeId ?? input.sourceNodeId ?? '').trim();
    const targetNodeId = (input.toNodeId ?? input.targetNodeId ?? '').trim();
    if (!sourceNodeId || !targetNodeId) {
      throw new MindspaceError(400, 'sourceNodeId and targetNodeId are required', 'INVALID_LINK');
    }

    let sourceLayerId = (input.fromLayerId ?? input.sourceLayerId ?? '').trim();
    let targetLayerId = (input.toLayerId ?? input.targetLayerId ?? '').trim();

    if (!sourceLayerId) {
      const n = this.getNode(sourceNodeId);
      if (!n) throw new MindspaceError(404, `Source node not found: ${sourceNodeId}`, 'NODE_NOT_FOUND');
      sourceLayerId = n.layerId;
    }
    if (!targetLayerId) {
      const n = this.getNode(targetNodeId);
      if (!n) throw new MindspaceError(404, `Target node not found: ${targetNodeId}`, 'NODE_NOT_FOUND');
      targetLayerId = n.layerId;
    }

    if (!this.getLayer(sourceLayerId) || !this.getLayer(targetLayerId)) {
      throw new MindspaceError(404, 'Source or target layer not found', 'LAYER_NOT_FOUND');
    }

    const isInvisible =
      input.visibility !== undefined
        ? input.visibility === 'invisible'
        : Boolean(input.invisible ?? input.isInvisible ?? false);
    const isShared = Boolean(input.shared ?? input.isShared ?? Boolean(input.sharedEntity));
    const sharedEntity = input.sharedEntity ?? null;
    const label = input.label ?? sharedEntity ?? null;
    const id = `link_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO mindspace_cross_links
           (id, source_layer_id, source_node_id, target_layer_id, target_node_id, is_invisible, is_shared, shared_entity, label, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        sourceLayerId,
        sourceNodeId,
        targetLayerId,
        targetNodeId,
        isInvisible ? 1 : 0,
        isShared ? 1 : 0,
        sharedEntity,
        label,
        now,
      );

    return this.listLinks({ nodeId: sourceNodeId }).find((l) => l.id === id)!;
  }

  deleteLink(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM mindspace_cross_links WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  computeGhostPreviews(
    layerId: string,
    nodes?: MindspaceNode[],
    links?: MindspaceCrossLayerLink[],
  ): MindspaceGhostPreview[] {
    const layerNodes = nodes ?? this.listNodes(layerId);
    const layerLinks = links ?? this.listLinks({ layerId });
    const previews: MindspaceGhostPreview[] = [];

    for (const node of layerNodes) {
      if (node.childLayerId) {
        const childLayer = this.getLayer(node.childLayerId);
        const childNodes = this.listNodes(node.childLayerId);
        const snippet = childNodes
          .map((c) => c.text || c.label || c.file || '')
          .filter(Boolean)
          .join(' · ')
          .slice(0, 240);
        previews.push({
          id: `ghost_${node.id}`,
          sourceNodeId: node.id,
          targetLayerId: node.childLayerId,
          targetNodeId: childNodes[0]?.id ?? node.id,
          title: childLayer?.name ?? 'Nested Layer',
          previewText: snippet || `Layer: ${childLayer?.name ?? node.childLayerId}`,
          opacity: 0.38,
        });
        continue;
      }

      if (node.showGhostPreview) {
        const outLink = layerLinks.find((l) => l.sourceNodeId === node.id);
        const inLink = !outLink ? layerLinks.find((l) => l.targetNodeId === node.id) : undefined;
        if (outLink) {
          const targetNode = this.getNode(outLink.targetNodeId);
          const targetLayer = this.getLayer(outLink.targetLayerId);
          const calSummary = targetNode?.calendarEvent
            ? `${targetNode.calendarEvent.badgeLabel}: ${targetNode.calendarEvent.title} (${targetNode.calendarEvent.startDateIso})`
            : null;
          previews.push({
            id: `ghost_${node.id}`,
            sourceNodeId: node.id,
            targetLayerId: outLink.targetLayerId,
            targetNodeId: outLink.targetNodeId,
            title: targetLayer?.name ?? outLink.label ?? 'Linked Object',
            previewText: (calSummary ?? targetNode?.text ?? outLink.targetNodeText ?? '').slice(0, 240),
            opacity: 0.38,
          });
        } else if (inLink) {
          const sourceNode = this.getNode(inLink.sourceNodeId);
          const sourceLayer = this.getLayer(inLink.sourceLayerId);
          const calSummary = sourceNode?.calendarEvent
            ? `${sourceNode.calendarEvent.badgeLabel}: ${sourceNode.calendarEvent.title} (${sourceNode.calendarEvent.startDateIso})`
            : null;
          previews.push({
            id: `ghost_${node.id}`,
            sourceNodeId: node.id,
            targetLayerId: inLink.sourceLayerId,
            targetNodeId: inLink.sourceNodeId,
            title: sourceLayer?.name ?? inLink.label ?? 'Linked Object',
            previewText: (calSummary ?? sourceNode?.text ?? inLink.sourceNodeText ?? '').slice(0, 240),
            opacity: 0.38,
          });
        } else if (node.linkedNoteId) {
          const linkedNode = this.getNode(node.linkedNoteId);
          if (linkedNode) {
            const targetLayer = this.getLayer(linkedNode.layerId);
            previews.push({
              id: `ghost_${node.id}`,
              sourceNodeId: node.id,
              targetLayerId: linkedNode.layerId,
              targetNodeId: linkedNode.id,
              title: targetLayer?.name ?? linkedNode.label ?? 'Linked Note',
              previewText: linkedNode.text.slice(0, 240),
              opacity: 0.38,
            });
          }
        }
      }
    }

    return previews;
  }

  listDrawings(layerId?: string): VectorStroke[] {
    const rows = layerId
      ? (this.db
          .prepare(`SELECT * FROM mindspace_drawings WHERE layer_id = ? ORDER BY z_index ASC, created_at_ms ASC`)
          .all(layerId) as unknown as DrawingRow[])
      : (this.db
          .prepare(`SELECT * FROM mindspace_drawings ORDER BY z_index ASC, created_at_ms ASC`)
          .all() as unknown as DrawingRow[]);

    return rows.map((row) => ({
      id: row.id,
      layerId: row.layer_id,
      color: row.color,
      width: Number(row.width),
      opacity: Number(row.opacity),
      points: JSON.parse(row.points_json) as VectorPointObj[],
      zIndex: Number(row.z_index),
      createdAtMs: Number(row.created_at_ms),
    }));
  }

  createDrawing(input: VectorStrokeCreateRequest): VectorStroke {
    if (!this.getLayer(input.layerId)) {
      throw new MindspaceError(404, `Layer not found: ${input.layerId}`, 'LAYER_NOT_FOUND');
    }
    const normalizedPoints: VectorPointObj[] = [];
    for (const pt of input.points) {
      if (Array.isArray(pt)) {
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new MindspaceError(400, 'Drawing point coordinates must be finite numbers', 'INVALID_POINT');
        }
        normalizedPoints.push({ x, y });
      } else if (pt && typeof pt === 'object') {
        const x = Number(pt.x);
        const y = Number(pt.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new MindspaceError(400, 'Drawing point coordinates must be finite numbers', 'INVALID_POINT');
        }
        normalizedPoints.push(
          pt.pressure !== undefined && Number.isFinite(Number(pt.pressure))
            ? { x, y, pressure: Number(pt.pressure) }
            : { x, y },
        );
      }
    }
    if (normalizedPoints.length === 0) {
      throw new MindspaceError(400, 'Drawing must contain at least one point', 'EMPTY_STROKE');
    }

    const id = input.id?.trim() || `stroke_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const color = input.color?.trim() || '#38BDF8';
    const width = Number(input.width ?? 3);
    const opacity = Number(input.opacity ?? 1.0);
    const zIndex = Math.round(Number(input.zIndex ?? 10));

    try {
      this.db
        .prepare(
          `INSERT INTO mindspace_drawings
             (id, layer_id, color, width, opacity, points_json, z_index, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.layerId, color, width, opacity, JSON.stringify(normalizedPoints), zIndex, now);
    } catch (err) {
      mapSqliteInsertError(err, 'Drawing', id);
    }

    return {
      id,
      layerId: input.layerId,
      color,
      width,
      opacity,
      points: normalizedPoints,
      zIndex,
      createdAtMs: now,
    };
  }

  deleteDrawing(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM mindspace_drawings WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  listZNotes(layerId?: string): FloatingZNote[] {
    const rows = layerId
      ? (this.db
          .prepare(
            `SELECT * FROM mindspace_z_notes
             WHERE layer_id = ?
             ORDER BY z_index ASC, created_at_ms ASC`,
          )
          .all(layerId) as unknown as ZNoteRow[])
      : (this.db
          .prepare(
            `SELECT * FROM mindspace_z_notes
             ORDER BY z_index ASC, created_at_ms ASC`,
          )
          .all() as unknown as ZNoteRow[]);
    return rows.map(mapZNoteRow);
  }

  getZNote(id: string): FloatingZNote | null {
    const row = this.db
      .prepare(`SELECT * FROM mindspace_z_notes WHERE id = ?`)
      .get(id) as ZNoteRow | undefined;
    return row ? mapZNoteRow(row) : null;
  }

  createZNote(input: FloatingZNoteCreateRequest): FloatingZNote {
    if (!this.getLayer(input.layerId)) {
      throw new MindspaceError(404, `Layer not found: ${input.layerId}`, 'LAYER_NOT_FOUND');
    }
    const targetId = (input.targetId ?? input.parentId ?? '').trim();
    if (!targetId) {
      throw new MindspaceError(400, 'targetId or parentId is required for floating z-note', 'MISSING_TARGET_ID');
    }
    const targetType: FloatingZNoteTargetType = input.targetType ?? 'node';
    const content = input.text ?? input.content ?? '';
    const isVisible = input.visible !== undefined ? input.visible : input.isVisible !== undefined ? input.isVisible : true;
    const id = input.id?.trim() || `znote_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();

    try {
      this.db
        .prepare(
          `INSERT INTO mindspace_z_notes
             (id, layer_id, target_type, target_id, x, y, width, height, z_index, content, color, is_visible, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.layerId,
          targetType,
          targetId,
          Number(input.x ?? 0),
          Number(input.y ?? 0),
          Number(input.width ?? 220),
          Number(input.height ?? 140),
          Math.round(Number(input.zIndex ?? 10)),
          content,
          input.color ?? '#FEF08A',
          isVisible ? 1 : 0,
          now,
          now,
        );
    } catch (err) {
      mapSqliteInsertError(err, 'Floating note', id);
    }

    return this.getZNote(id)!;
  }

  updateZNote(id: string, patch: FloatingZNoteUpdateRequest): FloatingZNote {
    const existing = this.getZNote(id);
    if (!existing) {
      throw new MindspaceError(404, `Floating note not found: ${id}`, 'NOT_FOUND');
    }

    let nextZ = existing.zIndex;
    if (patch.bringToFront) {
      const row = this.db
        .prepare(`SELECT COALESCE(MAX(z_index), 0) AS max_z FROM mindspace_z_notes WHERE layer_id = ?`)
        .get(existing.layerId) as { max_z: number };
      nextZ = Math.max(Number(row.max_z) + 1, existing.zIndex + 1);
    } else if (patch.sendToBack) {
      const row = this.db
        .prepare(`SELECT COALESCE(MIN(z_index), 1) AS min_z FROM mindspace_z_notes WHERE layer_id = ?`)
        .get(existing.layerId) as { min_z: number };
      nextZ = Number(row.min_z) - 1;
    } else if (patch.zIndex !== undefined) {
      nextZ = Math.round(Number(patch.zIndex));
    }

    const nextContent =
      patch.text !== undefined
        ? patch.text
        : patch.content !== undefined
          ? patch.content
          : existing.content;
    const nextVisible =
      patch.visible !== undefined
        ? patch.visible
        : patch.isVisible !== undefined
          ? patch.isVisible
          : existing.isVisible;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE mindspace_z_notes
         SET x = ?, y = ?, width = ?, height = ?, z_index = ?, content = ?, color = ?, is_visible = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        patch.x !== undefined ? Number(patch.x) : existing.x,
        patch.y !== undefined ? Number(patch.y) : existing.y,
        patch.width !== undefined ? Number(patch.width) : existing.width,
        patch.height !== undefined ? Number(patch.height) : existing.height,
        nextZ,
        nextContent,
        patch.color ?? existing.color,
        nextVisible ? 1 : 0,
        now,
        id,
      );

    return this.getZNote(id)!;
  }

  deleteZNote(id: string): boolean {
    const existing = this.getZNote(id);
    if (!existing) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const queue = [id];
      const seen = new Set<string>([id]);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const children = this.db
          .prepare(`SELECT id FROM mindspace_z_notes WHERE target_id = ?`)
          .all(cur) as unknown as Array<{ id: string }>;
        for (const ch of children) {
          if (!seen.has(ch.id)) {
            seen.add(ch.id);
            queue.push(ch.id);
          }
        }
      }
      for (const noteId of seen) {
        this.db.prepare(`DELETE FROM mindspace_z_notes WHERE id = ?`).run(noteId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return true;
  }

  async createVaultMindspaceNote(input: MindspaceVaultNoteCreateRequest) {
    try {
      this.vaultService.resolveSafeVaultPath(input.path, { requiredExt: '.md' });
    } catch (err) {
      throw new MindspaceError(
        400,
        err instanceof Error ? err.message : 'Invalid note path',
        'INVALID_NOTE_PATH',
      );
    }

    const vaultNote = await this.vaultService.upsertNote(input.path, input.content);
    let layerId = input.layerId?.trim();
    if (!layerId) {
      const def = await this.ensureDefaultLayer();
      layerId = def.id;
    } else if (!this.getLayer(layerId)) {
      throw new MindspaceError(404, `Layer not found: ${layerId}`, 'LAYER_NOT_FOUND');
    }

    const existingNodeRow = this.db
      .prepare(`SELECT * FROM mindspace_nodes WHERE layer_id = ? AND file_rel_path = ? LIMIT 1`)
      .get(layerId, vaultNote.relPath) as NodeRow | undefined;

    let node: MindspaceNode;
    if (existingNodeRow) {
      node = await this.updateNode(existingNodeRow.id, {
        text: vaultNote.rawMarkdown,
        displayMode: input.displayMode ?? existingNodeRow.display_mode,
        label: input.title ?? existingNodeRow.label,
      });
    } else {
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM mindspace_nodes WHERE layer_id = ?`)
        .get(layerId) as { cnt: number };
      const offset = Number(countRow.cnt);
      node = await this.createNode({
        layerId,
        type: 'file',
        file: vaultNote.relPath,
        text: vaultNote.rawMarkdown,
        label: input.title ?? vaultNote.title,
        displayMode: input.displayMode ?? 'inline',
        x: input.x ?? 100 + (offset % 3) * 340,
        y: input.y ?? 100 + Math.floor(offset / 3) * 240,
        width: input.width ?? 420,
        height: input.height ?? 280,
      });
    }

    return {
      id: node.id,
      noteId: node.id,
      vaultNote,
      node,
    };
  }

  async createDiagramNode(
    layerIdInput: string,
    input: MindspaceCreateDiagramNodeRequest,
  ): Promise<MindspaceDiagramNodeResponse> {
    const layer = this.getLayer(layerIdInput);
    if (!layer) {
      throw new MindspaceError(404, `Layer not found: ${layerIdInput}`, 'LAYER_NOT_FOUND');
    }

    let doc: AdstraticaDiagramDoc;
    if (input.doc !== undefined) {
      const validated = validateAndNormalizeDiagramDoc(input.doc);
      if (!validated.ok) {
        throw new MindspaceError(400, validated.error, 'VALIDATION_ERROR');
      }
      doc = input.title?.trim()
        ? { ...validated.doc, title: input.title.trim() }
        : validated.doc;
    } else {
      doc = createEmptyDiagramDoc({
        title: input.title?.trim() || 'Architecture Diagram',
      });
    }

    const slug = sanitizeSegment(doc.title, 'diagram');
    const shortUid = crypto.randomUUID().slice(0, 8);
    const relPathCandidate =
      input.path?.trim() ||
      `${sanitizeFolderPrefix(layer.folderPath)}/diagrams/${slug}-${shortUid}.diagram.json`;

    let vaultDiagram;
    try {
      vaultDiagram = await this.vaultService.upsertDiagram(relPathCandidate, doc);
    } catch (err) {
      if (err instanceof VaultPathError) {
        throw new MindspaceError(400, err.message, 'INVALID_PATH');
      }
      if (err instanceof VaultValidationError) {
        throw new MindspaceError(400, err.message, 'VALIDATION_ERROR');
      }
      throw err;
    }

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM mindspace_nodes WHERE layer_id = ?`)
      .get(layer.id) as { cnt: number };
    const offset = Number(countRow.cnt);

    const summaryText = `# ${vaultDiagram.doc.title}\n\nIT Diagram (${vaultDiagram.doc.nodes.length} shapes · ${vaultDiagram.doc.connectors.length} connectors)`;
    const node = await this.createNode({
      layerId: layer.id,
      type: 'file',
      file: vaultDiagram.relPath,
      label: vaultDiagram.doc.title,
      text: summaryText,
      color: input.color ?? null,
      displayMode: input.displayMode ?? 'inline',
      x: input.x ?? 120 + (offset % 3) * 360,
      y: input.y ?? 120 + Math.floor(offset / 3) * 260,
      width: input.width ?? 440,
      height: input.height ?? 300,
      extra: {
        adstraticaKind: 'diagram',
        diagramPath: vaultDiagram.relPath,
      },
    });

    return {
      id: node.id,
      node,
      diagram: vaultDiagram.doc,
      relPath: vaultDiagram.relPath,
    };
  }

  async updateDiagramNode(
    nodeId: string,
    input: MindspaceUpdateDiagramNodeRequest,
  ): Promise<MindspaceDiagramNodeResponse> {
    const existing = this.getNode(nodeId);
    if (!existing) {
      throw new MindspaceError(404, `Node not found: ${nodeId}`, 'NOT_FOUND');
    }

    const validated = validateAndNormalizeDiagramDoc(input.doc);
    if (!validated.ok) {
      throw new MindspaceError(400, validated.error, 'VALIDATION_ERROR');
    }

    const nextDoc: AdstraticaDiagramDoc = {
      ...validated.doc,
      title: input.title?.trim() || validated.doc.title,
      updatedAtMs: Date.now(),
    };

    const layer = this.getLayer(existing.layerId);
    const existingPath =
      (typeof existing.extra?.diagramPath === 'string' && existing.extra.diagramPath.trim()
        ? existing.extra.diagramPath.trim()
        : null) ??
      (existing.file && existing.file.toLowerCase().endsWith('.diagram.json')
        ? existing.file
        : null);

    const relPathCandidate =
      existingPath ??
      `${sanitizeFolderPrefix(layer?.folderPath ?? '')}/diagrams/${sanitizeSegment(nextDoc.title, 'diagram')}-${existing.id.slice(-8)}.diagram.json`;

    let vaultDiagram;
    try {
      vaultDiagram = await this.vaultService.upsertDiagram(relPathCandidate, nextDoc);
    } catch (err) {
      if (err instanceof VaultPathError) {
        throw new MindspaceError(400, err.message, 'INVALID_PATH');
      }
      if (err instanceof VaultValidationError) {
        throw new MindspaceError(400, err.message, 'VALIDATION_ERROR');
      }
      throw err;
    }

    const summaryText = `# ${vaultDiagram.doc.title}\n\nIT Diagram (${vaultDiagram.doc.nodes.length} shapes · ${vaultDiagram.doc.connectors.length} connectors)`;
    const updatedNode = await this.updateNode(existing.id, {
      type: 'file',
      file: vaultDiagram.relPath,
      label: vaultDiagram.doc.title,
      text: summaryText,
      ...(input.displayMode ? { displayMode: input.displayMode } : {}),
      extra: {
        ...(existing.extra ?? {}),
        adstraticaKind: 'diagram',
        diagramPath: vaultDiagram.relPath,
      },
    });

    return {
      id: updatedNode.id,
      node: updatedNode,
      diagram: vaultDiagram.doc,
      relPath: vaultDiagram.relPath,
    };
  }

  private async syncLayerCanvas(layerId: string): Promise<void> {
    const layer = this.getLayer(layerId);
    if (!layer || !layer.canvasRelPath) return;

    let existingExtra: Record<string, unknown> = {};
    try {
      const existingCanvas = this.vaultService.getCanvas(layer.canvasRelPath);
      if (existingCanvas?.extra) {
        existingExtra = existingCanvas.extra;
      }
    } catch {
      existingExtra = {};
    }

    const nodes = this.listNodes(layerId);
    const edges = this.listEdges(layerId);

    const canvasNodes: JsonCanvasNode[] = nodes.map((n) => {
      const base: Record<string, unknown> = {
        ...(n.extra ?? {}),
        id: n.id,
        type: n.type,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
      };
      if (n.color) base.color = n.color;
      if (n.type === 'text') {
        base.text = n.text;
      } else if (n.type === 'file') {
        base.file = n.file ?? '';
        if (n.subpath) base.subpath = n.subpath;
      } else if (n.type === 'link') {
        base.url = n.url ?? '';
      } else if (n.type === 'group') {
        if (n.label) base.label = n.label;
        if (n.background) base.background = n.background;
        if (n.backgroundStyle) base.backgroundStyle = n.backgroundStyle;
      }
      base['x-adstratica'] = {
        displayMode: n.displayMode,
        childLayerId: n.childLayerId,
        linkedNoteId: n.linkedNoteId,
        linkedFromNodeId: n.linkedFromNodeId,
        zIndex: n.zIndex,
        showGhostPreview: n.showGhostPreview,
      };
      return base as JsonCanvasNode;
    });

    const canvasEdges: JsonCanvasEdge[] = edges.map((e) => {
      const out: Record<string, unknown> = {
        ...(e.extra ?? {}),
        id: e.id,
        fromNode: e.fromNode,
        toNode: e.toNode,
      };
      if (e.fromSide) out.fromSide = e.fromSide;
      if (e.fromEnd) out.fromEnd = e.fromEnd;
      if (e.toSide) out.toSide = e.toSide;
      if (e.toEnd) out.toEnd = e.toEnd;
      if (e.color) out.color = e.color;
      if (e.label) out.label = e.label;
      return out as JsonCanvasEdge;
    });

    const doc: JsonCanvasDocument = {
      ...existingExtra,
      nodes: canvasNodes,
      edges: canvasEdges,
    };

    try {
      await this.vaultService.upsertCanvas(layer.canvasRelPath, doc);
    } catch {
      // Do not crash Mind Space writes if disk canvas path has issues; DB remains authoritative
    }
  }
}
