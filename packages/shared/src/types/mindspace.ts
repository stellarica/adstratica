import type {
  CalendarMindspaceSourceKind,
  MindspaceCalendarLinkRole,
} from './calendar.js';
import type { AdstraticaDiagramDoc } from './diagram.js';

export type JsonCanvasNodeType = 'text' | 'file' | 'link' | 'group';
export type JsonCanvasPresetColor = '1' | '2' | '3' | '4' | '5' | '6';

export interface JsonCanvasBaseNode {
  id: string;
  type: JsonCanvasNodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: JsonCanvasPresetColor | string;
  [extra: string]: unknown;
}

export interface JsonCanvasTextNode extends JsonCanvasBaseNode {
  type: 'text';
  text: string;
}

export interface JsonCanvasFileNode extends JsonCanvasBaseNode {
  type: 'file';
  file: string;
  subpath?: string;
}

export interface JsonCanvasLinkNode extends JsonCanvasBaseNode {
  type: 'link';
  url: string;
}

export interface JsonCanvasGroupNode extends JsonCanvasBaseNode {
  type: 'group';
  label?: string;
  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';
}

export type JsonCanvasNode =
  | JsonCanvasTextNode
  | JsonCanvasFileNode
  | JsonCanvasLinkNode
  | JsonCanvasGroupNode;

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: 'top' | 'right' | 'bottom' | 'left';
  fromEnd?: 'none' | 'arrow';
  toNode: string;
  toSide?: 'top' | 'right' | 'bottom' | 'left';
  toEnd?: 'none' | 'arrow';
  color?: JsonCanvasPresetColor | string;
  label?: string;
  [extra: string]: unknown;
}

export interface JsonCanvasDocument {
  nodes?: JsonCanvasNode[];
  edges?: JsonCanvasEdge[];
  [extra: string]: unknown;
}

export type ObjectDisplayMode = 'sticky' | 'inline' | 'full-file';

