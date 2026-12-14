import { useRef, useState, type PointerEvent } from 'react';
import type { VectorPointObj, VectorStroke } from '@adstratica/shared';

export interface DrawingLayerProps {
  layerId: string;
  strokes: VectorStroke[];
  viewport: { x: number; y: number; zoom: number };
  isDrawingMode: boolean;
  strokeColor: string;
  strokeWidth: number;
  onStrokeComplete: (points: VectorPointObj[]) => void;
  onDeleteStroke?: (strokeId: string) => void;
}

function buildSmoothPath(points: VectorPointObj[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0]!;
    return `M ${p.x} ${p.y} L ${p.x + 0.1} ${p.y + 0.1}`;
  }
  const first = points[0]!;
  let d = `M ${first.x} ${first.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const curr = points[i]!;
    const next = points[i + 1]!;
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x} ${curr.y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

export function DrawingLayer({
  layerId,
  strokes,
  viewport,
  isDrawingMode,
  strokeColor,
  strokeWidth,
  onStrokeComplete,
  onDeleteStroke,
}: DrawingLayerProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activePoints, setActivePoints] = useState<VectorPointObj[] | null>(null);
  const activePointsRef = useRef<VectorPointObj[] | null>(null);

  const toWorldPoint = (e: PointerEvent<SVGSVGElement>): VectorPointObj => {
    const rect = svgRef.current?.getBoundingClientRect();
    const clientX = Number.isFinite(e.clientX) ? e.clientX : 0;
    const clientY = Number.isFinite(e.clientY) ? e.clientY : 0;
    const localX = clientX - (rect?.left ?? 0);
    const localY = clientY - (rect?.top ?? 0);
    return {
      x: Math.round(((localX - viewport.x) / viewport.zoom) * 100) / 100,
      y: Math.round(((localY - viewport.y) / viewport.zoom) * 100) / 100,
      pressure: e.pressure || 0.5,
    };
  };

  const handlePointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!isDrawingMode || (typeof e.button === 'number' && e.button !== 0)) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = toWorldPoint(e);
    activePointsRef.current = [pt];
    setActivePoints([pt]);
  };

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!isDrawingMode || !activePointsRef.current) return;
    e.stopPropagation();
    const pt = toWorldPoint(e);
    const next = [...activePointsRef.current, pt];
    activePointsRef.current = next;
    setActivePoints(next);
  };

  const finishStroke = (e: PointerEvent<SVGSVGElement>) => {
    if (!activePointsRef.current) return;
    e.stopPropagation();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const pts = activePointsRef.current;
    activePointsRef.current = null;
    setActivePoints(null);
    if (pts.length >= 1) {
      onStrokeComplete(pts);
    }
  };

  return (
    <svg
      ref={svgRef}
      data-testid="mindspace-drawing-layer"
      data-layer-id={layerId}
      data-drawing-active={String(isDrawingMode)}
      aria-label="Freehand vector drawing layer"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishStroke}
      onPointerCancel={finishStroke}
      style={{
        pointerEvents: isDrawingMode ? 'auto' : 'none',
        touchAction: isDrawingMode ? 'none' : 'auto',
        zIndex: isDrawingMode ? 400 : 5,
        cursor: isDrawingMode ? 'crosshair' : 'default',
        overflow: 'visible',
      }}
      className="absolute inset-0 h-full w-full"
    >
      <g transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
        {strokes.map((stroke) => (
          <path
            key={stroke.id}
            d={buildSmoothPath(stroke.points)}
            fill="none"
            stroke={stroke.color}
            strokeWidth={stroke.width}
            strokeOpacity={stroke.opacity ?? 1}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ pointerEvents: isDrawingMode && onDeleteStroke ? 'stroke' : 'none' }}
            onDoubleClick={(e) => {
              if (isDrawingMode && onDeleteStroke) {
                e.stopPropagation();
                onDeleteStroke(stroke.id);
              }
            }}
          />
        ))}
        {activePoints && activePoints.length > 0 && (
          <path
            d={buildSmoothPath(activePoints)}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </g>
    </svg>
  );
}
