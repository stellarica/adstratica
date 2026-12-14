import { useRef, useState, type PointerEvent } from 'react';
import {
  CheckSquare,
  Edit3,
  ExternalLink,
  FolderOpen,
  Link2,
  Square,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type {
  CodeExecResult,
  MindspaceCrossLayerLink,
  MindspaceNode,
  ObjectDisplayMode,
} from '@adstratica/shared';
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
}: CanvasNodeCardProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(node.text);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );

  const posX = dragPos?.x ?? node.x;
  const posY = dragPos?.y ?? node.y;
  const accentColor = node.color ? (PRESET_COLOR_MAP[node.color] ?? node.color) : undefined;
  const title =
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
        {editing ? (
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
          <button
            type="button"
            title="Edit content"
            aria-label="Edit content"
            onClick={(e) => {
              e.stopPropagation();
              setDraftText(node.text);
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
