import { useMemo, useState } from 'react';
import { ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import {
  buildDualPolarityRings,
  classifyAffinityPolarity,
  formatAffinityBadge,
  type RelEntity,
  type RelGroup,
  type RelGroupMembership,
  type RelSystemMember,
} from '@adstratica/shared';

export interface RingGraphViewProps {
  entities: RelEntity[];
  members: RelSystemMember[];
  groups: RelGroup[];
  memberships: RelGroupMembership[];
  visibleGroupIds: Set<string>;
  onlyGroupId: string | null;
  selectedEntityId: string | null;
  onSelectEntity: (entityId: string) => void;
}

interface Point {
  x: number;
  y: number;
}

function buildOctagonPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    const angle = (Math.PI / 8) + (i * Math.PI) / 4;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function buildSmoothPositiveWire(cx: number, cy: number, tx: number, ty: number): string {
  const mx = (cx + tx) / 2;
  const my = (cy + ty) / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy) || 1;
  // Gentle perpendicular bend for an organic smooth curve
  const bend = Math.min(34, len * 0.16);
  const nx = -dy / len;
  const ny = dx / len;
  const qx = mx + nx * bend;
  const qy = my + ny * bend;
  return `M ${cx.toFixed(2)} ${cy.toFixed(2)} Q ${qx.toFixed(2)} ${qy.toFixed(2)} ${tx.toFixed(2)} ${ty.toFixed(2)}`;
}

function buildJaggedNegativeWire(cx: number, cy: number, tx: number, ty: number): string {
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const segments = Math.max(6, Math.round(len / 24));
  const amp = 7;
  const parts: string[] = [`M ${cx.toFixed(2)} ${cy.toFixed(2)}`];
  for (let i = 1; i < segments; i += 1) {
    const t = i / segments;
    const sign = i % 2 === 0 ? 1 : -1;
    const px = cx + dx * t + nx * amp * sign;
    const py = cy + dy * t + ny * amp * sign;
    parts.push(`L ${px.toFixed(2)} ${py.toFixed(2)}`);
  }
  parts.push(`L ${tx.toFixed(2)} ${ty.toFixed(2)}`);
  return parts.join(' ');
}

