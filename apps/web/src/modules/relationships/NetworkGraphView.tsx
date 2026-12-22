import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Compass,
  EyeOff,
  Maximize2,
  Minimize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  buildVisibleNetworkGraph,
  classifyAffinityPolarity,
  computeGraphCentrality,
  formatAffinityBadge,
  type CentralityMetricKey,
  type RelEntity,
  type RelEdge,
  type RelGroup,
  type RelGroupMembership,
  type RelRelationshipType,
  type RelSystemMember,
} from '@adstratica/shared';

export interface NetworkGraphViewProps {
  entities: RelEntity[];
  members: RelSystemMember[];
  edges: RelEdge[];
  groups: RelGroup[];
  memberships: RelGroupMembership[];
  visibleGroupIds: Set<string>;
  onlyGroupId: string | null;
  selectedEntityId: string | null;
  selectedMemberId: string | null;
  perspectiveEntityId: string | null;
  hideIndifferent: boolean;
  onChangePerspective: (entityId: string) => void;
  onToggleHideIndifferent: (hide: boolean) => void;
  onSelectEntity: (entityId: string, memberId?: string | null) => void;
}

interface Vec2 {
  x: number;
  y: number;
}

interface SystemBoxLayout {
  entityId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  memberPositions: Map<string, Vec2>;
}

const REL_TYPE_COLORS: Record<RelRelationshipType, string> = {
  partner: '#ec4899',
  nesting: '#f43f5e',
  qpr: '#a855f7',
  polycule: '#8b5cf6',
  metamour: '#6366f1',
  comet: '#06b6d4',
  family: '#f59e0b',
  friend: '#10b981',
  work: '#38bdf8',
  conflict: '#ef4444',
  custom: '#94a3b8',
};

const METRIC_LABELS: Record<CentralityMetricKey, string> = {
  degree: 'Degree',
  betweenness: 'Betweenness',
  closeness: 'Closeness (Harmonic)',
  eigenvector: 'Eigenvector',
};

function computeSystemBoxSize(memberCount: number): { width: number; height: number; cols: number } {
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(memberCount))));
  const rows = Math.max(1, Math.ceil(memberCount / cols));
  const width = Math.max(176, cols * 86 + 34);
  const height = Math.max(108, rows * 68 + 46);
  return { width, height, cols };
}

/**
 * Deterministic force-directed layout (Fruchterman-Reingold) for entity centers,
 * accounting for larger radii of expanded plural system containers.
 */
function runForceLayout(
  entities: RelEntity[],
  edges: Array<{ sourceEntityId: string; targetEntityId: string }>,
  perspectiveEntityId: string | null,
  expandedSizes: Map<string, { width: number; height: number }>,
  width: number,
  height: number,
): Map<string, Vec2> {
  const positions = new Map<string, Vec2>();
  const n = entities.length;
  if (n === 0) return positions;

  const cx = width / 2;
  const cy = height / 2;

  // Deterministic initial placement: perspective entity at center, others on circle
  const nonPersp = entities.filter((e) => e.id !== perspectiveEntityId);
  const persp = entities.find((e) => e.id === perspectiveEntityId);
  if (persp) {
    positions.set(persp.id, { x: cx, y: cy });
  }
  const initR = Math.min(width, height) * 0.34;
  nonPersp.forEach((e, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, nonPersp.length);
    positions.set(e.id, {
      x: cx + initR * Math.cos(angle),
      y: cy + initR * Math.sin(angle),
    });
  });

  if (n <= 1) return positions;

  const ids = entities.map((e) => e.id);
  const posArr = ids.map((id) => ({ ...positions.get(id)! }));
  const idToIdx = new Map(ids.map((id, i) => [id, i]));
  const radii = ids.map((id) => {
    const sz = expandedSizes.get(id);
    return sz ? Math.hypot(sz.width, sz.height) * 0.55 : 44;
  });

  // Deduplicated undirected entity-level edges for springs
  const springPairs: Array<[number, number]> = [];
  const seenPair = new Set<string>();
  for (const e of edges) {
    const a = idToIdx.get(e.sourceEntityId);
    const b = idToIdx.get(e.targetEntityId);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (!seenPair.has(key)) {
      seenPair.add(key);
      springPairs.push([a, b]);
    }
  }

  const area = width * height;
  const k = Math.max(130, Math.sqrt(area / Math.max(1, n)) * 0.72);
  const iterations = 90;
  let temp = Math.min(width, height) * 0.14;

  const dispX = new Float64Array(n);
  const dispY = new Float64Array(n);

  for (let iter = 0; iter < iterations; iter += 1) {
    dispX.fill(0);
    dispY.fill(0);

    // Pairwise repulsion (scaled by container sizes to prevent overlaps)
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const dx = posArr[i]!.x - posArr[j]!.x;
        const dy = posArr[i]!.y - posArr[j]!.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minSep = radii[i]! + radii[j]! + 32;
        const effK = Math.max(k, minSep);
        const force = (effK * effK) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        dispX[i]! += fx;
        dispY[i]! += fy;
        dispX[j]! -= fx;
        dispY[j]! -= fy;
      }
    }

    // Spring attraction along edges
    for (const [u, v] of springPairs) {
      const dx = posArr[u]!.x - posArr[v]!.x;
      const dy = posArr[u]!.y - posArr[v]!.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const ideal = Math.max(k * 0.85, radii[u]! + radii[v]! + 40);
      const force = (dist * dist) / ideal * 0.55;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      dispX[u]! -= fx;
      dispY[u]! -= fy;
      dispX[v]! += fx;
      dispY[v]! += fy;
    }

    // Gentle gravity toward center so disconnected/indifferent nodes stay in viewport
    for (let i = 0; i < n; i += 1) {
      dispX[i]! += (cx - posArr[i]!.x) * 0.04;
      dispY[i]! += (cy - posArr[i]!.y) * 0.04;
    }

    // Apply clamped displacements (keep perspective node lightly anchored near center)
    for (let i = 0; i < n; i += 1) {
      const id = ids[i]!;
      const mag = Math.hypot(dispX[i]!, dispY[i]!) || 1;
      const step = Math.min(mag, temp) * (id === perspectiveEntityId ? 0.25 : 1);
      posArr[i]!.x = Math.max(90, Math.min(width - 90, posArr[i]!.x + (dispX[i]! / mag) * step));
      posArr[i]!.y = Math.max(85, Math.min(height - 85, posArr[i]!.y + (dispY[i]! / mag) * step));
    }

    temp *= 0.94;
  }

  ids.forEach((id, i) => positions.set(id, posArr[i]!));
  return positions;
}

