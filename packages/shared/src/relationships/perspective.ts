import type {
  CentralityGraphInput,
  RelEdge,
  RelEntity,
  RelGroupMembership,
  RelSystemMember,
} from '../types/relationships.js';

export type AffinityPolarity = 'self' | 'positive' | 'negative' | 'indifferent';

export function classifyAffinityPolarity(
  affinityLevel: number | null,
  isSelf = false,
): AffinityPolarity {
  if (isSelf || affinityLevel === 0) return 'self';
  if (affinityLevel === null || !Number.isFinite(affinityLevel)) return 'indifferent';
  return affinityLevel > 0 ? 'positive' : 'negative';
}

export function formatAffinityBadge(affinityLevel: number | null, isSelf = false): string {
  if (isSelf || affinityLevel === 0) return '0 (Self)';
  if (affinityLevel === null || !Number.isFinite(affinityLevel)) return '∅ (Indifferent)';
  return affinityLevel > 0 ? `+${affinityLevel}` : `${affinityLevel}`;
}

export interface RingPlacementBucket {
  ringIndex: number; // 0 = center, 1..maxRing = ±k rings, maxRing + 1 = indifferent outer ring
  isIndifferentRing: boolean;
  entities: RelEntity[];
}

/**
 * Organizes entities into concentric ring buckets according to exact dual-polarity rules:
 * - Ring 0 (Center): Self (isSelf === true or affinityLevel === 0)
 * - Ring k (k >= 1): BOTH +k AND -k share the exact same ring k
 * - Outermost Ring: unlabeled (null) indifference objects
 */
