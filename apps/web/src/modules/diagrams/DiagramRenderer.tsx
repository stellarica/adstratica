import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import { Edit3, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import {
  computeDiagramBounds,
  computeDiagramConnectorGeometry,
  createEmptyDiagramDoc,
  getStrokeDasharray,
  sanitizeDiagramColor,
  stripControlChars,
  validateAndNormalizeDiagramDoc,
  type AdstraticaDiagramDoc,
} from '@adstratica/shared';
import { DiagramArrowheadSvg, DiagramStencilShape } from './stencils';

export interface DiagramRendererProps {
  doc: AdstraticaDiagramDoc;
  zoomable?: boolean;
  showHeader?: boolean;
  maxHeight?: number | string;
  minHeight?: number | string;
  onEdit?: () => void;
  editLabel?: string;
  editTestId?: string;
  onDoubleClick?: () => void;
  className?: string;
  testId?: string;
}

export function DiagramRenderer({
  doc: inputDoc,
  zoomable = false,
  showHeader = false,
  maxHeight = 360,
  minHeight = 140,
  onEdit,
  editLabel = 'Edit Diagram',
  editTestId,
  onDoubleClick,
  className = '',
  testId = 'adstratica-diagram-renderer',
}: DiagramRendererProps) {
  const doc = useMemo(() => {
    const validated = validateAndNormalizeDiagramDoc(inputDoc);
    return validated.ok ? validated.doc : createEmptyDiagramDoc({ title: 'Invalid Diagram' });
  }, [inputDoc]);

  const bounds = useMemo(() => computeDiagramBounds(doc, 32), [doc]);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );

  const orderedNodes = useMemo(() => {
    return [...doc.nodes].sort((a, b) => {
      const aZone = a.isZone || a.stencil === 'vpc-zone' ? 0 : 1;
      const bZone = b.isZone || b.stencil === 'vpc-zone' ? 0 : 1;
      if (aZone !== bZone) return aZone - bZone;
      return (a.zIndex ?? 10) - (b.zIndex ?? 10);
    });
  }, [doc.nodes]);

  const nodeById = useMemo(() => new Map(orderedNodes.map((n) => [n.id, n])), [orderedNodes]);
  const zones = useMemo(
    () => orderedNodes.filter((n) => n.isZone || n.stencil === 'vpc-zone'),
    [orderedNodes],
  );
  const shapes = useMemo(
    () => orderedNodes.filter((n) => !(n.isZone || n.stencil === 'vpc-zone')),
    [orderedNodes],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!zoomable) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    panStartRef.current = {
      ptrX: e.clientX,
      ptrY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!zoomable || !panStartRef.current) return;
    const dx = e.clientX - panStartRef.current.ptrX;
    const dy = e.clientY - panStartRef.current.ptrY;
    setPan({
      x: Math.round(panStartRef.current.origX + dx),
      y: Math.round(panStartRef.current.origY + dy),
    });
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!zoomable || !panStartRef.current) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    panStartRef.current = null;
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!zoomable || (!e.ctrlKey && !e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.25, Math.min(3.5, Math.round(z * factor * 100) / 100)));
  };

  const viewW = Math.round(bounds.width / zoom);
  const viewH = Math.round(bounds.height / zoom);
  const viewX = Math.round(bounds.minX - (pan.x * (bounds.width / 480)) / zoom);
  const viewY = Math.round(bounds.minY - (pan.y * (bounds.height / 320)) / zoom);

  return (
    <div
      data-testid={testId}
      data-diagram-id={doc.id}
      data-zoom={String(zoom)}
      onDoubleClick={(e) => {
        if (onDoubleClick) {
          e.stopPropagation();
          onDoubleClick();
        }
      }}
      className={`overflow-hidden rounded-lg border ${className}`}
      style={{
        borderColor: 'var(--border-subtle)',
        backgroundColor: '#ffffff',
      }}
    >
      {(showHeader || zoomable || onEdit) && (
        <div
          className="mindspace-no-print flex flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-semibold">{stripControlChars(doc.title, 160)}</span>
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
            >
              {doc.nodes.length} shapes · {doc.connectors.length} connectors
            </span>
          </div>

          <div className="flex items-center gap-1">
            {zoomable && (
              <div
                className="flex items-center gap-0.5 rounded border px-1 py-0.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <button
                  type="button"
                  aria-label="Diagram zoom out"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoom((z) => Math.max(0.25, Math.round((z - 0.2) * 100) / 100));
                  }}
                  className="p-0.5 hover:opacity-80"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  aria-label="Reset diagram view"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="inline-flex items-center gap-0.5 px-1 text-[10px]"
                >
                  <Maximize2 className="h-2.5 w-2.5" />
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Diagram zoom in"
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoom((z) => Math.min(3.5, Math.round((z + 0.2) * 100) / 100));
                  }}
                  className="p-0.5 hover:opacity-80"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
              </div>
            )}

            {onEdit && (
              <button
                type="button"
                data-testid={editTestId ?? 'diagram-renderer-edit-btn'}
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit();
                }}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Edit3 className="h-3 w-3" />
                {editLabel}
              </button>
            )}
          </div>
        </div>
      )}

      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        style={{
          maxHeight,
          minHeight,
          cursor: zoomable ? 'grab' : onDoubleClick ? 'pointer' : 'default',
          backgroundColor: '#ffffff',
        }}
        className="flex w-full items-center justify-center overflow-hidden p-1.5"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`${viewX} ${viewY} ${viewW} ${viewH}`}
          role="img"
          aria-label={stripControlChars(doc.title, 160)}
          className="block h-auto w-full"
          style={{
            maxHeight: typeof maxHeight === 'number' ? `${maxHeight - 12}px` : maxHeight,
            fontFamily: 'Inter, "Noto Sans", "DejaVu Sans", system-ui, sans-serif',
          }}
        >
          {/* Background */}
          <rect x={viewX} y={viewY} width={viewW} height={viewH} fill="#ffffff" />

          {/* Zones / Subnets */}
          {zones.map((zone) => (
            <DiagramStencilShape key={zone.id} node={zone} />
          ))}

          {/* Connectors */}
          {doc.connectors.map((conn) => {
            const fromNode = nodeById.get(conn.fromNodeId);
            const toNode = nodeById.get(conn.toNodeId);
            if (!fromNode || !toNode) return null;

            const geom = computeDiagramConnectorGeometry(
              fromNode,
              conn.fromPort,
              toNode,
              conn.toPort,
              conn.routing,
              conn.waypoints,
            );
            const stroke = sanitizeDiagramColor(conn.style?.stroke, '#475569');
            const textColor = sanitizeDiagramColor(conn.style?.textColor, '#0f172a');
            const sw = conn.style?.strokeWidth ?? 2;
            const dash = getStrokeDasharray(conn.style?.lineStyle);
            const fontSize = conn.style?.fontSize ?? 11;
            const labelText = stripControlChars(conn.label ?? '', 180).trim();
            const labelWidth = Math.max(36, labelText.length * 6.6 + 14);

            return (
              <g key={conn.id} data-connector-id={conn.id} data-routing={conn.routing}>
                <path
                  d={geom.pathD}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={dash}
                />
                <DiagramArrowheadSvg
                  arrow={conn.startArrow}
                  point={geom.startPoint}
                  angle={geom.startAngleDeg}
                  stroke={stroke}
                  strokeWidth={sw}
                />
                <DiagramArrowheadSvg
                  arrow={conn.endArrow}
                  point={geom.endPoint}
                  angle={geom.endAngleDeg}
                  stroke={stroke}
                  strokeWidth={sw}
                />
                {conn.sourceLabel && (
                  <text
                    x={geom.sourceLabelPos.x}
                    y={geom.sourceLabelPos.y}
                    fontSize={10}
                    fontWeight={600}
                    fill={textColor}
                    textAnchor="middle"
                  >
                    {stripControlChars(conn.sourceLabel, 48)}
                  </text>
                )}
                {conn.targetLabel && (
                  <text
                    x={geom.targetLabelPos.x}
                    y={geom.targetLabelPos.y}
                    fontSize={10}
                    fontWeight={600}
                    fill={textColor}
                    textAnchor="middle"
                  >
                    {stripControlChars(conn.targetLabel, 48)}
                  </text>
                )}
                {labelText && (
                  <g>
                    <rect
                      x={geom.labelPos.x - labelWidth / 2}
                      y={geom.labelPos.y - 10}
                      width={labelWidth}
                      height={19}
                      rx={4}
                      fill="#ffffff"
                      fillOpacity={0.94}
                      stroke={stroke}
                      strokeOpacity={0.35}
                      strokeWidth={1}
                    />
                    <text
                      x={geom.labelPos.x}
                      y={geom.labelPos.y + 3.5}
                      fontSize={fontSize}
                      fontWeight={600}
                      fill={textColor}
                      textAnchor="middle"
                    >
                      {labelText}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Foreground Shapes */}
          {shapes.map((node) => (
            <DiagramStencilShape key={node.id} node={node} />
          ))}

          {/* Empty State */}
          {orderedNodes.length === 0 && (
            <text
              x={bounds.minX + bounds.width / 2}
              y={bounds.minY + bounds.height / 2}
              fontSize={13}
              fill="#64748b"
              textAnchor="middle"
            >
              {stripControlChars(doc.title, 160)} — Double-click or click Edit Diagram to add IT shapes
            </text>
          )}
        </svg>
      </div>
    </div>
  );
}