function computeConvexHull(points: Point[]): Point[] {
  if (points.length <= 2) return points;
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function expandPolygon(points: Point[], pad: number): string {
  if (points.length === 0) return '';
  const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
  return points
    .map((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      return `${(p.x + (dx / d) * pad).toFixed(1)},${(p.y + (dy / d) * pad).toFixed(1)}`;
    })
    .join(' ');
}

export function RingGraphView({
  entities,
  members,
  groups,
  memberships,
  visibleGroupIds,
  onlyGroupId,
  selectedEntityId,
  onSelectEntity,
}: RingGraphViewProps) {
  const [zoom, setZoom] = useState(1);

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const memberCountBySystem = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) {
      map.set(m.systemEntityId, (map.get(m.systemEntityId) ?? 0) + 1);
    }
    return map;
  }, [members]);

  const entityGroupIdsMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const gm of memberships) {
      const set = map.get(gm.entityId) ?? new Set<string>();
      set.add(gm.groupId);
      map.set(gm.entityId, set);
    }
    return map;
  }, [memberships]);

  // Filter entities when "View Only Selected Group" is active
  const activeEntities = useMemo(() => {
    if (!onlyGroupId) return entities;
    return entities.filter((e) => entityGroupIdsMap.get(e.id)?.has(onlyGroupId));
  }, [entities, onlyGroupId, entityGroupIdsMap]);

  const ringData = useMemo(() => buildDualPolarityRings(activeEntities), [activeEntities]);

  const ringStep = 86;
  const totalRings = Math.max(1, ringData.rings.length > 0 ? ringData.indifferentRingIndex : 1);
  const viewHalf = Math.max(340, (totalRings + 1) * ringStep + 60);
  const svgW = viewHalf * 2;
  const svgH = Math.max(660, viewHalf * 1.65);
  const centerX = svgW / 2;
  const centerY = svgH / 2;

  // Compute exact polar coordinates:
  // Center = Level 0 (Self)
  // Ring k (k >= 1): BOTH +k and -k share EXACT radius R_k = k * ringStep
  // Outermost Ring: unlabeled (null) indifference at radius R_indiff = indifferentRingIndex * ringStep
  const placements = useMemo(() => {
    const items: Array<{
      entity: RelEntity;
      x: number;
      y: number;
      ringIndex: number;
      radius: number;
      polarity: ReturnType<typeof classifyAffinityPolarity>;
    }> = [];

    // Place self entities at exact center (radius 0)
    ringData.selfEntities.forEach((entity, idx) => {
      const offset = ringData.selfEntities.length > 1 ? idx * 24 - 12 : 0;
      items.push({
        entity,
        x: centerX + offset,
        y: centerY,
        ringIndex: 0,
        radius: 0,
        polarity: 'self',
      });
    });

    for (const bucket of ringData.rings) {
      const radius = bucket.ringIndex * ringStep;
      const positives = bucket.entities.filter(
        (e) => !bucket.isIndifferentRing && (e.affinityLevel ?? 0) > 0,
      );
      const negatives = bucket.entities.filter(
        (e) => !bucket.isIndifferentRing && (e.affinityLevel ?? 0) < 0,
      );

      if (bucket.isIndifferentRing) {
        const count = bucket.entities.length;
        bucket.entities.forEach((entity, i) => {
          const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, count);
          items.push({
            entity,
            x: centerX + radius * Math.cos(angle),
            y: centerY + radius * Math.sin(angle),
            ringIndex: bucket.ringIndex,
            radius,
            polarity: 'indifferent',
          });
        });
      } else {
        // Place +k along the upper semicircle (-PI to 0) and -k along the lower semicircle (0 to PI)
        // when both polarities exist on ring k, or evenly around ring k if only one polarity exists.
        const hasBoth = positives.length > 0 && negatives.length > 0;
        positives.forEach((entity, i) => {
          const angle = hasBoth
            ? -Math.PI + ((i + 1) * Math.PI) / (positives.length + 1)
            : -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, positives.length);
          items.push({
            entity,
            x: centerX + radius * Math.cos(angle),
            y: centerY + radius * Math.sin(angle),
            ringIndex: bucket.ringIndex,
            radius,
            polarity: 'positive',
          });
        });

        negatives.forEach((entity, i) => {
          const angle = hasBoth
            ? ((i + 1) * Math.PI) / (negatives.length + 1)
            : Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, negatives.length);
          items.push({
            entity,
            x: centerX + radius * Math.cos(angle),
            y: centerY + radius * Math.sin(angle),
            ringIndex: bucket.ringIndex,
            radius,
            polarity: 'negative',
          });
        });
      }
    }

    return items;
  }, [ringData, centerX, centerY, ringStep]);

  // Visible group hulls
  const groupHulls = useMemo(() => {
    const out: Array<{ group: RelGroup; points: Point[] }> = [];
    for (const group of groups) {
      if (!visibleGroupIds.has(group.id)) continue;
      if (onlyGroupId && group.id !== onlyGroupId) continue;
      const pts: Point[] = [];
      for (const p of placements) {
        if (entityGroupIdsMap.get(p.entity.id)?.has(group.id)) {
          pts.push({ x: p.x, y: p.y });
        }
      }
      if (pts.length > 0) {
        out.push({ group, points: pts });
      }
    }
    return out;
  }, [groups, visibleGroupIds, onlyGroupId, placements, entityGroupIdsMap]);

  return (
    <div
      data-testid="ring-graph-view"
      className="relative flex h-full min-h-[540px] flex-col rounded-xl border overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Top Legend & Zoom Controls */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-[11px]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
            <span className="inline-block h-3 w-3 rounded-full border-2 border-indigo-400 bg-indigo-500/30" />
            0: Self
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-full border-2 border-emerald-400 bg-emerald-500/20" />
            <span>+k: Cared About (Circle + Smooth Curve)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-3 w-3 rotate-45 border-2 border-rose-500 bg-rose-500/20"
            />
            <span>-k: Disliked (Octagon + Jagged Dashed Wire, same ring k)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-full border border-dashed border-slate-400" />
            <span>∅: Indifferent (Outer Ring)</span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out ring view"
            className="rounded border p-1 hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-center font-mono text-[10px]">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in ring view"
            className="rounded border p-1 hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            aria-label="Reset ring view zoom"
            className="rounded border p-1 hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Interactive SVG Canvas */}
      <div className="relative flex-1 overflow-auto">
        <svg
          data-testid="ring-graph-svg"
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="h-full w-full min-h-[480px] select-none"
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: 'center center',
            transition: 'transform 120ms ease-out',
          }}
        >
          {/* Concentric Ring Guides */}
          {ringData.rings.map((bucket) => {
            const r = bucket.ringIndex * ringStep;
            return (
              <g key={`ring-guide-${bucket.ringIndex}`} data-ring-guide={bucket.ringIndex}>
                <circle
                  cx={centerX}
                  cy={centerY}
                  r={r}
                  fill="none"
                  stroke={bucket.isIndifferentRing ? '#64748b' : '#334155'}
                  strokeWidth={bucket.isIndifferentRing ? 1.5 : 1.25}
                  strokeDasharray={bucket.isIndifferentRing ? '6 6' : '3 5'}
                  opacity={bucket.isIndifferentRing ? 0.55 : 0.75}
                />
                <text
                  x={centerX + 8}
                  y={centerY - r + 14}
                  fontSize="11"
                  fill="#94a3b8"
                  fontFamily="monospace"
                >
                  {bucket.isIndifferentRing ? '∅ Indifferent' : `Ring ±${bucket.ringIndex}`}
                </text>
              </g>
            );
          })}

          {/* Translucent Group Hulls */}
          {groupHulls.map(({ group, points }) => {
            if (points.length === 1) {
              const pt = points[0]!;
              return (
                <circle
                  key={`hull-${group.id}`}
                  data-testid={`ring-group-hull-${group.id}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={44}
                  fill={group.color}
                  fillOpacity={0.14}
                  stroke={group.color}
                  strokeOpacity={0.55}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              );
            }
            if (points.length === 2) {
              const [a, b] = points as [Point, Point];
              return (
                <line
                  key={`hull-${group.id}`}
                  data-testid={`ring-group-hull-${group.id}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={group.color}
                  strokeWidth={54}
                  strokeLinecap="round"
                  strokeOpacity={0.15}
                />
              );
            }
            const hull = computeConvexHull(points);
            return (
              <polygon
                key={`hull-${group.id}`}
                data-testid={`ring-group-hull-${group.id}`}
                points={expandPolygon(hull, 38)}
                fill={group.color}
                fillOpacity={0.14}
                stroke={group.color}
                strokeOpacity={0.55}
                strokeWidth={1.5}
                strokeLinejoin="round"
              />
            );
          })}

          {/* Wires from Center (0) to +k (smooth solid curve) and -k (jagged dashed angular) */}
          {placements.map((p) => {
            if (p.polarity === 'self' || p.polarity === 'indifferent') return null;
            const isPositive = p.polarity === 'positive';
            const d = isPositive
              ? buildSmoothPositiveWire(centerX, centerY, p.x, p.y)
              : buildJaggedNegativeWire(centerX, centerY, p.x, p.y);
            return (
              <path
                key={`wire-${p.entity.id}`}
                data-testid={`ring-wire-${p.entity.id}`}
                data-polarity={p.polarity}
                data-wire-style={isPositive ? 'smooth-curve' : 'jagged-angular'}
                d={d}
                fill="none"
                stroke={isPositive ? '#10b981' : '#f43f5e'}
                strokeWidth={isPositive ? 2.2 : 2}
                strokeDasharray={isPositive ? undefined : '6 4'}
                strokeOpacity={0.78}
              />
            );
          })}

          {/* Reference center marker when Self is excluded by group isolation */}
          {ringData.selfEntities.length === 0 && (
            <g data-testid="ring-center-placeholder" opacity={0.45}>
              <circle
                cx={centerX}
                cy={centerY}
                r={18}
                fill="none"
                stroke="#64748b"
                strokeDasharray="3 3"
              />
              <text
                x={centerX}
                y={centerY + 4}
                textAnchor="middle"
                fontSize="10"
                fill="#94a3b8"
              >
                0
              </text>
            </g>
          )}

          {/* Entity Nodes */}
          {placements.map((p) => {
            const { entity, x, y, ringIndex, radius, polarity } = p;
            const isSelected = entity.id === selectedEntityId;
            const isSystem = entity.kind === 'system';
            const sysMemberCount = memberCountBySystem.get(entity.id) ?? 0;
            const nodeR = polarity === 'self' ? 32 : isSystem ? 26 : 22;
            const entityGroups = Array.from(entityGroupIdsMap.get(entity.id) ?? [])
              .filter((gid) => visibleGroupIds.has(gid))
              .map((gid) => groupMap.get(gid))
              .filter((g): g is RelGroup => Boolean(g));

            const strokeColor =
              polarity === 'self'
                ? '#6366f1'
                : polarity === 'positive'
                  ? '#10b981'
                  : polarity === 'negative'
                    ? '#f43f5e'
                    : '#64748b';

            return (
              <g
                key={entity.id}
                data-testid={`ring-node-${entity.id}`}
                data-entity-id={entity.id}
                data-entity-kind={entity.kind}
                data-polarity={polarity}
                data-ring-index={ringIndex}
                data-ring-radius={radius}
                data-affinity={entity.affinityLevel === null ? 'null' : String(entity.affinityLevel)}
                data-frame-shape={
                  polarity === 'negative'
                    ? 'octagon'
                    : polarity === 'indifferent'
                      ? 'dashed-circle'
                      : 'circle'
                }
                transform={`translate(${x.toFixed(2)}, ${y.toFixed(2)})`}
                onClick={() => onSelectEntity(entity.id)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={`${entity.name} (${formatAffinityBadge(entity.affinityLevel, entity.isSelf)})`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectEntity(entity.id);
                  }
                }}
              >
                {/* Selection ring */}
                {isSelected && (
                  <circle
                    r={nodeR + 8}
                    fill="none"
                    stroke="#818cf8"
                    strokeWidth={2.5}
                    strokeDasharray="4 2"
                  />
                )}

                {/* Frame geometry: negative => sharp octagon; positive/self => smooth circle; indifferent => dashed circle */}
                {polarity === 'negative' ? (
                  <>
                    <polygon
                      points={buildOctagonPoints(0, 0, nodeR + 3)}
                      fill="#1f1218"
                      stroke={strokeColor}
                      strokeWidth={2.5}
                    />
                    {isSystem && (
                      <polygon
                        points={buildOctagonPoints(0, 0, nodeR - 3)}
                        fill="none"
                        stroke={entity.color}
                        strokeWidth={1.5}
                        strokeDasharray="3 2"
                      />
                    )}
                  </>
                ) : (
                  <>
                    <circle
                      r={nodeR}
                      fill={polarity === 'self' ? '#1e1b4b' : '#111827'}
                      stroke={strokeColor}
                      strokeWidth={polarity === 'self' ? 3 : 2.25}
                      strokeDasharray={polarity === 'indifferent' ? '5 4' : undefined}
                    />
                    {isSystem && (
                      <circle
                        r={nodeR - 5}
                        fill="none"
                        stroke={entity.color}
                        strokeWidth={1.5}
                        strokeDasharray="3 2"
                      />
                    )}
                  </>
                )}

                {/* Center color core */}
                <circle r={6} fill={entity.color} cy={-6} />

                {/* Affinity pill inside/under node */}
                <text
                  y={9}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="700"
                  fill={strokeColor}
                  fontFamily="monospace"
                >
                  {polarity === 'self'
                    ? '0'
                    : entity.affinityLevel === null
                      ? '∅'
                      : entity.affinityLevel > 0
                        ? `+${entity.affinityLevel}`
                        : `${entity.affinityLevel}`}
                </text>

                {/* Name label */}
                <text
                  y={nodeR + 15}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight="600"
                  fill="var(--text-primary)"
                >
                  {entity.name}
                </text>

                {/* System member count badge */}
                {isSystem && (
                  <g transform={`translate(${nodeR - 4}, ${-nodeR + 2})`}>
                    <rect
                      x={-11}
                      y={-8}
                      width={22}
                      height={15}
                      rx={7}
                      fill="#312e81"
                      stroke="#818cf8"
                      strokeWidth={1}
                    />
                    <text
                      y={3}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="700"
                      fill="#e0e7ff"
                    >
                      S{sysMemberCount > 0 ? `·${sysMemberCount}` : ''}
                    </text>
                  </g>
                )}

                {/* Group color badges */}
                {entityGroups.length > 0 && (
                  <g transform={`translate(0, ${nodeR + 24})`}>
                    {entityGroups.slice(0, 5).map((g, idx) => (
                      <circle
                        key={g.id}
                        cx={(idx - (Math.min(entityGroups.length, 5) - 1) / 2) * 10}
                        cy={0}
                        r={3.5}
                        fill={g.color}
                        stroke="#0f172a"
                        strokeWidth={1}
                      />
                    ))}
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