export function buildDualPolarityRings(entities: RelEntity[]): {
  selfEntities: RelEntity[];
  maxAffinityRing: number;
  indifferentRingIndex: number;
  rings: RingPlacementBucket[];
} {
  const selfEntities: RelEntity[] = [];
  const byRing = new Map<number, RelEntity[]>();
  const indifferent: RelEntity[] = [];
  let maxAffinityRing = 0;

  for (const entity of entities) {
    if (entity.isSelf || entity.affinityLevel === 0) {
      selfEntities.push(entity);
    } else if (entity.affinityLevel === null || !Number.isFinite(entity.affinityLevel)) {
      indifferent.push(entity);
    } else {
      const k = Math.max(1, Math.round(Math.abs(entity.affinityLevel)));
      if (k > maxAffinityRing) maxAffinityRing = k;
      const list = byRing.get(k);
      if (list) list.push(entity);
      else byRing.set(k, [entity]);
    }
  }

  const indifferentRingIndex = maxAffinityRing + 1;
  const rings: RingPlacementBucket[] = [];

  for (let k = 1; k <= maxAffinityRing; k += 1) {
    const items = byRing.get(k) ?? [];
    // Sort positives first then negatives for clean angular separation on the shared ring
    items.sort((a, b) => {
      const pa = (a.affinityLevel ?? 0) > 0 ? 0 : 1;
      const pb = (b.affinityLevel ?? 0) > 0 ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
    rings.push({
      ringIndex: k,
      isIndifferentRing: false,
      entities: items,
    });
  }

  if (indifferent.length > 0) {
    indifferent.sort((a, b) => a.name.localeCompare(b.name));
    rings.push({
      ringIndex: indifferentRingIndex,
      isIndifferentRing: true,
      entities: indifferent,
    });
  }

  return {
    selfEntities,
    maxAffinityRing,
    indifferentRingIndex,
    rings,
  };
}

/**
 * Picks the strongest non-null affinity (smallest |level|, positive preferred on tie).
 */
function pickStrongerAffinity(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  const absA = Math.abs(a);
  const absB = Math.abs(b);
  if (absA !== absB) return absA < absB ? a : b;
  return a >= b ? a : b;
}

/**
 * Evaluates entity `target`'s affinity from the perspective of `perspectiveEntity`.
 *
 * Rules:
 * - Perspective entity to itself => 0
 * - Explicit directional edge affinity in the (perspective -> target) direction takes precedence
 * - If perspective is Self (`isSelf`), falls back to `target.affinityLevel`
 * - If perspective is another entity and no directional edge affinity is set, returns `null` (indifferent)
 */
export function evaluatePerspectiveAffinity(
  perspectiveEntity: RelEntity,
  targetEntity: RelEntity,
  edges: RelEdge[],
): number | null {
  if (perspectiveEntity.id === targetEntity.id) return 0;

  let edgeAffinity: number | null = null;
  for (const edge of edges) {
    if (edge.sourceEntityId === perspectiveEntity.id && edge.targetEntityId === targetEntity.id) {
      if (edge.sourceToTargetAffinity !== null) {
        edgeAffinity = pickStrongerAffinity(edgeAffinity, edge.sourceToTargetAffinity);
      }
    } else if (
      edge.targetEntityId === perspectiveEntity.id &&
      edge.sourceEntityId === targetEntity.id
    ) {
      if (edge.targetToSourceAffinity !== null) {
        edgeAffinity = pickStrongerAffinity(edgeAffinity, edge.targetToSourceAffinity);
      }
    }
  }

  if (edgeAffinity !== null) return edgeAffinity;
  if (perspectiveEntity.isSelf) return targetEntity.affinityLevel;
  return null;
}

export interface VisibleNetworkEdge {
  id: string;
  /** Graph node ID for centrality & layout (entity ID or member ID when system is expanded) */
  sourceNodeId: string;
  targetNodeId: string;
  sourceEntityId: string;
  sourceMemberId: string | null;
  targetEntityId: string;
  targetMemberId: string | null;
  /** True when synthesized from perspective's non-null affinityLevel with no explicit rel_edge */
  isSyntheticAffinityEdge: boolean;
  /** Effective affinity from active perspective if one endpoint is the perspective entity */
  perspectiveAffinity: number | null;
  edge: RelEdge | null;
}

export interface VisibleNetworkGraph {
  perspectiveEntityId: string | null;
  visibleEntities: RelEntity[];
  visibleMembers: RelSystemMember[];
  /** Affinity of each entity relative to active perspective (0 for perspective, null = indifferent) */
  affinityByEntityId: Record<string, number | null>;
  /** True for entities with unlabeled (null) affinity to active perspective */
  indifferentEntityIds: Set<string>;
  visibleEdges: VisibleNetworkEdge[];
  /** Undirected node/edge projection ready for computeGraphCentrality() */
  centralityInput: CentralityGraphInput;
}

/**
 * Computes the active visible Social Network graph respecting:
 * - Active perspective entity
 * - Indifference semantics (objects with null affinity to active perspective have NO connection to it,
 *   and are completely hidden when `hideIndifferent` is true)
 * - Group isolation (`onlyGroupId`)
 * - Expandable plural system containers (`expandedSystemIds`) for per-member polycule edges
 */
export function buildVisibleNetworkGraph(params: {
  entities: RelEntity[];
  members: RelSystemMember[];
  edges: RelEdge[];
  memberships: RelGroupMembership[];
  perspectiveEntityId: string | null;
  hideIndifferent: boolean;
  onlyGroupId: string | null;
  expandedSystemIds: Set<string>;
}): VisibleNetworkGraph {
  const {
    entities,
    members,
    edges,
    memberships,
    hideIndifferent,
    onlyGroupId,
    expandedSystemIds,
  } = params;

  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const selfEntity = entities.find((e) => e.isSelf) ?? entities[0] ?? null;
  const perspectiveEntity =
    (params.perspectiveEntityId ? entityMap.get(params.perspectiveEntityId) : null) ?? selfEntity;

  // Group isolation filtering
  let groupFilteredEntities = entities;
  let allowedMemberIds: Set<string> | null = null;

  if (onlyGroupId) {
    const groupEntityIds = new Set<string>();
    const groupMemberIds = new Set<string>();
    for (const m of memberships) {
      if (m.groupId !== onlyGroupId) continue;
      groupEntityIds.add(m.entityId);
      if (m.memberId) {
        groupMemberIds.add(m.memberId);
      }
    }
    groupFilteredEntities = entities.filter((e) => groupEntityIds.has(e.id));
    if (groupMemberIds.size > 0) {
      allowedMemberIds = groupMemberIds;
    }
  }

  // Evaluate perspective affinity for all entities
  const affinityByEntityId: Record<string, number | null> = {};
  const indifferentEntityIds = new Set<string>();

  if (perspectiveEntity) {
    for (const entity of entities) {
      const aff = evaluatePerspectiveAffinity(perspectiveEntity, entity, edges);
      affinityByEntityId[entity.id] = aff;
      if (entity.id !== perspectiveEntity.id && aff === null) {
        indifferentEntityIds.add(entity.id);
      }
    }
  }

  // Filter out indifferent entities if hideIndifferent is enabled
  const visibleEntities = groupFilteredEntities.filter((entity) => {
    if (!hideIndifferent || !perspectiveEntity) return true;
    if (entity.id === perspectiveEntity.id) return true;
    return !indifferentEntityIds.has(entity.id);
  });

  const visibleEntityIds = new Set(visibleEntities.map((e) => e.id));

  // Visible members for expanded systems
  const membersBySystem = new Map<string, RelSystemMember[]>();
  for (const m of members) {
    if (!visibleEntityIds.has(m.systemEntityId)) continue;
    if (allowedMemberIds && !allowedMemberIds.has(m.id)) {
      // Keep system members if the whole system entity is in the group
      const wholeSystemInGroup = memberships.some(
        (gm) => gm.groupId === onlyGroupId && gm.entityId === m.systemEntityId && gm.memberId === null,
      );
      if (!wholeSystemInGroup) continue;
    }
    const list = membersBySystem.get(m.systemEntityId);
    if (list) list.push(m);
    else membersBySystem.set(m.systemEntityId, [m]);
  }

  const visibleMembers: RelSystemMember[] = [];
  const expandedSystemsWithMembers = new Set<string>();
  for (const entity of visibleEntities) {
    if (entity.kind === 'system' && expandedSystemIds.has(entity.id)) {
      const sysMembers = membersBySystem.get(entity.id) ?? [];
      if (sysMembers.length > 0) {
        expandedSystemsWithMembers.add(entity.id);
        visibleMembers.push(...sysMembers);
      }
    }
  }
  const visibleMemberIds = new Set(visibleMembers.map((m) => m.id));

  // Resolve graph node ID for an endpoint (member node if system expanded and member visible, else entity node)
  const resolveEndpointNodeId = (entityId: string, memberId: string | null): string => {
    if (memberId && expandedSystemsWithMembers.has(entityId) && visibleMemberIds.has(memberId)) {
      return memberId;
    }
    return entityId;
  };

  const visibleEdges: VisibleNetworkEdge[] = [];
  const entityPairsWithExplicitEdgeToPerspective = new Set<string>();

  for (const edge of edges) {
    if (!visibleEntityIds.has(edge.sourceEntityId) || !visibleEntityIds.has(edge.targetEntityId)) {
      continue;
    }

    const touchesPerspective =
      perspectiveEntity !== null &&
      (edge.sourceEntityId === perspectiveEntity.id || edge.targetEntityId === perspectiveEntity.id);

    let perspectiveAffinity: number | null = null;
    if (touchesPerspective && perspectiveEntity) {
      const otherId =
        edge.sourceEntityId === perspectiveEntity.id ? edge.targetEntityId : edge.sourceEntityId;
      perspectiveAffinity = affinityByEntityId[otherId] ?? null;

      // Strict indifference rule: objects with null affinity to the active perspective object
      // have NO connection to that perspective object.
      if (perspectiveAffinity === null) {
        continue;
      }
      entityPairsWithExplicitEdgeToPerspective.add(otherId);
    }

    const sourceNodeId = resolveEndpointNodeId(edge.sourceEntityId, edge.sourceMemberId);
    const targetNodeId = resolveEndpointNodeId(edge.targetEntityId, edge.targetMemberId);
    if (sourceNodeId === targetNodeId) continue;

    visibleEdges.push({
      id: edge.id,
      sourceNodeId,
      targetNodeId,
      sourceEntityId: edge.sourceEntityId,
      sourceMemberId: edge.sourceMemberId,
      targetEntityId: edge.targetEntityId,
      targetMemberId: edge.targetMemberId,
      isSyntheticAffinityEdge: false,
      perspectiveAffinity,
      edge,
    });
  }

  // Synthesize affinity connections from active perspective to entities with non-null affinity
  // that don't already have an explicit relationship edge to the perspective object.
  if (perspectiveEntity && visibleEntityIds.has(perspectiveEntity.id)) {
    for (const entity of visibleEntities) {
      if (entity.id === perspectiveEntity.id) continue;
      if (entityPairsWithExplicitEdgeToPerspective.has(entity.id)) continue;
      const aff = affinityByEntityId[entity.id] ?? null;
      if (aff === null) continue; // Indifferent => NO connection to perspective object!

      visibleEdges.push({
        id: `affinity:${perspectiveEntity.id}:${entity.id}`,
        sourceNodeId: perspectiveEntity.id,
        targetNodeId: entity.id,
        sourceEntityId: perspectiveEntity.id,
        sourceMemberId: null,
        targetEntityId: entity.id,
        targetMemberId: null,
        isSyntheticAffinityEdge: true,
        perspectiveAffinity: aff,
        edge: null,
      });
    }
  }

  // Build active visible graph node set for centrality computation
  const centralityNodeIds: string[] = [];
  for (const entity of visibleEntities) {
    if (expandedSystemsWithMembers.has(entity.id)) {
      const sysMembers = membersBySystem.get(entity.id) ?? [];
      for (const m of sysMembers) {
        centralityNodeIds.push(m.id);
      }
      // Keep the system node itself if any edge attaches at the whole-system level
      const hasWholeSystemEdge = visibleEdges.some(
        (e) => e.sourceNodeId === entity.id || e.targetNodeId === entity.id,
      );
      if (hasWholeSystemEdge) {
        centralityNodeIds.push(entity.id);
      }
    } else {
      centralityNodeIds.push(entity.id);
    }
  }

  return {
    perspectiveEntityId: perspectiveEntity?.id ?? null,
    visibleEntities,
    visibleMembers,
    affinityByEntityId,
    indifferentEntityIds,
    visibleEdges,
    centralityInput: {
      nodes: centralityNodeIds,
      edges: visibleEdges.map((e) => ({ source: e.sourceNodeId, target: e.targetNodeId })),
    },
  };
}
