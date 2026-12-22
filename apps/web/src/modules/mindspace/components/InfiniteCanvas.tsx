import { useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import type {
  CalendarMindspaceSourceKind,
  CodeExecResult,
  FloatingZNote,
  HydratedCalendarEventCard,
  MindspaceCalendarNodeUpdateRequest,
  MindspaceCrossLayerLink,
  MindspaceEdge,
  MindspaceGhostPreview,
  MindspaceNode,
  ObjectDisplayMode,
  VectorPointObj,
  VectorStroke,
} from '@adstratica/shared';
import { CanvasNodeCard } from './CanvasNodeCard';
import { DrawingLayer } from './DrawingLayer';
import { FloatingZNoteCard } from './FloatingZNoteCard';
import { GhostPreviewLayer } from './GhostPreviewLayer';

export type MindspaceToolMode = 'select' | 'pan' | 'draw';

export interface InfiniteCanvasProps {
  activeLayerId: string;
  nodes: MindspaceNode[];
  edges: MindspaceEdge[];
  links: MindspaceCrossLayerLink[];
  ghosts: MindspaceGhostPreview[];
  drawings: VectorStroke[];
  zNotes: FloatingZNote[];
  viewport: { x: number; y: number; zoom: number };
  toolMode: MindspaceToolMode;
  strokeColor: string;
  strokeWidth: number;
  selectedNodeIds: string[];
  globalNotesVisible: boolean;
  codeResults: Record<string, CodeExecResult>;
  codeErrors: Record<string, string>;
  runningBlockId: string | null;
  onViewportChange: (next: { x: number; y: number; zoom: number }) => void;
  onSelectNode: (nodeId: string, multi: boolean) => void;
  onClearSelection: () => void;
  onChangeDisplayMode: (nodeId: string, mode: ObjectDisplayMode) => void;
  onUpdateNodePosition: (nodeId: string, x: number, y: number) => void;
  onUpdateNodeText: (nodeId: string, text: string) => void;
  onEnterLayer: (layerId: string) => void;
  onAddNodeZNote: (node: MindspaceNode) => void;
  onOpenLinkModal: (node: MindspaceNode) => void;
  onDeleteNode: (nodeId: string) => void;
  onStrokeComplete: (points: VectorPointObj[]) => void;
  onDeleteStroke: (strokeId: string) => void;
  onBringZNoteToFront: (noteId: string) => void;
  onSendZNoteToBack: (noteId: string) => void;
  onToggleZNoteVisible: (noteId: string, nextVisible: boolean) => void;
  onUpdateZNotePosition: (noteId: string, x: number, y: number) => void;
  onUpdateZNoteContent: (noteId: string, content: string) => void;
  onAddNestedZNote: (parent: FloatingZNote) => void;
  onDeleteZNote: (noteId: string) => void;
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

export function InfiniteCanvas({
  activeLayerId,
  nodes,
  edges,
  links,
  ghosts,
  drawings,
  zNotes,
  viewport,
  toolMode,
  strokeColor,
  strokeWidth,
  selectedNodeIds,
  globalNotesVisible,
  codeResults,
  codeErrors,
  runningBlockId,
  onViewportChange,
  onSelectNode,
  onClearSelection,
  onChangeDisplayMode,
  onUpdateNodePosition,
  onUpdateNodeText,
  onEnterLayer,
  onAddNodeZNote,
  onOpenLinkModal,
  onDeleteNode,
  onStrokeComplete,
  onDeleteStroke,
  onBringZNoteToFront,
  onSendZNoteToBack,
  onToggleZNoteVisible,
  onUpdateZNotePosition,
  onUpdateZNoteContent,
  onAddNestedZNote,
  onDeleteZNote,
  onRequestRunCode,
  onOpenWikilink,
  onUpdateCalendarNode,
  onOpenCalendarLinkModal,
  onUnlinkCalendarEvent,
  onJumpToCalendar,
  onOpenDiagramEditor,
  onUpdateNodeExtra,
}: InfiniteCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(null);

  const selectedSet = new Set(selectedNodeIds);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const fullFileRootIds = new Set(
    zNotes
      .filter((zn) => zn.targetType === 'full-file' || zn.targetType === 'full_file')
      .map((zn) => zn.id),
  );
  let grewFullFileRoots = true;
  while (grewFullFileRoots) {
    grewFullFileRoots = false;
    for (const zn of zNotes) {
      if (!fullFileRootIds.has(zn.id) && fullFileRootIds.has(zn.targetId)) {
        fullFileRootIds.add(zn.id);
        grewFullFileRoots = true;
      }
    }
  }
  const canvasZNotes = zNotes.filter((zn) => !fullFileRootIds.has(zn.id));

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (toolMode === 'draw') return;
    const isMiddle = e.button === 1;
    const isBackground = e.target === e.currentTarget || (e.target as HTMLElement).dataset.worldStage === '1';
    if (toolMode === 'pan' || isMiddle || isBackground) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setIsPanning(true);
      panRef.current = {
        ptrX: e.clientX,
        ptrY: e.clientY,
        origX: viewport.x,
        origY: viewport.y,
      };
      if (isBackground && e.button === 0 && toolMode === 'select') {
        onClearSelection();
      }
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;
    const dx = e.clientX - panRef.current.ptrX;
    const dy = e.clientY - panRef.current.ptrY;
    onViewportChange({
      ...viewport,
      x: Math.round(panRef.current.origX + dx),
      y: Math.round(panRef.current.origY + dy),
    });
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    panRef.current = null;
    setIsPanning(false);
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 4) return;
    const rect = containerRef.current?.getBoundingClientRect();
    const cursorX = e.clientX - (rect?.left ?? 0);
    const cursorY = e.clientY - (rect?.top ?? 0);
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    const nextZoom = Math.max(0.1, Math.min(4.0, Math.round(viewport.zoom * factor * 100) / 100));
    const worldX = (cursorX - viewport.x) / viewport.zoom;
    const worldY = (cursorY - viewport.y) / viewport.zoom;
    onViewportChange({
      x: Math.round(cursorX - worldX * nextZoom),
      y: Math.round(cursorY - worldY * nextZoom),
      zoom: nextZoom,
    });
  };

  return (
    <div
      ref={containerRef}
      data-testid="mindspace-canvas"
      data-layer-id={activeLayerId}
      data-zoom={String(viewport.zoom)}
      data-notes-visible={String(globalNotesVisible)}
      role="region"
      aria-label="Mind Space Canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      style={{
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage:
          'radial-gradient(circle, rgba(148,163,184,0.18) 1px, transparent 1px)',
        backgroundSize: `${Math.max(12, 24 * viewport.zoom)}px ${Math.max(12, 24 * viewport.zoom)}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
        cursor: isPanning ? 'grabbing' : toolMode === 'pan' ? 'grab' : 'default',
      }}
      className="relative flex-1 overflow-hidden select-none"
    >
      {/* Hidden placeholders for invisible cross-layer wires */}
      {links
        .filter((l) => l.isInvisible)
        .map((l) => (
          <div
            key={`inv_${l.id}`}
            data-testid={`mindspace-crosslink-${l.id}`}
            className="hidden"
          />
        ))}

      {/* Transformed infinite world */}
      <div
        data-world-stage="1"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
          transformOrigin: '0 0',
        }}
      >
        {/* SVG Edges Layer */}
        <svg
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: 1,
            height: 1,
            overflow: 'visible',
            pointerEvents: 'none',
            zIndex: 0,
          }}
        >
          <defs>
            <marker
              id="mindspace-edge-arrow"
              markerWidth="10"
              markerHeight="10"
              refX="9"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L9,3 z" fill="#64748b" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const from = nodeById.get(edge.fromNode);
            const to = nodeById.get(edge.toNode);
            if (!from || !to) return null;
            const x1 = from.x + from.width / 2;
            const y1 = from.y + from.height / 2;
            const x2 = to.x + to.width / 2;
            const y2 = to.y + to.height / 2;
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2;
            return (
              <g key={edge.id}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={edge.color ?? '#64748b'}
                  strokeWidth={2}
                  markerEnd={edge.toEnd !== 'none' ? 'url(#mindspace-edge-arrow)' : undefined}
                />
                {edge.label && (
                  <text
                    x={mx}
                    y={my - 6}
                    fontSize={11}
                    fill="currentColor"
                    textAnchor="middle"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {/* Translucent Ghost / Shadow Previews behind nodes */}
        <GhostPreviewLayer
          ghosts={ghosts}
          nodes={nodes}
          onNavigateLayer={onEnterLayer}
        />

        {/* Canvas Nodes */}
        {nodes.map((node) => (
          <CanvasNodeCard
            key={node.id}
            node={node}
            isSelected={selectedSet.has(node.id)}
            zoom={viewport.zoom}
            links={links}
            codeResults={codeResults}
            codeErrors={codeErrors}
            runningBlockId={runningBlockId}
            onSelect={onSelectNode}
            onChangeDisplayMode={onChangeDisplayMode}
            onUpdatePosition={onUpdateNodePosition}
            onUpdateText={onUpdateNodeText}
            onEnterLayer={onEnterLayer}
            onAddZNote={onAddNodeZNote}
            onOpenLinkModal={onOpenLinkModal}
            onDelete={onDeleteNode}
            onRequestRunCode={onRequestRunCode}
            onOpenWikilink={onOpenWikilink}
            onUpdateCalendarNode={onUpdateCalendarNode}
            onOpenCalendarLinkModal={onOpenCalendarLinkModal}
            onUnlinkCalendarEvent={onUnlinkCalendarEvent}
            onJumpToCalendar={onJumpToCalendar}
            onOpenDiagramEditor={onOpenDiagramEditor}
            onUpdateNodeExtra={onUpdateNodeExtra}
          />
        ))}

        {/* Floating Z-Layered Notes on Canvas */}
        {canvasZNotes.map((note) => (
          <FloatingZNoteCard
            key={note.id}
            note={note}
            globalNotesVisible={globalNotesVisible}
            zoom={viewport.zoom}
            onBringToFront={onBringZNoteToFront}
            onSendToBack={onSendZNoteToBack}
            onToggleVisible={onToggleZNoteVisible}
            onUpdatePosition={onUpdateZNotePosition}
            onUpdateContent={onUpdateZNoteContent}
            onAddNestedNote={onAddNestedZNote}
            onDelete={onDeleteZNote}
          />
        ))}
      </div>

      {/* Freehand Vector Drawing Layer spanning entire viewport */}
      <DrawingLayer
        layerId={activeLayerId}
        strokes={drawings}
        viewport={viewport}
        isDrawingMode={toolMode === 'draw'}
        strokeColor={strokeColor}
        strokeWidth={strokeWidth}
        onStrokeComplete={onStrokeComplete}
        onDeleteStroke={onDeleteStroke}
      />
    </div>
  );
}