function buildConvexHullPath(points: Vec2[], pad: number): string {
  if (points.length < 3) return '';
  const sorted = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = [...lower, ...upper];
  const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;
  return hull
    .map((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      return `${(p.x + (dx / d) * pad).toFixed(1)},${(p.y + (dy / d) * pad).toFixed(1)}`;
    })
    .join(' ');
}

export function NetworkGraphView({
  entities,
  members,
  edges,
  groups,
  memberships,
  visibleGroupIds,
  onlyGroupId,
  selectedEntityId,
  selectedMemberId,
  perspectiveEntityId,
  hideIndifferent,
  onChangePerspective,
  onToggleHideIndifferent,
  onSelectEntity,
}: NetworkGraphViewProps) {
  const [expandedSystemIds, setExpandedSystemIds] = useState<Set<string>>(() => {
    // Expand systems that have members participating in member-level polycule edges by default
    const initial = new Set<string>();
    for (const e of edges) {
      if (e.sourceMemberId) initial.add(e.sourceEntityId);
      if (e.targetMemberId) initial.add(e.targetEntityId);
    }
    return initial;
  });
  const [centralityMetric, setCentralityMetric] = useState<CentralityMetricKey | 'none'>('degree');
  const [showCentralityPanel, setShowCentralityPanel] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1);
  const [dragOverrides, setDragOverrides] = useState<Record<string, Vec2>>({});
  const draggingRef = useRef<{ entityId: string; offsetX: number; offsetY: number } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const svgW = 920;
  const svgH = 620;

  const visibleGraph = useMemo(
    () =>
      buildVisibleNetworkGraph({
        entities,
        members,
        edges,
        memberships,
        perspectiveEntityId,
        hideIndifferent,
        onlyGroupId,
        expandedSystemIds,
      }),
    [
      entities,
      members,
      edges,
      memberships,
      perspectiveEntityId,
      hideIndifferent,
      onlyGroupId,
      expandedSystemIds,
    ],
  );

  const centrality = useMemo(
    () => computeGraphCentrality(visibleGraph.centralityInput),
    [visibleGraph.centralityInput],
  );

  const membersBySystem = useMemo(() => {
    const map = new Map<string, RelSystemMember[]>();
    for (const m of members) {
      const list = map.get(m.systemEntityId);
      if (list) list.push(m);
      else map.set(m.systemEntityId, [m]);
    }
    return map;
  }, [members]);

  const visibleMembersBySystem = useMemo(() => {
    const map = new Map<string, RelSystemMember[]>();
    for (const m of visibleGraph.visibleMembers) {
      const list = map.get(m.systemEntityId);
      if (list) list.push(m);
      else map.set(m.systemEntityId, [m]);
    }
    return map;
  }, [visibleGraph.visibleMembers]);

  const expandedSizes = useMemo(() => {
    const map = new Map<string, { width: number; height: number; cols: number }>();
    for (const e of visibleGraph.visibleEntities) {
      if (e.kind === 'system' && expandedSystemIds.has(e.id)) {
        const sysMembers = visibleMembersBySystem.get(e.id) ?? [];
        if (sysMembers.length > 0) {
          map.set(e.id, computeSystemBoxSize(sysMembers.length));
        }
      }
    }
    return map;
  }, [visibleGraph.visibleEntities, expandedSystemIds, visibleMembersBySystem]);

  const basePositions = useMemo(
    () =>
      runForceLayout(
        visibleGraph.visibleEntities,
        visibleGraph.visibleEdges,
        visibleGraph.perspectiveEntityId,
        expandedSizes,
        svgW,
        svgH,
      ),
    [
      visibleGraph.visibleEntities,
      visibleGraph.visibleEdges,
      visibleGraph.perspectiveEntityId,
      expandedSizes,
    ],
  );

  // Merge force positions with user drag overrides and compute expanded member positions
  const { nodePositions, systemBoxes } = useMemo(() => {
    const pos = new Map<string, Vec2>();
    const boxes = new Map<string, SystemBoxLayout>();

    for (const e of visibleGraph.visibleEntities) {
      const center = dragOverrides[e.id] ?? basePositions.get(e.id) ?? { x: svgW / 2, y: svgH / 2 };
      pos.set(e.id, center);

      const boxSpec = expandedSizes.get(e.id);
      const sysMembers = visibleMembersBySystem.get(e.id) ?? [];
      if (boxSpec && sysMembers.length > 0) {
        const x = center.x - boxSpec.width / 2;
        const y = center.y - boxSpec.height / 2;
        const memberPositions = new Map<string, Vec2>();
        const cellW = (boxSpec.width - 24) / boxSpec.cols;
        const rows = Math.max(1, Math.ceil(sysMembers.length / boxSpec.cols));
        const cellH = (boxSpec.height - 38) / rows;
        sysMembers.forEach((m, idx) => {
          const col = idx % boxSpec.cols;
          const row = Math.floor(idx / boxSpec.cols);
          const mp = {
            x: x + 12 + cellW * (col + 0.5),
            y: y + 32 + cellH * (row + 0.5),
          };
          memberPositions.set(m.id, mp);
          pos.set(m.id, mp);
        });
        boxes.set(e.id, {
          entityId: e.id,
          x,
          y,
          width: boxSpec.width,
          height: boxSpec.height,
          memberPositions,
        });
      }
    }

    return { nodePositions: pos, systemBoxes: boxes };
  }, [
    visibleGraph.visibleEntities,
    dragOverrides,
    basePositions,
    expandedSizes,
    visibleMembersBySystem,
  ]);

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const entityGroupIds = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const gm of memberships) {
      const targetKey = gm.memberId ?? gm.entityId;
      const set = map.get(targetKey) ?? new Set<string>();
      set.add(gm.groupId);
      map.set(targetKey, set);
    }
    return map;
  }, [memberships]);

  // Visible group hulls
  const groupHulls = useMemo(() => {
    const out: Array<{ group: RelGroup; points: Vec2[] }> = [];
    for (const group of groups) {
      if (!visibleGroupIds.has(group.id)) continue;
      if (onlyGroupId && group.id !== onlyGroupId) continue;
      const pts: Vec2[] = [];
      for (const gm of memberships) {
        if (gm.groupId !== group.id) continue;
        const key = gm.memberId && nodePositions.has(gm.memberId) ? gm.memberId : gm.entityId;
        const pt = nodePositions.get(key);
        if (pt) pts.push(pt);
      }
      if (pts.length > 0) out.push({ group, points: pts });
    }
    return out;
  }, [groups, visibleGroupIds, onlyGroupId, memberships, nodePositions]);

  // Friendly display names for centrality inspector
  const nodeNameMap = useMemo(() => {
    const map = new Map<string, { label: string; sublabel?: string; entityId: string; memberId: string | null }>();
    const entityById = new Map(entities.map((e) => [e.id, e]));
    for (const e of entities) {
      map.set(e.id, {
        label: e.name,
        sublabel: e.kind === 'system' ? 'System' : 'Person',
        entityId: e.id,
        memberId: null,
      });
    }
    for (const m of members) {
      const parent = entityById.get(m.systemEntityId);
      map.set(m.id, {
        label: m.name,
        sublabel: parent ? `in ${parent.name}` : 'Member',
        entityId: m.systemEntityId,
        memberId: m.id,
      });
    }
    return map;
  }, [entities, members]);

  const maxMetricScore = useMemo(() => {
    if (centralityMetric === 'none') return 0;
    const rank = centrality.rankings[centralityMetric];
    return rank[0]?.score ?? 0;
  }, [centrality, centralityMetric]);

  const toggleSystemExpand = (entityId: string) => {
    setExpandedSystemIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  };

  const expandAllSystems = () => {
    setExpandedSystemIds(
      new Set(entities.filter((e) => e.kind === 'system').map((e) => e.id)),
    );
  };

  const collapseAllSystems = () => {
    setExpandedSystemIds(new Set());
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = svgW / Math.max(1, rect.width);
    const scaleY = svgH / Math.max(1, rect.height);
    const x = (e.clientX - rect.left) * scaleX - draggingRef.current.offsetX;
    const y = (e.clientY - rect.top) * scaleY - draggingRef.current.offsetY;
    const entityId = draggingRef.current.entityId;
    setDragOverrides((prev) => ({
      ...prev,
      [entityId]: {
        x: Math.max(60, Math.min(svgW - 60, x)),
        y: Math.max(60, Math.min(svgH - 60, y)),
      },
    }));
  };

  const handleSvgPointerUp = () => {
    draggingRef.current = null;
  };

  const startDrag = (entityId: string, e: React.PointerEvent) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = svgW / Math.max(1, rect.width);
    const scaleY = svgH / Math.max(1, rect.height);
    const cur = nodePositions.get(entityId) ?? { x: svgW / 2, y: svgH / 2 };
    const px = (e.clientX - rect.left) * scaleX;
    const py = (e.clientY - rect.top) * scaleY;
    draggingRef.current = { entityId, offsetX: px - cur.x, offsetY: py - cur.y };
  };

  const activeRanking =
    centralityMetric === 'none'
      ? centrality.rankings.degree
      : centrality.rankings[centralityMetric];

  const inspectedNodeId = selectedMemberId ?? selectedEntityId;
  const inspectedScores = inspectedNodeId ? centrality.byNodeId[inspectedNodeId] ?? null : null;

  const indifferentCount = visibleGraph.indifferentEntityIds.size;

  return (
    <div
      data-testid="network-graph-view"
      className="flex h-full min-h-[540px] flex-col rounded-xl border overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Social Network Controls Toolbar (Perspective, Indifference Toggle, Systems, Centrality) */}
      <div
        className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        {/* Perspective Selector — ONLY in Social Network mode */}
        <label className="inline-flex items-center gap-1.5">
          <Compass className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
            Perspective:
          </span>
          <select
            aria-label="Perspective"
            data-testid="perspective-selector"
            value={visibleGraph.perspectiveEntityId ?? ''}
            onChange={(e) => onChangePerspective(e.target.value)}
            className="rounded-lg border px-2 py-1 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--accent)',
              color: 'var(--text-primary)',
            }}
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
                {e.isSelf ? ' (Self · 0)' : e.kind === 'system' ? ' (System)' : ''}
              </option>
            ))}
          </select>
        </label>

        {/* Hide Indifferent Objects Toggle */}
        <label
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1"
          style={{
            backgroundColor: hideIndifferent ? 'rgba(99, 102, 241, 0.16)' : 'var(--bg-elevated)',
            borderColor: hideIndifferent ? 'var(--accent)' : 'var(--border-subtle)',
          }}
        >
          <input
            type="checkbox"
            checked={hideIndifferent}
            onChange={(e) => onToggleHideIndifferent(e.target.checked)}
            aria-label="Hide indifferent objects"
            data-testid="hide-indifferent-toggle"
          />
          <EyeOff className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
          <span>Hide indifferent ({indifferentCount})</span>
        </label>

        {/* Centrality Overlay Metric Selector */}
        <label className="inline-flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5" style={{ color: 'var(--success)' }} />
          <span style={{ color: 'var(--text-muted)' }}>Centrality:</span>
          <select
            aria-label="Centrality Metric"
            data-testid="centrality-metric-select"
            value={centralityMetric}
            onChange={(e) => setCentralityMetric(e.target.value as CentralityMetricKey | 'none')}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="none">None (Uniform Size)</option>
            <option value="degree">Degree</option>
            <option value="betweenness">Betweenness (Brandes)</option>
            <option value="closeness">Closeness (Harmonic)</option>
            <option value="eigenvector">Eigenvector</option>
          </select>
        </label>

        {/* Expand / Collapse Systems */}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={expandAllSystems}
            data-testid="expand-all-systems-btn"
            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] hover:opacity-85"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            <Maximize2 className="h-3 w-3" />
            Expand Systems
          </button>
          <button
            type="button"
            onClick={collapseAllSystems}
            data-testid="collapse-all-systems-btn"
            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] hover:opacity-85"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            <Minimize2 className="h-3 w-3" />
            Collapse
          </button>
          <button
            type="button"
            onClick={() => setShowCentralityPanel((v) => !v)}
            data-testid="toggle-centrality-panel-btn"
            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px]"
            style={{
              backgroundColor: showCentralityPanel ? 'var(--bg-elevated)' : 'transparent',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <Activity className="h-3 w-3" />
            Scores
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out network view"
            className="rounded border p-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in network view"
            className="rounded border p-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setDragOverrides({});
            }}
            aria-label="Reset network layout"
            className="rounded border p-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Network SVG + Centrality Inspector Panel */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="relative flex-1 overflow-auto">
          <svg
            ref={svgRef}
            data-testid="network-graph-svg"
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="h-full w-full min-h-[480px] select-none"
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            onPointerLeave={handleSvgPointerUp}
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: 'center center',
              transition: draggingRef.current ? 'none' : 'transform 120ms ease-out',
            }}
          >
            <defs>
              <marker
                id="rel-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
              </marker>
            </defs>

            {/* Translucent Group Hulls */}
            {groupHulls.map(({ group, points }) => {
              if (points.length === 1) {
                const pt = points[0]!;
                return (
                  <circle
                    key={`net-hull-${group.id}`}
                    data-testid={`network-group-hull-${group.id}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={52}
                    fill={group.color}
                    fillOpacity={0.13}
                    stroke={group.color}
                    strokeOpacity={0.5}
                    strokeWidth={1.5}
                    strokeDasharray="5 4"
                  />
                );
              }
              if (points.length === 2) {
                const [a, b] = points as [Vec2, Vec2];
                return (
                  <line
                    key={`net-hull-${group.id}`}
                    data-testid={`network-group-hull-${group.id}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={group.color}
                    strokeWidth={60}
                    strokeLinecap="round"
                    strokeOpacity={0.14}
                  />
                );
              }
              return (
                <polygon
                  key={`net-hull-${group.id}`}
                  data-testid={`network-group-hull-${group.id}`}
                  points={buildConvexHullPath(points, 42)}
                  fill={group.color}
                  fillOpacity={0.13}
                  stroke={group.color}
                  strokeOpacity={0.5}
                  strokeWidth={1.5}
                />
              );
            })}

            {/* Expanded Plural System Compound Containers (drawn behind edges so per-member edges cross neatly) */}
            {visibleGraph.visibleEntities.map((entity) => {
              const box = systemBoxes.get(entity.id);
              if (!box) return null;
              const isSelected = entity.id === selectedEntityId && !selectedMemberId;
              const isPerspective = entity.id === visibleGraph.perspectiveEntityId;
              const aff = visibleGraph.affinityByEntityId[entity.id] ?? null;
              const sysMembers = visibleMembersBySystem.get(entity.id) ?? [];

              return (
                <g
                  key={`sys-box-${entity.id}`}
                  data-testid={`network-system-container-${entity.id}`}
                  data-entity-id={entity.id}
                  data-expanded="true"
                >
                  <rect
                    x={box.x}
                    y={box.y}
                    width={box.width}
                    height={box.height}
                    rx={14}
                    fill={`${entity.color}18`}
                    stroke={isPerspective ? '#818cf8' : isSelected ? '#38bdf8' : entity.color}
                    strokeWidth={isPerspective ? 2.8 : 2}
                    strokeDasharray="6 3"
                    className="cursor-grab"
                    onPointerDown={(e) => startDrag(entity.id, e)}
                    onClick={() => onSelectEntity(entity.id, null)}
                  />
                  {/* Container header */}
                  <g
                    transform={`translate(${box.x + 10}, ${box.y + 18})`}
                    className="cursor-pointer"
                    onClick={() => onSelectEntity(entity.id, null)}
                  >
                    <text fontSize="11" fontWeight="700" fill="var(--text-primary)">
                      {entity.name} ({sysMembers.length})
                    </text>
                    <text x={box.width - 42} fontSize="10" fill="#94a3b8" fontFamily="monospace">
                      {isPerspective
                        ? '0'
                        : aff === null
                          ? '∅'
                          : aff > 0
                            ? `+${aff}`
                            : `${aff}`}
                    </text>
                  </g>
                  {/* Collapse button inside container corner */}
                  <g
                    transform={`translate(${box.x + box.width - 18}, ${box.y + 14})`}
                    className="cursor-pointer"
                    data-testid={`toggle-expand-system-${entity.id}`}
                    role="button"
                    aria-label={`Collapse system ${entity.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSystemExpand(entity.id);
                    }}
                  >
                    <circle r={9} fill="#1e293b" stroke="#64748b" strokeWidth={1} />
                    <text y={3.5} textAnchor="middle" fontSize="11" fill="#e2e8f0">
                      −
                    </text>
                  </g>
                </g>
              );
            })}

            {/* Relationship & Polycule Edges */}
            {visibleGraph.visibleEdges.map((ve) => {
              const p1 = nodePositions.get(ve.sourceNodeId);
              const p2 = nodePositions.get(ve.targetNodeId);
              if (!p1 || !p2) return null;

              const relType = ve.edge?.relationshipType ?? null;
              const isNegative =
                relType === 'conflict' || (ve.perspectiveAffinity !== null && ve.perspectiveAffinity < 0);
              const stroke =
                ve.edge?.color ??
                (relType
                  ? REL_TYPE_COLORS[relType]
                  : isNegative
                    ? '#f43f5e'
                    : '#10b981');
              const isDashed =
                isNegative ||
                relType === 'metamour' ||
                relType === 'comet' ||
                ve.isSyntheticAffinityEdge;

              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2;
              const edgeLabel = ve.edge
                ? (ve.edge.label ?? ve.edge.relationshipType)
                : ve.perspectiveAffinity !== null
                  ? ve.perspectiveAffinity > 0
                    ? `+${ve.perspectiveAffinity}`
                    : `${ve.perspectiveAffinity}`
                  : '';

              return (
                <g
                  key={ve.id}
                  data-testid={`network-edge-${ve.id}`}
                  data-source-node={ve.sourceNodeId}
                  data-target-node={ve.targetNodeId}
                  data-source-entity={ve.sourceEntityId}
                  data-target-entity={ve.targetEntityId}
                  data-source-member={ve.sourceMemberId ?? ''}
                  data-target-member={ve.targetMemberId ?? ''}
                  data-synthetic={ve.isSyntheticAffinityEdge ? 'true' : 'false'}
                >
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke={stroke}
                    strokeWidth={ve.isSyntheticAffinityEdge ? 1.6 : 2.4}
                    strokeDasharray={isDashed ? '5 4' : undefined}
                    strokeOpacity={ve.isSyntheticAffinityEdge ? 0.55 : 0.85}
                    markerEnd={ve.edge?.directed ? 'url(#rel-arrow)' : undefined}
                  />
                  {edgeLabel && (
                    <g transform={`translate(${mx}, ${my})`}>
                      <rect
                        x={-26}
                        y={-8}
                        width={52}
                        height={15}
                        rx={4}
                        fill="var(--bg-surface)"
                        fillOpacity={0.9}
                        stroke={stroke}
                        strokeOpacity={0.5}
                        strokeWidth={0.8}
                      />
                      <text
                        y={3}
                        textAnchor="middle"
                        fontSize="9"
                        fill="var(--text-primary)"
                        fontWeight="500"
                      >
                        {edgeLabel.slice(0, 10)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Top-level Entity Nodes (persons + collapsed systems + empty expanded systems) */}
            {visibleGraph.visibleEntities.map((entity) => {
              if (systemBoxes.has(entity.id)) return null;
              const pos = nodePositions.get(entity.id);
              if (!pos) return null;

              const isPerspective = entity.id === visibleGraph.perspectiveEntityId;
              const isSelected = entity.id === selectedEntityId && !selectedMemberId;
              const aff = visibleGraph.affinityByEntityId[entity.id] ?? null;
              const polarity = classifyAffinityPolarity(aff, isPerspective);
              const isIndifferent = visibleGraph.indifferentEntityIds.has(entity.id);
              const sysMembers = membersBySystem.get(entity.id) ?? [];

              const scores = centrality.byNodeId[entity.id];
              const metricScore =
                centralityMetric !== 'none' && scores ? scores[centralityMetric] : 0;
              const normScale = maxMetricScore > 0 ? metricScore / maxMetricScore : 0;
              const baseR = entity.kind === 'system' ? 26 : 21;
              const r = centralityMetric !== 'none' ? baseR + normScale * 14 : baseR;

              const nodeGroups = Array.from(entityGroupIds.get(entity.id) ?? [])
                .filter((gid) => visibleGroupIds.has(gid))
                .map((gid) => groupMap.get(gid))
                .filter((g): g is RelGroup => Boolean(g));

              const borderColor = isPerspective
                ? '#818cf8'
                : polarity === 'negative'
                  ? '#f43f5e'
                  : polarity === 'positive'
                    ? '#10b981'
                    : '#64748b';

              return (
                <g
                  key={entity.id}
                  data-testid={`network-node-${entity.id}`}
                  data-entity-id={entity.id}
                  data-entity-kind={entity.kind}
                  data-perspective={isPerspective ? 'true' : 'false'}
                  data-indifferent={isIndifferent ? 'true' : 'false'}
                  data-affinity={aff === null ? 'null' : String(aff)}
                  data-centrality-score={metricScore.toFixed(4)}
                  transform={`translate(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)})`}
                  className="cursor-pointer"
                  onPointerDown={(e) => startDrag(entity.id, e)}
                  onClick={() => onSelectEntity(entity.id, null)}
                  role="button"
                  tabIndex={0}
                  aria-label={`${entity.name} (${formatAffinityBadge(aff, isPerspective)})`}
                >
                  {/* Centrality Halo */}
                  {centralityMetric !== 'none' && metricScore > 0 && (
                    <circle
                      r={r + 8 + normScale * 10}
                      fill={entity.color}
                      fillOpacity={0.1 + normScale * 0.22}
                      stroke={entity.color}
                      strokeOpacity={0.35}
                      strokeWidth={1}
                    />
                  )}

                  {/* Perspective or Selection Ring */}
                  {(isPerspective || isSelected) && (
                    <circle
                      r={r + 6}
                      fill="none"
                      stroke={isPerspective ? '#818cf8' : '#38bdf8'}
                      strokeWidth={2.5}
                      strokeDasharray={isPerspective ? undefined : '4 2'}
                    />
                  )}

                  {/* Main Node Body */}
                  <circle
                    r={r}
                    fill={isPerspective ? '#1e1b4b' : '#111827'}
                    stroke={borderColor}
                    strokeWidth={isPerspective ? 3 : 2.2}
                    strokeDasharray={isIndifferent ? '4 4' : undefined}
                  />

                  {/* System inner ring */}
                  {entity.kind === 'system' && (
                    <circle
                      r={Math.max(8, r - 5)}
                      fill="none"
                      stroke={entity.color}
                      strokeWidth={1.5}
                      strokeDasharray="3 2"
                    />
                  )}

                  <circle r={5} cy={-6} fill={entity.color} />

                  <text
                    y={8}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fontFamily="monospace"
                    fill={borderColor}
                  >
                    {isPerspective ? '0' : aff === null ? '∅' : aff > 0 ? `+${aff}` : `${aff}`}
                  </text>

                  <text
                    y={r + 15}
                    textAnchor="middle"
                    fontSize="11.5"
                    fontWeight="600"
                    fill="var(--text-primary)"
                  >
                    {entity.name}
                  </text>

                  {/* Expand button for collapsed system with members */}
                  {entity.kind === 'system' && sysMembers.length > 0 && (
                    <g
                      transform={`translate(${r - 2}, ${-r + 2})`}
                      data-testid={`toggle-expand-system-${entity.id}`}
                      role="button"
                      aria-label={`Expand system ${entity.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSystemExpand(entity.id);
                      }}
                    >
                      <circle r={10} fill="#312e81" stroke="#818cf8" strokeWidth={1.2} />
                      <text y={3.5} textAnchor="middle" fontSize="10" fontWeight="700" fill="#e0e7ff">
                        +{sysMembers.length}
                      </text>
                    </g>
                  )}

                  {/* Group badges */}
                  {nodeGroups.length > 0 && (
                    <g transform={`translate(0, ${r + 24})`}>
                      {nodeGroups.slice(0, 5).map((g, idx) => (
                        <circle
                          key={g.id}
                          cx={(idx - (Math.min(nodeGroups.length, 5) - 1) / 2) * 10}
                          cy={0}
                          r={3.5}
                          fill={g.color}
                        />
                      ))}
                    </g>
                  )}
                </g>
              );
            })}

            {/* Expanded System Member Nodes */}
            {visibleGraph.visibleMembers.map((member) => {
              const pos = nodePositions.get(member.id);
              if (!pos) return null;
              const isSelected = member.id === selectedMemberId;
              const scores = centrality.byNodeId[member.id];
              const metricScore =
                centralityMetric !== 'none' && scores ? scores[centralityMetric] : 0;
              const normScale = maxMetricScore > 0 ? metricScore / maxMetricScore : 0;
              const r = centralityMetric !== 'none' ? 16 + normScale * 8 : 16;

              return (
                <g
                  key={member.id}
                  data-testid={`network-member-node-${member.id}`}
                  data-member-id={member.id}
                  data-system-entity-id={member.systemEntityId}
                  data-centrality-score={metricScore.toFixed(4)}
                  transform={`translate(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)})`}
                  className="cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEntity(member.systemEntityId, member.id);
                  }}
                >
                  {centralityMetric !== 'none' && metricScore > 0 && (
                    <circle
                      r={r + 6 + normScale * 6}
                      fill={member.color}
                      fillOpacity={0.14 + normScale * 0.2}
                    />
                  )}
                  <circle
                    r={r}
                    fill="#0f172a"
                    stroke={isSelected ? '#38bdf8' : member.color}
                    strokeWidth={isSelected ? 2.8 : 2}
                  />
                  <circle r={4} cy={-3} fill={member.color} />
                  <text
                    y={r + 12}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="600"
                    fill="var(--text-primary)"
                  >
                    {member.name}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Centrality Inspector Side Panel */}
        {showCentralityPanel && (
          <aside
            data-testid="centrality-inspector-panel"
            className="flex w-64 shrink-0 flex-col border-l overflow-y-auto p-3 space-y-3 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold">
                <Activity className="h-3.5 w-3.5" style={{ color: 'var(--success)' }} />
                <span>Centrality Inspector</span>
              </div>
              <button
                type="button"
                onClick={() => setShowCentralityPanel(false)}
                className="text-[10px] opacity-70 hover:opacity-100"
                aria-label="Hide centrality inspector"
              >
                Hide
              </button>
            </div>

            <div
              className="grid grid-cols-3 gap-1 rounded-lg border p-2 text-center text-[10px]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div>
                <div className="font-mono text-xs font-bold">{centrality.nodeCount}</div>
                <div style={{ color: 'var(--text-muted)' }}>Nodes</div>
              </div>
              <div>
                <div className="font-mono text-xs font-bold">{centrality.edgeCount}</div>
                <div style={{ color: 'var(--text-muted)' }}>Edges</div>
              </div>
              <div>
                <div className="font-mono text-xs font-bold">{centrality.connectedComponents}</div>
                <div style={{ color: 'var(--text-muted)' }}>Comp.</div>
              </div>
            </div>

            {/* Ranked Nodes List */}
            <div className="space-y-1.5">
              <div className="font-semibold text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Ranked by{' '}
                {centralityMetric === 'none' ? 'Degree' : METRIC_LABELS[centralityMetric]}
              </div>
              {activeRanking.length === 0 ? (
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No visible nodes
                </div>
              ) : (
                <div className="space-y-1">
                  {activeRanking.map((entry, idx) => {
                    const meta = nodeNameMap.get(entry.nodeId);
                    const pct = maxMetricScore > 0 ? (entry.score / maxMetricScore) * 100 : 0;
                    const isFocused = entry.nodeId === inspectedNodeId;
                    return (
                      <button
                        key={entry.nodeId}
                        type="button"
                        data-testid={`centrality-rank-${entry.nodeId}`}
                        onClick={() => {
                          if (meta) onSelectEntity(meta.entityId, meta.memberId);
                        }}
                        className="w-full rounded-lg border p-1.5 text-left transition hover:opacity-90"
                        style={{
                          backgroundColor: isFocused ? 'var(--bg-elevated)' : 'transparent',
                          borderColor: isFocused ? 'var(--accent)' : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate font-medium">
                            {idx + 1}. {meta?.label ?? entry.nodeId}
                          </span>
                          <span className="font-mono text-[11px] font-semibold">
                            {entry.score.toFixed(4)}
                          </span>
                        </div>
                        {meta?.sublabel && (
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {meta.sublabel}
                          </div>
                        )}
                        <div className="mt-1 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(entry.score > 0 ? 4 : 0, Math.min(100, pct))}%`,
                              backgroundColor: 'var(--accent)',
                            }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Selected Node Full Metrics */}
            {inspectedScores && (
              <div
                data-testid="selected-node-centrality"
                className="rounded-lg border p-2.5 space-y-1.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-1 font-semibold">
                  {expandedSystemIds.has(inspectedScores.nodeId) ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                  <span className="truncate">
                    {nodeNameMap.get(inspectedScores.nodeId)?.label ?? inspectedScores.nodeId}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Degree:</span>
                  <span className="text-right font-mono">
                    {inspectedScores.degree.toFixed(4)} ({inspectedScores.rawDegree})
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>Betweenness:</span>
                  <span className="text-right font-mono">
                    {inspectedScores.betweenness.toFixed(4)}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>Closeness:</span>
                  <span className="text-right font-mono">
                    {inspectedScores.closeness.toFixed(4)}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>Eigenvector:</span>
                  <span className="text-right font-mono">
                    {inspectedScores.eigenvector.toFixed(4)}
                  </span>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