export interface MindspaceLayer {
  id: string;
  parentLayerId: string | null;
  parentId?: string | null;
  name: string;
  folderPath: string;
  folder?: string;
  canvasRelPath: string | null;
  sortOrder: number;
  globalNotesVisible?: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MindspaceLayerCreateRequest {
  id?: string;
  name: string;
  parentLayerId?: string | null;
  parentId?: string | null;
  folderPath?: string;
  folder?: string;
  canvasRelPath?: string | null;
  sortOrder?: number;
  globalNotesVisible?: boolean;
}

export interface MindspaceLayerUpdateRequest {
  name?: string;
  parentLayerId?: string | null;
  parentId?: string | null;
  folderPath?: string;
  folder?: string;
  sortOrder?: number;
  globalNotesVisible?: boolean;
}

export interface MindspaceNodeExt {
  nodeId: string;
  layerId: string;
  displayMode: ObjectDisplayMode;
  targetLayerId: string | null;
  noteRelPath: string | null;
  zIndex: number;
  showGhostPreview: boolean;
}

export interface MindspaceNode {
  id: string;
  layerId: string;
  type: JsonCanvasNodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string | null;
  text: string;
  file?: string | null;
  subpath?: string | null;
  url?: string | null;
  label?: string | null;
  background?: string | null;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat' | null;
  displayMode: ObjectDisplayMode;
  childLayerId: string | null;
  targetLayerId: string | null;
  noteRelPath: string | null;
  linkedNoteId: string | null;
  linkedFromNodeId: string | null;
  zIndex: number;
  showGhostPreview: boolean;
  ghostPreview: boolean;
  extra?: Record<string, unknown>;
  diagramDoc?: AdstraticaDiagramDoc | null;
  calendarEvent?: HydratedCalendarEventCard | null;
  linkedCalendarEvents?: HydratedCalendarEventCard[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MindspaceNodeCreateRequest {
  id?: string;
  layerId?: string;
  type?: JsonCanvasNodeType;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string | null;
  text?: string;
  file?: string | null;
  subpath?: string | null;
  url?: string | null;
  label?: string | null;
  background?: string | null;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat' | null;
  displayMode?: ObjectDisplayMode;
  childLayerId?: string | null;
  targetLayerId?: string | null;
  linkedNoteId?: string | null;
  linkedFromNodeId?: string | null;
  zIndex?: number;
  showGhostPreview?: boolean;
  ghostPreview?: boolean;
  [extra: string]: unknown;
}

export interface MindspaceNodeUpdateRequest {
  canvasPath?: string;
  layerId?: string;
  type?: JsonCanvasNodeType;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string | null;
  text?: string;
  file?: string | null;
  subpath?: string | null;
  url?: string | null;
  label?: string | null;
  background?: string | null;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat' | null;
  displayMode?: ObjectDisplayMode;
  childLayerId?: string | null;
  targetLayerId?: string | null;
  linkedNoteId?: string | null;
  linkedFromNodeId?: string | null;
  zIndex?: number;
  showGhostPreview?: boolean;
  ghostPreview?: boolean;
  [extra: string]: unknown;
}

export interface MindspaceEdge {
  id: string;
  layerId: string;
  fromNode: string;
  fromSide?: 'top' | 'right' | 'bottom' | 'left' | null;
  fromEnd?: 'none' | 'arrow' | null;
  toNode: string;
  toSide?: 'top' | 'right' | 'bottom' | 'left' | null;
  toEnd?: 'none' | 'arrow' | null;
  color?: string | null;
  label?: string | null;
  extra?: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MindspaceEdgeCreateRequest {
  id?: string;
  layerId: string;
  fromNode: string;
  toNode: string;
  fromSide?: 'top' | 'right' | 'bottom' | 'left';
  fromEnd?: 'none' | 'arrow';
  toSide?: 'top' | 'right' | 'bottom' | 'left';
  toEnd?: 'none' | 'arrow';
  color?: string | null;
  label?: string | null;
}

export interface MindspaceCrossLayerLink {
  id: string;
  sourceLayerId: string;
  sourceNodeId: string;
  targetLayerId: string;
  targetNodeId: string;
  fromLayerId?: string;
  fromNodeId?: string;
  toLayerId?: string;
  toNodeId?: string;
  isInvisible: boolean;
  isShared: boolean;
  visibility?: 'visible' | 'invisible';
  sharedEntity?: string | null;
  label: string | null;
  targetNodeText?: string | null;
  sourceNodeText?: string | null;
  createdAtMs: number;
}

export interface MindspaceCrossLayerLinkCreateRequest {
  sourceLayerId?: string;
  fromLayerId?: string;
  sourceNodeId?: string;
  fromNodeId?: string;
  targetLayerId?: string;
  toLayerId?: string;
  targetNodeId?: string;
  toNodeId?: string;
  isInvisible?: boolean;
  invisible?: boolean;
  visibility?: 'visible' | 'invisible';
  isShared?: boolean;
  shared?: boolean;
  sharedEntity?: string | null;
  label?: string | null;
}

export interface MindspaceGhostPreview {
  id?: string;
  sourceNodeId: string;
  targetLayerId: string;
  targetNodeId: string;
  title: string;
  previewText: string;
  opacity: number;
}

export interface VectorPointObj {
  x: number;
  y: number;
  pressure?: number;
}

export type VectorPointInput = VectorPointObj | [number, number] | number[];

export interface VectorStroke {
  id: string;
  layerId: string;
  color: string;
  width: number;
  opacity?: number;
  points: VectorPointObj[];
  zIndex: number;
  createdAtMs: number;
}

export interface VectorStrokeCreateRequest {
  id?: string;
  layerId: string;
  color?: string;
  width?: number;
  opacity?: number;
  points: VectorPointInput[];
  zIndex?: number;
}

export type FloatingZNoteTargetType =
  | 'canvas_node'
  | 'full_file'
  | 'z_note'
  | 'node'
  | 'full-file'
  | 'note';

export interface FloatingZNote {
  id: string;
  layerId: string;
  targetType: FloatingZNoteTargetType;
  targetId: string;
  parentId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  content: string;
  text: string;
  color: string;
  isVisible: boolean;
  visible: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface FloatingZNoteCreateRequest {
  id?: string;
  layerId: string;
  targetType?: FloatingZNoteTargetType;
  targetId?: string;
  parentId?: string;
  isFloatingNote?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  content?: string;
  text?: string;
  color?: string;
  isVisible?: boolean;
  visible?: boolean;
}

export interface FloatingZNoteUpdateRequest {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  bringToFront?: boolean;
  sendToBack?: boolean;
  content?: string;
  text?: string;
  color?: string;
  isVisible?: boolean;
  visible?: boolean;
}

export interface MindspaceVaultNoteCreateRequest {
  path: string;
  title?: string;
  content: string;
  layerId?: string;
  displayMode?: ObjectDisplayMode;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface MindspaceLayerBundle {
  layer: MindspaceLayer;
  breadcrumbs: MindspaceLayer[];
  nodes: MindspaceNode[];
  edges: MindspaceEdge[];
  links: MindspaceCrossLayerLink[];
  ghostPreviews: MindspaceGhostPreview[];
  drawings: VectorStroke[];
  notes: FloatingZNote[];
  calendarLinks?: MindspaceCalendarLinkDto[];
}

export interface MindspaceCalendarRef {
  sourceKind: CalendarMindspaceSourceKind;
  sourceId: string;
  homeId?: string | null;
}

export interface HydratedCalendarEventCard {
  sourceKind: CalendarMindspaceSourceKind;
  sourceId: string;
  homeId: string | null;
  title: string;
  startDateIso: string;
  endDateIso: string | null;
  startTimeText: string | null;
  endTimeText: string | null;
  isAllDay: boolean;
  location: string | null;
  notes: string | null;
  status: 'active' | 'completed' | 'archived';
  isArchived: boolean;
  canComplete: boolean;
  completed: boolean;
  syncState: string | null;
  badgeLabel: string;
  colorHex: string | null;
  amountClp: number | null;
  currency: string | null;
  accountId: string | null;
  priority: string | null;
  scheduleMode: string | null;
}

export interface MindspaceCalendarLinkDto {
  id: string;
  sourceKind: CalendarMindspaceSourceKind;
  sourceId: string;
  homeId: string | null;
  layerId: string;
  nodeId: string | null;
  noteRelPath: string | null;
  linkRole: MindspaceCalendarLinkRole;
  label: string | null;
  calendarEvent?: HydratedCalendarEventCard | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MindspaceCalendarEventCreateInput {
  sourceKind: CalendarMindspaceSourceKind;
  title: string;
  homeId?: string;
  startDateIso?: string;
  endDateIso?: string;
  dueDateIso?: string;
  nextDueDateIso?: string;
  startTimeText?: string;
  endTimeText?: string;
  dueTimeText?: string;
  scheduledTimeText?: string;
  isAllDay?: boolean;
  isFullDay?: boolean;
  activityType?: 'CLASS' | 'WORK' | 'EVENT' | string;
  priority?: 'LOW' | 'NORMAL' | 'HIGH' | string;
  scheduleMode?: 'EVERY_N_DAYS' | 'WEEKLY_DAYS' | 'ONCE' | string;
  repeatEveryDays?: number;
  daysOfWeekCsv?: string;
  location?: string;
  notes?: string;
  amount?: number;
  amountClp?: number;
  currency?: string;
  accountId?: string;
}

export interface MindspacePlaceCalendarNodeRequest {
  sourceKind?: CalendarMindspaceSourceKind;
  sourceId?: string | number;
  homeId?: string | null;
  createEvent?: MindspaceCalendarEventCreateInput;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string | null;
  displayMode?: ObjectDisplayMode;
  linkedNodeIds?: string[];
}

export interface MindspacePlaceCalendarNodeResponse {
  id: string;
  node: MindspaceNode;
  calendarEvent: HydratedCalendarEventCard;
  link: MindspaceCalendarLinkDto;
  edges?: MindspaceEdge[];
}

export interface MindspaceCalendarLinkCreateRequest {
  sourceKind: CalendarMindspaceSourceKind;
  sourceId: string | number;
  homeId?: string | null;
  layerId?: string;
  nodeId?: string | null;
  noteRelPath?: string | null;
  linkRole?: MindspaceCalendarLinkRole;
  label?: string | null;
}

export interface MindspaceCalendarNodeUpdateRequest {
  title?: string;
  startDateIso?: string;
  endDateIso?: string;
  dueDateIso?: string;
  nextDueDateIso?: string;
  startTimeText?: string;
  endTimeText?: string;
  isAllDay?: boolean;
  location?: string;
  notes?: string;
  completed?: boolean;
  completedDateIso?: string;
  accountId?: string;
}

export interface LatexCompileRequest {
  source?: string;
  body?: string;
  preamble?: string;
  engine?: 'pdflatex' | 'xelatex' | 'lualatex';
  outputFormat?: 'svg' | 'pdf' | 'png';
}

export interface LatexCompileResponse {
  ok: boolean;
  svg?: string | null;
  dataBase64?: string | null;
  pdfBase64?: string | null;
  pngBase64?: string | null;
  outputBase64: string | null;
  mimeType: string;
  log: string;
  cached?: boolean;
  error?: string;
  code?: string;
}

export interface CodeExecRequest {
  language: string;
  code: string;
  stdin?: string;
  approved: boolean;
  blockId?: string;
  codeHash: string;
  timeoutMs?: number;
}

export interface CodeExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated?: boolean;
  durationMs: number;
}

export interface PdfExportRequest {
  scope?: 'selection' | 'layer' | 'multi_layer' | 'multi-layer';
  mode?: 'selection' | 'layer' | 'multi-layer' | 'multi_layer';
  layerId?: string;
  layerIds?: string[];
  nodeIds?: string[];
  objectIds?: string[];
  includeLinkedFullFiles?: boolean;
  includeLinkedExpansions?: boolean;
  includeFloatingNotes?: boolean;
  showNotes?: boolean;
  globalNotesVisible?: boolean;
  title?: string;
}

export interface MindspaceCreateDiagramNodeRequest {
  title?: string;
  path?: string;
  doc?: AdstraticaDiagramDoc;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string | null;
  displayMode?: ObjectDisplayMode;
}

export interface MindspaceUpdateDiagramNodeRequest {
  doc: AdstraticaDiagramDoc;
  title?: string;
  displayMode?: ObjectDisplayMode;
}

export interface MindspaceDiagramNodeResponse {
  id: string;
  node: MindspaceNode;
  diagram: AdstraticaDiagramDoc;
  relPath: string;
}

// ============================================================================
// Sandboxed Manim Community Edition Rendering (Phase 5)
// ============================================================================

export type ManimQuality = 'ql' | 'qm' | 'qh';
export type ManimOutputFormat = 'mp4' | 'gif';
export type ManimJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ManimDependencyStatus {
  bwrap: boolean;
  ffmpeg: boolean;
  pdflatex: boolean;
  dvisvgm: boolean;
  cairo: boolean;
  pango: boolean;
  manim: boolean;
}

export interface ManimStatusResponse {
  available: boolean;
  manimVersion: string | null;
  venvPath: string;
  missingDeps: string[];
  deps: ManimDependencyStatus;
  maxConcurrentRenders: number;
  activeRenders: number;
  queuedRenders: number;
  defaultTimeoutMs: number;
}

export interface ManimRenderRequest {
  code: string;
  sceneName?: string;
  quality?: ManimQuality;
  format?: ManimOutputFormat;
  approved: boolean;
  codeHash: string;
  blockId?: string;
  timeoutMs?: number;
}

export interface ManimArtifact {
  cacheKey: string;
  codeHash: string;
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  mimeType: string;
  sizeBytes: number;
  posterSizeBytes: number;
  mediaUrl: string;
  posterUrl: string;
  createdAtMs: number;
}

export interface ManimJob {
  jobId: string;
  status: ManimJobStatus;
  cacheKey: string;
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  progress: number;
  stage: string;
  logs: string[];
  stderr: string;
  artifact: ManimArtifact | null;
  error: string | null;
  errorCode: string | null;
  createdAtMs: number;
  startedAtMs: number | null;
  completedAtMs: number | null;
  durationMs: number | null;
}

export interface ManimRenderResponse {
  cached: boolean;
  jobId: string | null;
  status: ManimJobStatus;
  artifact?: ManimArtifact | null;
  job?: ManimJob | null;
}
