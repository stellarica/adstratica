import type {
  JsonCanvasNodeType,
  ManimOutputFormat,
  ManimQuality,
  ObjectDisplayMode,
  VectorPointObj,
} from './mindspace.js';

export interface PublishedShareRecord {
  id: string;
  slug: string;
  layerId: string;
  title: string;
  description: string;
  isPublished: boolean;
  requirePassphrase: boolean;
  allowFloatingNotes: boolean;
  includeCalendarCards: boolean;
  includeDiagrams: boolean;
  includeManimSnapshots: boolean;
  expiresAtMs: number | null;
  viewCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreatePublishedShareRequest {
  layerId: string;
  title?: string;
  description?: string;
  slug?: string;
  passphrase?: string;
  isPublished?: boolean;
  allowFloatingNotes?: boolean;
  includeCalendarCards?: boolean;
  includeDiagrams?: boolean;
  includeManimSnapshots?: boolean;
  expiresAtMs?: number | null;
}

export interface UpdatePublishedShareRequest {
  title?: string;
  description?: string;
  isPublished?: boolean;
  passphrase?: string | null;
  allowFloatingNotes?: boolean;
  includeCalendarCards?: boolean;
  includeDiagrams?: boolean;
  includeManimSnapshots?: boolean;
  expiresAtMs?: number | null;
}

export interface PublicShareCalendarCardDto {
  title: string;
  badgeLabel: string;
  startDateIso: string;
  endDateIso: string | null;
  startTimeText: string | null;
  endTimeText: string | null;
  isAllDay: boolean;
  location: string | null;
  notes?: string | null;
  status: 'active' | 'completed' | 'archived';
  completed: boolean;
  isArchived: boolean;
  colorHex: string | null;
}

export interface PublicShareManimSnapshotDto {
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  posterDataUrl: string | null;
}

export interface PublicShareNodeDto {
  id: string;
  type: JsonCanvasNodeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string | null;
  displayMode: ObjectDisplayMode;
  label: string | null;
  htmlContent: string;
  calendarCard?: PublicShareCalendarCardDto;
  linkedCalendarCards?: PublicShareCalendarCardDto[];
  diagramSvg?: string;
  manimSnapshot?: PublicShareManimSnapshotDto;
  zIndex: number;
}

export interface PublicShareEdgeDto {
  id: string;
  fromNode: string;
  fromSide: 'top' | 'right' | 'bottom' | 'left' | null;
  fromEnd: 'none' | 'arrow' | null;
  toNode: string;
  toSide: 'top' | 'right' | 'bottom' | 'left' | null;
  toEnd: 'none' | 'arrow' | null;
  color: string | null;
  label: string | null;
}

export interface PublicShareDrawingDto {
  id: string;
  color: string;
  width: number;
  opacity: number;
  points: VectorPointObj[];
  zIndex: number;
}

export interface PublicShareZNoteDto {
  id: string;
  targetType: string;
  targetId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  htmlContent: string;
  color: string;
}

export interface PublicShareCrossLayerLinkDto {
  id: string;
  sourceNodeId: string;
  targetShareSlug: string;
  targetNodeId: string;
  label: string | null;
}

export interface PublicSharePayloadDto {
  slug: string;
  title: string;
  description: string;
  publishedAtMs: number;
  updatedAtMs: number;
  layerName: string;
  nodes: PublicShareNodeDto[];
  edges: PublicShareEdgeDto[];
  drawings: PublicShareDrawingDto[];
  zNotes: PublicShareZNoteDto[];
  crossLayerLinks: PublicShareCrossLayerLinkDto[];
}
