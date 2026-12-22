export type RelEntityKind = 'system' | 'person';

export type RelRelationshipType =
  | 'partner'
  | 'nesting'
  | 'qpr'
  | 'polycule'
  | 'metamour'
  | 'comet'
  | 'family'
  | 'friend'
  | 'work'
  | 'conflict'
  | 'custom';

export const REL_RELATIONSHIP_TYPES: readonly RelRelationshipType[] = [
  'partner',
  'nesting',
  'qpr',
  'polycule',
  'metamour',
  'comet',
  'family',
  'friend',
  'work',
  'conflict',
  'custom',
] as const;

export interface RelEntity {
  id: string;
  kind: RelEntityKind;
  name: string;
  /**
   * Affinity scale relative to Self:
   * - 0: Self (owner's system)
   * - +1, +2, ...: Cared about (+1 closest, increasing toward indifference)
   * - -1, -2, ...: Disliked (-1 most disliked, decreasing toward indifference)
   * - null: Unlabeled / indifference
   */
  affinityLevel: number | null;
  pronouns: string | null;
  description: string | null;
  notes: string | null;
  color: string;
  avatarUrl: string | null;
  isSelf: boolean;
  didSyncEnabled: boolean;
  /** Dedicated enclosed Mind Space layer ID (auto-provisioned for every system entity) */
  enclosedLayerId: string | null;
  metadata: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RelSystemMember {
  id: string;
  systemEntityId: string;
  name: string;
  affinityLevel: number | null;
  pronouns: string | null;
  role: string | null;
  description: string | null;
  notes: string | null;
  color: string;
  avatarUrl: string | null;
  /** Optional link to did_alters.id when synced from owner's DID module */
  didMemberId: string | null;
  metadata: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RelEdge {
  id: string;
  sourceEntityId: string;
  sourceMemberId: string | null;
  targetEntityId: string;
  targetMemberId: string | null;
  relationshipType: RelRelationshipType;
  label: string | null;
  status: string | null;
  tags: string[];
  notes: string | null;
  directed: boolean;
  /** Affinity of source toward target (same scale; null = indifferent/unlabeled) */
  sourceToTargetAffinity: number | null;
  /** Affinity of target toward source (same scale; null = indifferent/unlabeled) */
  targetToSourceAffinity: number | null;
  color: string | null;
  weight: number;
  metadata: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RelGroup {
  id: string;
  /** Optional label; null or empty string represents an unlabeled cluster */
  label: string | null;
  color: string;
  description: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RelGroupMembership {
  id: string;
  groupId: string;
  entityId: string;
  /** Optional member ID if membership targets a specific alter inside a system */
  memberId: string | null;
  createdAtMs: number;
}

export interface RelGraphSnapshot {
  entities: RelEntity[];
  members: RelSystemMember[];
  edges: RelEdge[];
  groups: RelGroup[];
  memberships: RelGroupMembership[];
}

// ==================== Requests & Responses ====================

export interface CreateRelEntityRequest {
  id?: string;
  kind: RelEntityKind;
  name: string;
  affinityLevel?: number | null;
  pronouns?: string | null;
  description?: string | null;
  notes?: string | null;
  color?: string;
  avatarUrl?: string | null;
  isSelf?: boolean;
  didSyncEnabled?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpdateRelEntityRequest {
  kind?: RelEntityKind;
  name?: string;
  affinityLevel?: number | null;
  pronouns?: string | null;
  description?: string | null;
  notes?: string | null;
  color?: string;
  avatarUrl?: string | null;
  isSelf?: boolean;
  didSyncEnabled?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CreateRelSystemMemberRequest {
  id?: string;
  systemEntityId: string;
  name: string;
  affinityLevel?: number | null;
  pronouns?: string | null;
  role?: string | null;
  description?: string | null;
  notes?: string | null;
  color?: string;
  avatarUrl?: string | null;
  didMemberId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateRelSystemMemberRequest {
  name?: string;
  affinityLevel?: number | null;
  pronouns?: string | null;
  role?: string | null;
  description?: string | null;
  notes?: string | null;
  color?: string;
  avatarUrl?: string | null;
  metadata?: Record<string, unknown>;
}

export interface CreateRelEdgeRequest {
  id?: string;
  sourceEntityId: string;
  sourceMemberId?: string | null;
  targetEntityId: string;
  targetMemberId?: string | null;
  relationshipType?: RelRelationshipType;
  label?: string | null;
  status?: string | null;
  tags?: string[];
  notes?: string | null;
  directed?: boolean;
  sourceToTargetAffinity?: number | null;
  targetToSourceAffinity?: number | null;
  color?: string | null;
  weight?: number;
  metadata?: Record<string, unknown>;
}

export interface UpdateRelEdgeRequest {
  sourceEntityId?: string;
  sourceMemberId?: string | null;
  targetEntityId?: string;
  targetMemberId?: string | null;
  relationshipType?: RelRelationshipType;
  label?: string | null;
  status?: string | null;
  tags?: string[];
  notes?: string | null;
  directed?: boolean;
  sourceToTargetAffinity?: number | null;
  targetToSourceAffinity?: number | null;
  color?: string | null;
  weight?: number;
  metadata?: Record<string, unknown>;
}

export interface CreateRelGroupRequest {
  id?: string;
  label?: string | null;
  color?: string;
  description?: string | null;
}

export interface UpdateRelGroupRequest {
  label?: string | null;
  color?: string;
  description?: string | null;
}

export interface AddRelGroupMembershipRequest {
  groupId: string;
  entityId: string;
  memberId?: string | null;
}

export interface RelDidSyncResult {
  selfEntity: RelEntity;
  members: RelSystemMember[];
  createdCount: number;
  updatedCount: number;
  totalSynced: number;
}

export interface RelExportBundleAdstratica {
  format: 'adstratica-relationships-v1';
  exportedAtMs: number;
  entities: RelEntity[];
  members: RelSystemMember[];
  edges: RelEdge[];
  groups: RelGroup[];
  memberships: RelGroupMembership[];
}

export interface PolyculeExportNode {
  id: string;
  name: string;
  label: string;
  kind: 'system' | 'person' | 'member';
  parent?: string;
  affinityLevel?: number | null;
  pronouns?: string | null;
  role?: string | null;
  description?: string | null;
  notes?: string | null;
  color?: string;
  isSelf?: boolean;
  groups?: string[];
}

export interface PolyculeExportLink {
  id: string;
  source: string;
  target: string;
  sourceEntityId: string;
  sourceMemberId?: string | null;
  targetEntityId: string;
  targetMemberId?: string | null;
  type: RelRelationshipType;
  label?: string | null;
  meaning?: string | null;
  status?: string | null;
  tags?: string[];
  notes?: string | null;
  directed?: boolean;
  sourceToTargetAffinity?: number | null;
  targetToSourceAffinity?: number | null;
  color?: string | null;
}

export interface PolyculeExportBundle {
  format: 'polycules-v1';
  exportedAtMs: number;
  nodes: PolyculeExportNode[];
  links: PolyculeExportLink[];
  groups: Array<{ id: string; label: string | null; color: string; description?: string | null }>;
}

export interface RelImportReport {
  format: 'adstratica-relationships-v1' | 'polycules';
  entitiesImported: number;
  membersImported: number;
  edgesImported: number;
  groupsImported: number;
  membershipsImported: number;
}

// ==================== Centrality Types ====================

export type CentralityMetricKey = 'degree' | 'betweenness' | 'closeness' | 'eigenvector';

export interface CentralityGraphInput {
  nodes: string[];
  edges: Array<{ source: string; target: string }>;
}

export interface NodeCentralityScores {
  nodeId: string;
  rawDegree: number;
  /** Normalized degree centrality in [0, 1]: deg(v) / (n - 1) */
  degree: number;
  /** Exact normalized Brandes betweenness centrality in [0, 1] */
  betweenness: number;
  /** Normalized harmonic closeness centrality in [0, 1] (safe for disconnected graphs) */
  closeness: number;
  /** Wasserman-Faust normalized closeness centrality in [0, 1] (safe for disconnected graphs) */
  wassermanFaustCloseness: number;
  /** L2-normalized eigenvector centrality in [0, 1] via shifted power iteration */
  eigenvector: number;
}

export interface CentralityRankEntry {
  nodeId: string;
  score: number;
}

export interface GraphCentralityResult {
  nodeCount: number;
  edgeCount: number;
  connectedComponents: number;
  eigenvectorConverged: boolean;
  eigenvectorIterations: number;
  byNodeId: Record<string, NodeCentralityScores>;
  rankings: Record<CentralityMetricKey, CentralityRankEntry[]>;
}
