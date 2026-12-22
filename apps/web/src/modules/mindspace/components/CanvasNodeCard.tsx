import { useRef, useState, type PointerEvent } from 'react';
import {
  Calendar,
  CheckCircle2,
  CheckSquare,
  Circle,
  Edit3,
  ExternalLink,
  Film,
  FolderOpen,
  Link2,
  MapPin,
  Network,
  Square,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import {
  createEmptyDiagramDoc,
  type CalendarMindspaceSourceKind,
  type CodeExecResult,
  type HydratedCalendarEventCard,
  type ManimOutputFormat,
  type ManimQuality,
  type MindspaceCalendarNodeUpdateRequest,
  type MindspaceCrossLayerLink,
  type MindspaceNode,
  type ObjectDisplayMode,
} from '@adstratica/shared';
import { DiagramRenderer } from '../../diagrams/DiagramRenderer';
import { ManimBlockPlayer } from './ManimBlockPlayer';
import { MarkdownLatexRenderer } from './MarkdownLatexRenderer';

export interface CanvasNodeCardProps {
  node: MindspaceNode;
  isSelected: boolean;
  zoom: number;
  links: MindspaceCrossLayerLink[];
  codeResults: Record<string, CodeExecResult>;
  codeErrors: Record<string, string>;
  runningBlockId: string | null;
  onSelect: (nodeId: string, multi: boolean) => void;
  onChangeDisplayMode: (nodeId: string, mode: ObjectDisplayMode) => void;
  onUpdatePosition: (nodeId: string, x: number, y: number) => void;
  onUpdateText: (nodeId: string, text: string) => void;
  onEnterLayer: (layerId: string) => void;
  onAddZNote: (node: MindspaceNode) => void;
  onOpenLinkModal: (node: MindspaceNode) => void;
  onDelete: (nodeId: string) => void;
  onRequestRunCode: (blockId: string, language: string, code: string) => void;
  onOpenWikilink: (target: string) => void;
  onUpdateCalendarNode?: (
    nodeId: string,
    patch: MindspaceCalendarNodeUpdateRequest,
  ) => Promise<void> | void;
  onOpenCalendarLinkModal?: (node: MindspaceNode) => void;
  onUnlinkCalendarEvent?: (
    nodeId: string,
    sourceKind: CalendarMindspaceSourceKind,
    sourceId: string,
  ) => Promise<void> | void;
  onJumpToCalendar?: (ev: HydratedCalendarEventCard) => void;
  onOpenDiagramEditor?: (node: MindspaceNode) => void;
  onUpdateNodeExtra?: (nodeId: string, extraPatch: Record<string, unknown>) => Promise<void> | void;
}

const PRESET_COLOR_MAP: Record<string, string> = {
  '1': '#ef4444',
  '2': '#f97316',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#06b6d4',
  '6': '#a855f7',
};

export function CanvasNodeCard({
  node,
  isSelected,
  zoom,
  links,
  codeResults,
  codeErrors,
  runningBlockId,
  onSelect,
  onChangeDisplayMode,
  onUpdatePosition,
  onUpdateText,
  onEnterLayer,
  onAddZNote,
  onOpenLinkModal,
  onDelete,
  onRequestRunCode,
  onOpenWikilink,
  onUpdateCalendarNode,
  onOpenCalendarLinkModal,
  onUnlinkCalendarEvent,
  onJumpToCalendar,
  onOpenDiagramEditor,
  onUpdateNodeExtra,
}: CanvasNodeCardProps) {
  const calendarEvent = node.calendarEvent ?? null;
  const isCalendarCard =
    Boolean(calendarEvent) || node.extra?.adstraticaKind === 'calendar-event';
  const isDiagramCard =
    !isCalendarCard &&
    (node.extra?.adstraticaKind === 'diagram' ||
      Boolean(node.diagramDoc) ||
      Boolean(node.file && node.file.toLowerCase().endsWith('.diagram.json')));
  const isManimCard =
    !isCalendarCard && !isDiagramCard && node.extra?.adstraticaKind === 'manim';
  const effectiveDiagramDoc = isDiagramCard
    ? (node.diagramDoc ??
      createEmptyDiagramDoc({
        title: node.label || node.file || 'Architecture Diagram',
      }))
    : null;
  const linkedCalendarEvents = node.linkedCalendarEvents ?? [];

  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(node.text);
  const [calDraftTitle, setCalDraftTitle] = useState(calendarEvent?.title ?? '');
  const [calDraftDate, setCalDraftDate] = useState(calendarEvent?.startDateIso ?? '');
  const [calDraftStartTime, setCalDraftStartTime] = useState(
    calendarEvent?.startTimeText ?? '',
  );
  const [calDraftEndTime, setCalDraftEndTime] = useState(calendarEvent?.endTimeText ?? '');
  const [calDraftAllDay, setCalDraftAllDay] = useState(calendarEvent?.isAllDay ?? false);
  const [calDraftNotes, setCalDraftNotes] = useState(calendarEvent?.notes ?? '');
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );

  const posX = dragPos?.x ?? node.x;
  const posY = dragPos?.y ?? node.y;
  const accentColor = node.color ? (PRESET_COLOR_MAP[node.color] ?? node.color) : undefined;
  const title =
    calendarEvent?.title ||
    effectiveDiagramDoc?.title ||
    node.label ||
    node.file ||
    node.text.split('\n')[0]?.replace(/^#+\s*/, '').trim() ||
    node.id;

  const attachedLinks = links.filter(
    (l) => l.sourceNodeId === node.id || l.targetNodeId === node.id,
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, textarea, input, a')) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStartRef.current = {
      ptrX: e.clientX,
      ptrY: e.clientY,
      origX: posX,
      origY: posY,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = (e.clientX - dragStartRef.current.ptrX) / zoom;
    const dy = (e.clientY - dragStartRef.current.ptrY) / zoom;
    setDragPos({
      x: Math.round(dragStartRef.current.origX + dx),
      y: Math.round(dragStartRef.current.origY + dy),
    });
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const finalX = dragPos?.x ?? node.x;
    const finalY = dragPos?.y ?? node.y;
    dragStartRef.current = null;
    setDragPos(null);
    if (finalX !== node.x || finalY !== node.y) {
      onUpdatePosition(node.id, finalX, finalY);
    }
  };

  return (
    <article
      data-testid={`mindspace-node-${node.id}`}
      data-display-mode={node.displayMode}
      data-layer-id={node.layerId}
      data-z-index={String(node.zIndex)}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(node.id, e.shiftKey || e.ctrlKey || e.metaKey);
      }}
      onDoubleClick={(e) => {
        if (isDiagramCard && onOpenDiagramEditor) {
          e.stopPropagation();
          onOpenDiagramEditor(node);
        }
      }}
      style={{
        position: 'absolute',
        left: posX,
        top: posY,
        width: node.width,
        minHeight: node.height,
        zIndex: node.zIndex,
        backgroundColor: 'var(--bg-surface)',
        borderColor: isSelected ? 'var(--accent)' : accentColor ?? 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
      className={`flex flex-col rounded-xl border shadow-lg transition-shadow ${
        isSelected ? 'ring-2 ring-indigo-500/40' : ''
      }`}
    >
      {/* Header / Drag bar */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="flex cursor-grab items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-elevated)',
          borderTopLeftRadius: '0.75rem',
          borderTopRightRadius: '0.75rem',
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-label={isSelected ? 'Deselect object' : 'Select object'}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(node.id, true);
            }}
            className="mindspace-no-print shrink-0 opacity-75 hover:opacity-100"
          >
            {isSelected ? (
              <CheckSquare className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
            ) : (
              <Square className="h-3.5 w-3.5" />
            )}
          </button>
          <span className="truncate font-semibold">{title}</span>
        </div>

        <div className="mindspace-no-print flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeDisplayMode(node.id, 'sticky');
            }}
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
              node.displayMode === 'sticky' ? 'text-white' : 'opacity-70 hover:opacity-100'
            }`}
            style={node.displayMode === 'sticky' ? { backgroundColor: 'var(--accent)' } : undefined}
          >
            Sticky
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeDisplayMode(node.id, 'inline');
            }}
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
              node.displayMode === 'inline' ? 'text-white' : 'opacity-70 hover:opacity-100'
            }`}
            style={node.displayMode === 'inline' ? { backgroundColor: 'var(--accent)' } : undefined}
          >
            Inline
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeDisplayMode(node.id, 'full-file');
            }}
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
              node.displayMode === 'full-file' ? 'text-white' : 'opacity-70 hover:opacity-100'
            }`}
            style={
              node.displayMode === 'full-file' ? { backgroundColor: 'var(--accent)' } : undefined
            }
          >
            Full File
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 p-3 text-xs">
        {editing && calendarEvent && !calendarEvent.isArchived ? (
          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
            <input
              type="text"
              aria-label="Edit Calendar Title"
              value={calDraftTitle}
              onChange={(e) => setCalDraftTitle(e.target.value)}
              placeholder="Event title"
              className="w-full rounded-lg border px-2 py-1 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="date"
                aria-label="Edit Calendar Date"
                value={calDraftDate}
                onChange={(e) => setCalDraftDate(e.target.value)}
                className="rounded-lg border px-2 py-1 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <label className="inline-flex items-center gap-1.5 px-1">
                <input
                  type="checkbox"
                  checked={calDraftAllDay}
                  onChange={(e) => setCalDraftAllDay(e.target.checked)}
                />
                <span>All day</span>
              </label>
            </div>
            {!calDraftAllDay && calendarEvent.sourceKind !== 'finance_deadline' && (
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="time"
                  aria-label="Edit Calendar Start Time"
                  value={calDraftStartTime}
                  onChange={(e) => setCalDraftStartTime(e.target.value)}
                  className="rounded-lg border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                {(calendarEvent.sourceKind === 'mihogar_activity' ||
                  calendarEvent.sourceKind === 'mihogar_day_off') && (
                  <input
                    type="time"
                    aria-label="Edit Calendar End Time"
                    value={calDraftEndTime}
                    onChange={(e) => setCalDraftEndTime(e.target.value)}
                    className="rounded-lg border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}
              </div>
            )}
            <textarea
              rows={2}
              aria-label="Edit Calendar Notes"
              value={calDraftNotes}
              onChange={(e) => setCalDraftNotes(e.target.value)}
              placeholder="Notes..."
              className="w-full rounded-lg border p-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded border px-2 py-1 text-[11px]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid={`calendar-card-save-${node.id}`}
                onClick={() => {
                  if (onUpdateCalendarNode) {
                    void onUpdateCalendarNode(node.id, {
                      title: calDraftTitle.trim() || calendarEvent.title,
                      startDateIso: calDraftDate || calendarEvent.startDateIso,
                      isAllDay: calDraftAllDay,
                      startTimeText: calDraftAllDay ? '' : calDraftStartTime,
                      endTimeText: calDraftAllDay ? '' : calDraftEndTime,
                      notes: calDraftNotes,
                    });
                  }
                  setEditing(false);
                }}
                className="rounded px-2 py-1 text-[11px] font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save to Calendar
              </button>
            </div>
          </div>
        ) : editing ? (
          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
            <textarea
              rows={6}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              className="w-full rounded-lg border p-2 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDraftText(node.text);
                  setEditing(false);
                }}
                className="rounded border px-2 py-1 text-[11px]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateText(node.id, draftText);
                  setEditing(false);
                }}
                className="rounded px-2 py-1 text-[11px] font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save
              </button>
            </div>
          </div>
        ) : isCalendarCard && calendarEvent ? (
          <div data-testid={`calendar-event-card-${node.id}`} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: calendarEvent.isArchived
                    ? 'rgba(245, 158, 11, 0.16)'
                    : 'rgba(99, 102, 241, 0.16)',
                  color: calendarEvent.isArchived ? '#f59e0b' : 'var(--accent)',
                }}
              >
                <Calendar className="h-3 w-3" />
                {calendarEvent.isArchived ? 'Archived/Deleted Event' : calendarEvent.badgeLabel}
              </span>

              {calendarEvent.syncState === 'PENDING_UPLOAD' && !calendarEvent.isArchived && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px]"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  Pending Sync
                </span>
              )}
            </div>

            <div
              className="rounded-lg border px-2.5 py-1.5 space-y-1"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-elevated)',
              }}
            >
              <div className="font-medium">
                {calendarEvent.startDateIso || 'Date unavailable'}
                {calendarEvent.endDateIso &&
                calendarEvent.endDateIso !== calendarEvent.startDateIso
                  ? ` → ${calendarEvent.endDateIso}`
                  : ''}
                {calendarEvent.isAllDay
                  ? ' · All day'
                  : calendarEvent.startTimeText
                    ? ` · ${calendarEvent.startTimeText}${
                        calendarEvent.endTimeText ? `–${calendarEvent.endTimeText}` : ''
                      }`
                    : ''}
              </div>

              {calendarEvent.location && (
                <div className="flex items-center gap-1 text-[11px] opacity-80">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">{calendarEvent.location}</span>
                </div>
              )}

              {calendarEvent.amountClp !== null && calendarEvent.currency && (
                <div className="text-[11px] font-medium">
                  ${calendarEvent.amountClp.toLocaleString('es-CL')} {calendarEvent.currency}
                </div>
              )}

              {calendarEvent.notes && (
                <div className="line-clamp-3 whitespace-pre-wrap text-[11px] opacity-80">
                  {calendarEvent.notes}
                </div>
              )}
            </div>

            <div className="mindspace-no-print flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
              {!calendarEvent.isArchived &&
              (calendarEvent.canComplete || calendarEvent.completed) ? (
                <button
                  type="button"
                  data-testid={`calendar-card-complete-${node.id}`}
                  disabled={
                    calendarEvent.sourceKind === 'finance_deadline' && calendarEvent.completed
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onUpdateCalendarNode) {
                      void onUpdateCalendarNode(node.id, {
                        completed: !calendarEvent.completed,
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium disabled:opacity-70"
                  style={{
                    borderColor: calendarEvent.completed
                      ? 'var(--success)'
                      : 'var(--border-subtle)',
                    color: calendarEvent.completed ? 'var(--success)' : 'var(--text-primary)',
                  }}
                >
                  {calendarEvent.completed ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Circle className="h-3.5 w-3.5" />
                  )}
                  {calendarEvent.completed ? 'Completed' : 'Mark Done'}
                </button>
              ) : (
                <span />
              )}

              {onJumpToCalendar && (
                <button
                  type="button"
                  data-testid={`calendar-card-jump-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToCalendar(calendarEvent);
                  }}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium"
                  style={{ color: 'var(--accent)' }}
                >
                  <ExternalLink className="h-3 w-3" />
                  View in Calendar
                </button>
              )}
            </div>
          </div>
        ) : isDiagramCard && effectiveDiagramDoc ? (
          <div data-testid={`diagram-node-card-${node.id}`} className="space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: 'rgba(8, 145, 178, 0.14)',
                  color: '#0891b2',
                }}
              >
                <Network className="h-3 w-3" />
                IT Diagram · {effectiveDiagramDoc.nodes.length} shapes ·{' '}
                {effectiveDiagramDoc.connectors.length} connectors
              </span>
              {onOpenDiagramEditor && (
                <button
                  type="button"
                  data-testid={`diagram-card-edit-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenDiagramEditor(node);
                  }}
                  className="mindspace-no-print inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  <Edit3 className="h-2.5 w-2.5" />
                  Edit Diagram
                </button>
              )}
            </div>

            {node.displayMode === 'sticky' ? (
              <DiagramRenderer
                doc={effectiveDiagramDoc}
                maxHeight={110}
                minHeight={76}
                testId={`diagram-card-svg-${node.id}`}
                onDoubleClick={() => onOpenDiagramEditor?.(node)}
              />
            ) : node.displayMode === 'inline' ? (
              <DiagramRenderer
                doc={effectiveDiagramDoc}
                maxHeight={340}
                minHeight={160}
                testId={`diagram-card-svg-${node.id}`}
                onDoubleClick={() => onOpenDiagramEditor?.(node)}
              />
            ) : (
              <div className="space-y-1.5">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Full-file diagram active ({node.file ?? 'diagram.json'})
                </div>
                <DiagramRenderer
                  doc={effectiveDiagramDoc}
                  maxHeight={120}
                  minHeight={76}
                  testId={`diagram-card-svg-${node.id}`}
                  onDoubleClick={() => onOpenDiagramEditor?.(node)}
                />
              </div>
            )}
          </div>
        ) : isManimCard ? (
          <div data-testid={`manim-node-card-${node.id}`} className="space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: 'rgba(124, 58, 237, 0.14)',
                  color: '#8b5cf6',
                }}
              >
                <Film className="h-3 w-3" />
                Manim Scene
                {typeof node.extra?.manimSceneName === 'string' && node.extra.manimSceneName
                  ? ` · ${node.extra.manimSceneName}`
                  : ''}
              </span>
            </div>

            {node.displayMode === 'full-file' ? (
              <div className="space-y-1.5">
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Full-file Manim player active in side pane
                </div>
                <ManimBlockPlayer
                  blockId={`node_${node.id}`}
                  code={node.text || ''}
                  compact
                  initialQuality={
                    node.extra?.manimQuality === 'qm' || node.extra?.manimQuality === 'qh'
                      ? (node.extra.manimQuality as ManimQuality)
                      : 'ql'
                  }
                  initialFormat={
                    node.extra?.manimFormat === 'gif'
                      ? ('gif' as ManimOutputFormat)
                      : 'mp4'
                  }
                  initialSceneName={
                    typeof node.extra?.manimSceneName === 'string'
                      ? node.extra.manimSceneName
                      : undefined
                  }
                  initialCacheKey={
                    typeof node.extra?.manimCacheKey === 'string'
                      ? node.extra.manimCacheKey
                      : null
                  }
                  onSaveCode={(nextCode) => onUpdateText(node.id, nextCode)}
                  onArtifactRendered={(art) =>
                    onUpdateNodeExtra?.(node.id, {
                      manimCacheKey: art.cacheKey,
                      manimQuality: art.quality,
                      manimFormat: art.format,
                      manimSceneName: art.sceneName,
                    })
                  }
                />
              </div>
            ) : (
              <ManimBlockPlayer
                blockId={`node_${node.id}`}
                code={node.text || ''}
                compact={node.displayMode === 'sticky'}
                initialQuality={
                  node.extra?.manimQuality === 'qm' || node.extra?.manimQuality === 'qh'
                    ? (node.extra.manimQuality as ManimQuality)
                    : 'ql'
                }
                initialFormat={
                  node.extra?.manimFormat === 'gif'
                    ? ('gif' as ManimOutputFormat)
                    : 'mp4'
                }
                initialSceneName={
                  typeof node.extra?.manimSceneName === 'string'
                    ? node.extra.manimSceneName
                    : undefined
                }
                initialCacheKey={
                  typeof node.extra?.manimCacheKey === 'string'
                    ? node.extra.manimCacheKey
                    : null
                }
                onSaveCode={(nextCode) => onUpdateText(node.id, nextCode)}
                onArtifactRendered={(art) =>
                  onUpdateNodeExtra?.(node.id, {
                    manimCacheKey: art.cacheKey,
                    manimQuality: art.quality,
                    manimFormat: art.format,
                    manimSceneName: art.sceneName,
                  })
                }
              />
            )}
          </div>
        ) : node.displayMode === 'sticky' ? (
          <div className="space-y-1">
            <div className="line-clamp-5 whitespace-pre-wrap break-words text-xs">
              {node.text || node.url || node.file || 'Sticky note'}
            </div>
            {node.url && (
              <a
                href={node.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline"
                style={{ color: 'var(--accent)' }}
              >
                <ExternalLink className="h-3 w-3" />
                {node.url}
              </a>
            )}
          </div>
        ) : node.displayMode === 'inline' ? (
          <div className="max-h-[420px] overflow-y-auto pr-1">
            <MarkdownLatexRenderer
              markdown={node.text || ''}
              scopeId={node.id}
              codeResults={codeResults}
              codeErrors={codeErrors}
              runningBlockId={runningBlockId}
              onRequestRunCode={onRequestRunCode}
              onOpenWikilink={onOpenWikilink}
              onUpdateMarkdown={(nextMd) => onUpdateText(node.id, nextMd)}
            />
          </div>
        ) : (
          <div className="space-y-2">
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Full-file expansion active ({node.file ?? 'canvas object'})
            </div>
            <div className="line-clamp-3 whitespace-pre-wrap break-words opacity-85">
              {node.text}
            </div>
          </div>
        )}

        {/* Linked Calendar Events on regular Mind Space objects */}
        {linkedCalendarEvents.length > 0 && (
          <div
            className="mt-3 space-y-1 border-t pt-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div
              className="text-[10px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Linked Calendar Events
            </div>
            {linkedCalendarEvents.map((ev) => (
              <div
                key={`${ev.sourceKind}:${ev.sourceId}`}
                className="flex items-center justify-between gap-1.5 rounded border px-2 py-1 text-[11px]"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToCalendar?.(ev);
                  }}
                  className="flex min-w-0 items-center gap-1 text-left hover:underline"
                >
                  <Calendar className="h-3 w-3 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span className="truncate font-medium">{ev.title}</span>
                  <span className="shrink-0 text-[10px] opacity-75">
                    ({ev.isArchived ? 'Archived/Deleted Event' : ev.startDateIso})
                  </span>
                </button>
                {onUnlinkCalendarEvent && (
                  <button
                    type="button"
                    aria-label={`Unlink ${ev.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onUnlinkCalendarEvent(node.id, ev.sourceKind, ev.sourceId);
                    }}
                    className="mindspace-no-print shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Cross-layer links revealed when selected */}
        {isSelected && attachedLinks.length > 0 && (
          <div
            className="mt-3 space-y-1 border-t pt-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Cross-Layer Links
            </div>
            {attachedLinks.map((link) => {
              const isOutgoing = link.sourceNodeId === node.id;
              const destLayerId = isOutgoing ? link.targetLayerId : link.sourceLayerId;
              const destLabel = isOutgoing
                ? (link.targetNodeText || link.label || link.sharedEntity || link.targetNodeId)
                : (link.sourceNodeText || link.label || link.sharedEntity || link.sourceNodeId);
              return (
                <button
                  key={link.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEnterLayer(destLayerId);
                  }}
                  className="flex w-full items-center justify-between rounded border px-2 py-1 text-left text-[11px] transition hover:opacity-90"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  <span className="truncate">{destLabel}</span>
                  <span className="ml-2 shrink-0 text-[10px]" style={{ color: 'var(--accent)' }}>
                    {link.isInvisible ? 'invisible' : 'shared'} →
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div
        className="mindspace-no-print flex items-center justify-between border-t px-2.5 py-1 text-[11px]"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1">
          {node.childLayerId && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEnterLayer(node.childLayerId!);
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium"
              style={{ color: 'var(--accent)' }}
            >
              <FolderOpen className="h-3 w-3" />
              Enter Layer
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          {!isCalendarCard && onOpenCalendarLinkModal && (
            <button
              type="button"
              title="Link calendar event"
              aria-label="Link calendar event"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCalendarLinkModal(node);
              }}
              className="rounded p-1 hover:opacity-80"
            >
              <Calendar className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            title={isDiagramCard ? 'Edit Diagram' : 'Edit content'}
            aria-label={isDiagramCard ? 'Edit Diagram' : 'Edit content'}
            onClick={(e) => {
              e.stopPropagation();
              if (isDiagramCard && onOpenDiagramEditor) {
                onOpenDiagramEditor(node);
                return;
              }
              if (calendarEvent) {
                setCalDraftTitle(calendarEvent.title);
                setCalDraftDate(calendarEvent.startDateIso);
                setCalDraftStartTime(calendarEvent.startTimeText ?? '');
                setCalDraftEndTime(calendarEvent.endTimeText ?? '');
                setCalDraftAllDay(calendarEvent.isAllDay);
                setCalDraftNotes(calendarEvent.notes ?? '');
              } else {
                setDraftText(node.text);
              }
              setEditing((v) => !v);
            }}
            className="rounded p-1 hover:opacity-80"
          >
            <Edit3 className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Add Z-Note"
            aria-label="Add Z-Note"
            onClick={(e) => {
              e.stopPropagation();
              onAddZNote(node);
            }}
            className="rounded p-1 hover:opacity-80"
          >
            <StickyNote className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Cross-layer link"
            aria-label="Cross-layer link"
            onClick={(e) => {
              e.stopPropagation();
              onOpenLinkModal(node);
            }}
            className="rounded p-1 hover:opacity-80"
          >
            <Link2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Delete object"
            aria-label="Delete object"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(node.id);
            }}
            className="rounded p-1 hover:opacity-80"
            style={{ color: 'var(--danger)' }}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
    </article>
  );
}
