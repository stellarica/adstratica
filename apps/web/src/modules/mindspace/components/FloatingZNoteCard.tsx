import { useRef, useState, type PointerEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import type { FloatingZNote } from '@adstratica/shared';

export interface FloatingZNoteCardProps {
  note: FloatingZNote;
  globalNotesVisible: boolean;
  zoom?: number;
  embedded?: boolean;
  onBringToFront: (noteId: string) => void;
  onSendToBack: (noteId: string) => void;
  onToggleVisible: (noteId: string, nextVisible: boolean) => void;
  onUpdatePosition: (noteId: string, x: number, y: number) => void;
  onUpdateContent: (noteId: string, content: string) => void;
  onAddNestedNote: (parentNote: FloatingZNote) => void;
  onDelete: (noteId: string) => void;
}

export function FloatingZNoteCard({
  note,
  globalNotesVisible,
  zoom = 1,
  embedded = false,
  onBringToFront,
  onSendToBack,
  onToggleVisible,
  onUpdatePosition,
  onUpdateContent,
  onAddNestedNote,
  onDelete,
}: FloatingZNoteCardProps) {
  const effectiveVisible = globalNotesVisible && note.isVisible;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.content);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );

  const posX = dragPos?.x ?? note.x;
  const posY = dragPos?.y ?? note.y;

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, textarea, input')) return;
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
    const finalX = dragPos?.x ?? note.x;
    const finalY = dragPos?.y ?? note.y;
    dragStartRef.current = null;
    setDragPos(null);
    if (finalX !== note.x || finalY !== note.y) {
      onUpdatePosition(note.id, finalX, finalY);
    }
  };

  return (
    <div
      data-testid={`mindspace-znote-${note.id}`}
      data-z-index={String(note.zIndex)}
      data-notes-visible={String(effectiveVisible)}
      data-target-type={note.targetType}
      role="note"
      aria-label="Floating addendum note"
      style={{
        zIndex: note.zIndex,
        backgroundColor: note.color || '#FEF08A',
        color: '#1E293B',
        borderColor: '#CA8A04',
        ...(embedded
          ? { position: 'relative' as const }
          : {
              position: 'absolute' as const,
              left: posX,
              top: posY,
              width: note.width || 220,
              minHeight: note.height || 120,
            }),
      }}
      className={`${effectiveVisible ? 'flex' : 'hidden'} flex-col rounded-lg border shadow-lg`}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className="mindspace-no-print flex cursor-grab items-center justify-between gap-1 border-b border-amber-500/40 bg-amber-300/60 px-2 py-1 text-[10px] font-semibold"
      >
        <span>z={note.zIndex}</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="Bring to Front"
            aria-label="Bring to Front"
            onClick={() => onBringToFront(note.id)}
            className="rounded p-0.5 hover:bg-amber-400/50"
          >
            <ArrowUpToLine className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Send to Back"
            aria-label="Send to Back"
            onClick={() => onSendToBack(note.id)}
            className="rounded p-0.5 hover:bg-amber-400/50"
          >
            <ArrowDownToLine className="h-3 w-3" />
          </button>
          <button
            type="button"
            title={note.isVisible ? 'Hide' : 'Show'}
            aria-label={note.isVisible ? 'Hide' : 'Show'}
            onClick={() => onToggleVisible(note.id, !note.isVisible)}
            className="rounded p-0.5 hover:bg-amber-400/50"
          >
            {note.isVisible ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          </button>
          <button
            type="button"
            title="Add note on note"
            aria-label="Add note on note"
            onClick={() => onAddNestedNote(note)}
            className="rounded p-0.5 hover:bg-amber-400/50"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Delete note"
            aria-label="Delete note"
            onClick={() => onDelete(note.id)}
            className="rounded p-0.5 text-red-700 hover:bg-red-200/60"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="flex-1 p-2 text-xs leading-snug">
        {editing ? (
          <div className="space-y-1">
            <textarea
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="w-full rounded border border-amber-600/40 bg-white/80 p-1 text-xs text-slate-900"
            />
            <div className="flex justify-end gap-1">
              <button
                type="button"
                onClick={() => {
                  setDraft(note.content);
                  setEditing(false);
                }}
                className="rounded px-1.5 py-0.5 text-[10px] hover:bg-amber-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateContent(note.id, draft);
                  setEditing(false);
                }}
                className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-medium text-white"
              >
                Save
              </button>
            </div>
          </div>
        ) : (
          <div
            onDoubleClick={() => {
              setDraft(note.content);
              setEditing(true);
            }}
            className="whitespace-pre-wrap break-words"
          >
            {note.content || 'Empty note (double-click to edit)'}
          </div>
        )}
      </div>
    </div>
  );
}
