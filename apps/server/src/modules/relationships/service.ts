import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  REL_RELATIONSHIP_TYPES,
  type AddRelGroupMembershipRequest,
  type CreateRelEdgeRequest,
  type CreateRelEntityRequest,
  type CreateRelGroupRequest,
  type CreateRelSystemMemberRequest,
  type PolyculeExportBundle,
  type PolyculeExportLink,
  type PolyculeExportNode,
  type RelDidSyncResult,
  type RelEdge,
  type RelEntity,
  type RelEntityKind,
  type RelExportBundleAdstratica,
  type RelGraphSnapshot,
  type RelGroup,
  type RelGroupMembership,
  type RelImportReport,
  type RelRelationshipType,
  type RelSystemMember,
  type UpdateRelEdgeRequest,
  type UpdateRelEntityRequest,
  type UpdateRelGroupRequest,
  type UpdateRelSystemMemberRequest,
} from '@adstratica/shared';
import type { VaultService } from '../../vault/syncService.js';
import { DidRepository, normalizeColor, runInTransaction } from '../did/repository.js';
import { MindspaceService } from '../mindspace/service.js';

export class RelationshipsError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = 'RelationshipsError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface EntityRow {
  id: string;
  kind: RelEntityKind;
  name: string;
  affinity_level: number | null;
  pronouns: string | null;
  description: string | null;
  notes: string | null;
  color: string;
  avatar_url: string | null;
  is_self: number;
  did_sync_enabled: number;
  enclosed_layer_id: string | null;
  metadata_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface MemberRow {
  id: string;
  system_entity_id: string;
  name: string;
  affinity_level: number | null;
  pronouns: string | null;
  role: string | null;
  description: string | null;
  notes: string | null;
  color: string;
  avatar_url: string | null;
  did_member_id: string | null;
  metadata_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface EdgeRow {
  id: string;
  source_entity_id: string;
  source_member_id: string | null;
  target_entity_id: string;
  target_member_id: string | null;
  relationship_type: string;
  label: string | null;
  status: string | null;
  tags_json: string;
  notes: string | null;
  directed: number;
  source_to_target_affinity: number | null;
  target_to_source_affinity: number | null;
  color: string | null;
  weight: number;
  metadata_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface GroupRow {
  id: string;
  label: string | null;
  color: string;
  description: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface MembershipRow {
  id: string;
  group_id: string;
  entity_id: string;
  member_id: string | null;
  created_at_ms: number;
}

const VALID_REL_TYPE_SET = new Set<string>(REL_RELATIONSHIP_TYPES);

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function dedupeStrings(items: string[] | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function normalizeRelationshipType(raw: string | null | undefined): RelRelationshipType {
  if (!raw) return 'partner';
  const lowered = raw.trim().toLowerCase();
  if (VALID_REL_TYPE_SET.has(lowered)) {
    return lowered as RelRelationshipType;
  }
  if (lowered.includes('nest')) return 'nesting';
  if (lowered.includes('qpr') || lowered.includes('queerplatonic')) return 'qpr';
  if (lowered.includes('meta')) return 'metamour';
  if (lowered.includes('comet')) return 'comet';
  if (lowered.includes('poly')) return 'polycule';
  if (lowered.includes('fam')) return 'family';
  if (lowered.includes('friend')) return 'friend';
  if (lowered.includes('work') || lowered.includes('colleague')) return 'work';
  if (lowered.includes('conflict') || lowered.includes('enemy') || lowered.includes('dislike')) {
    return 'conflict';
  }
  if (lowered.includes('partner') || lowered.includes('romantic') || lowered.includes('dating')) {
    return 'partner';
  }
  return 'custom';
}

function normalizeAffinityInput(
  value: number | null | undefined,
  opts: { allowZero: boolean; fieldName?: string },
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new RelationshipsError(
      400,
      `${opts.fieldName ?? 'affinityLevel'} must be an integer or null`,
      'VALIDATION_ERROR',
    );
  }
  if (value === 0 && !opts.allowZero) {
    throw new RelationshipsError(
      400,
      `${opts.fieldName ?? 'affinityLevel'} 0 is reserved for the Self system`,
      'VALIDATION_ERROR',
    );
  }
  return value;
}

function normalizeOptionalLabel(label: string | null | undefined): string | null {
  if (label === undefined || label === null) return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapEntityRow(row: EntityRow): RelEntity {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    affinityLevel: row.affinity_level === null ? null : Number(row.affinity_level),
    pronouns: row.pronouns,
    description: row.description,
    notes: row.notes,
    color: row.color,
    avatarUrl: row.avatar_url,
    isSelf: Boolean(row.is_self),
    didSyncEnabled: Boolean(row.did_sync_enabled),
    enclosedLayerId: row.enclosed_layer_id,
    metadata: parseJsonRecord(row.metadata_json),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapMemberRow(row: MemberRow): RelSystemMember {
  return {
    id: row.id,
    systemEntityId: row.system_entity_id,
    name: row.name,
    affinityLevel: row.affinity_level === null ? null : Number(row.affinity_level),
    pronouns: row.pronouns,
    role: row.role,
    description: row.description,
    notes: row.notes,
    color: row.color,
    avatarUrl: row.avatar_url,
    didMemberId: row.did_member_id,
    metadata: parseJsonRecord(row.metadata_json),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapEdgeRow(row: EdgeRow): RelEdge {
  return {
    id: row.id,
    sourceEntityId: row.source_entity_id,
    sourceMemberId: row.source_member_id,
    targetEntityId: row.target_entity_id,
    targetMemberId: row.target_member_id,
    relationshipType: normalizeRelationshipType(row.relationship_type),
    label: row.label,
    status: row.status,
    tags: parseStringArray(row.tags_json),
    notes: row.notes,
    directed: Boolean(row.directed),
    sourceToTargetAffinity:
      row.source_to_target_affinity === null ? null : Number(row.source_to_target_affinity),
    targetToSourceAffinity:
      row.target_to_source_affinity === null ? null : Number(row.target_to_source_affinity),
    color: row.color,
    weight: Number(row.weight),
    metadata: parseJsonRecord(row.metadata_json),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapGroupRow(row: GroupRow): RelGroup {
  return {
    id: row.id,
    label: row.label,
    color: row.color,
    description: row.description,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapMembershipRow(row: MembershipRow): RelGroupMembership {
  return {
    id: row.id,
    groupId: row.group_id,
    entityId: row.entity_id,
    memberId: row.member_id,
    createdAtMs: Number(row.created_at_ms),
  };
}

export class RelationshipsService {
  private readonly db: DatabaseSync;
  private readonly mindspaceService: MindspaceService;
  private readonly didRepo: DidRepository;

  constructor(db: DatabaseSync, vaultService: VaultService) {
    this.db = db;
    this.mindspaceService = new MindspaceService(db, vaultService);
    this.didRepo = new DidRepository(db);
  }

  private async provisionEnclosedLayer(systemName: string): Promise<string> {
    const layer = await this.mindspaceService.createLayer({
      name: `${systemName} — Mind Space`,
      folderPath: 'Relationships/Systems',
      parentLayerId: null,
    });
    return layer.id;
  }

  // ==================== Graph Snapshot & Self / DID Sync ====================

  async getGraph(opts?: { ensureSelf?: boolean }): Promise<RelGraphSnapshot> {
    if (opts?.ensureSelf) {
      await this.ensureSelfSystem({ syncDid: false });
    }
    return {
      entities: this.listEntities(),
      members: this.listMembers(),
      edges: this.listEdges(),
      groups: this.listGroups(),
      memberships: this.listMemberships(),
    };
  }

  getSelfEntity(): RelEntity | null {
    const row = this.db
      .prepare(`SELECT * FROM rel_entities WHERE is_self = 1 LIMIT 1`)
      .get() as unknown as EntityRow | undefined;
    return row ? mapEntityRow(row) : null;
  }

  async ensureSelfSystem(opts?: { syncDid?: boolean; name?: string }): Promise<RelEntity> {
    let self = this.getSelfEntity();
    if (!self) {
      self = await this.createEntity({
        kind: 'system',
        name: opts?.name?.trim() || 'Self System',
        affinityLevel: 0,
        isSelf: true,
        didSyncEnabled: true,
        color: '#6366f1',
        description: 'Owner system (Level 0 center)',
      });
    } else if (!self.enclosedLayerId || !this.mindspaceService.getLayer(self.enclosedLayerId)) {
      const layerId = await this.provisionEnclosedLayer(self.name);
      this.db
        .prepare(`UPDATE rel_entities SET enclosed_layer_id = ?, updated_at_ms = ? WHERE id = ?`)
        .run(layerId, Date.now(), self.id);
      self = this.getEntity(self.id)!;
    }

    if (opts?.syncDid) {
      const sync = await this.syncSelfFromDid();
      return sync.selfEntity;
    }
    return self;
  }

  async syncSelfFromDid(): Promise<RelDidSyncResult> {
    const self = await this.ensureSelfSystem({ syncDid: false });
    if (!self.didSyncEnabled) {
      this.db
        .prepare(`UPDATE rel_entities SET did_sync_enabled = 1, updated_at_ms = ? WHERE id = ?`)
        .run(Date.now(), self.id);
    }

    const alters = this.didRepo.listAlters({ includeArchived: false });
    let createdCount = 0;
    let updatedCount = 0;
    const now = Date.now();

    runInTransaction(this.db, () => {
      const findStmt = this.db.prepare(
        `SELECT * FROM rel_system_members WHERE system_entity_id = ? AND did_member_id = ?`,
      );
      const insertStmt = this.db.prepare(
        `INSERT INTO rel_system_members (
           id, system_entity_id, name, affinity_level, pronouns, role, description,
           notes, color, avatar_url, did_member_id, metadata_json, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const updateStmt = this.db.prepare(
        `UPDATE rel_system_members
         SET name = ?, pronouns = ?, role = ?, description = ?, color = ?, avatar_url = ?, updated_at_ms = ?
         WHERE id = ?`,
      );

      for (const alter of alters) {
        const existing = findStmt.get(self.id, alter.id) as unknown as MemberRow | undefined;
        if (existing) {
          updateStmt.run(
            alter.name,
            alter.pronouns ?? null,
            alter.role ?? null,
            alter.description ?? null,
            normalizeColor(alter.color, '#818cf8'),
            alter.avatarUrl ?? null,
            now,
            existing.id,
          );
          updatedCount += 1;
        } else {
          const memberId = `rel_mem_${crypto.randomUUID().slice(0, 12)}`;
          insertStmt.run(
            memberId,
            self.id,
            alter.name,
            null,
            alter.pronouns ?? null,
            alter.role ?? null,
            alter.description ?? null,
            null,
            normalizeColor(alter.color, '#818cf8'),
            alter.avatarUrl ?? null,
            alter.id,
            JSON.stringify({ syncedFromDid: true }),
            now,
            now,
          );
          createdCount += 1;
        }
      }
    });

    const refreshedSelf = this.getEntity(self.id)!;
    const members = this.listMembers(self.id);
    return {
      selfEntity: refreshedSelf,
      members,
      createdCount,
      updatedCount,
      totalSynced: alters.length,
    };
  }

  async ensureEnclosedMindspaceLayer(
    entityId: string,
  ): Promise<{ entity: RelEntity; layerId: string }> {
    const entity = this.getEntity(entityId);
    if (!entity) {
      throw new RelationshipsError(404, `Entity not found: ${entityId}`, 'NOT_FOUND');
    }
    if (entity.kind !== 'system') {
      throw new RelationshipsError(
        400,
        'Enclosed Mind Space layers are only available for system entities',
        'INVALID_ENTITY_KIND',
      );
    }

    if (entity.enclosedLayerId && this.mindspaceService.getLayer(entity.enclosedLayerId)) {
      return { entity, layerId: entity.enclosedLayerId };
    }

    const layerId = await this.provisionEnclosedLayer(entity.name);
    this.db
      .prepare(`UPDATE rel_entities SET enclosed_layer_id = ?, updated_at_ms = ? WHERE id = ?`)
      .run(layerId, Date.now(), entity.id);
    return { entity: this.getEntity(entity.id)!, layerId };
  }

  // ==================== Entities ====================

  listEntities(): RelEntity[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM rel_entities
         ORDER BY is_self DESC, name COLLATE NOCASE ASC, created_at_ms ASC`,
      )
      .all() as unknown as EntityRow[];
    return rows.map(mapEntityRow);
  }

  getEntity(id: string): RelEntity | null {
    const row = this.db
      .prepare(`SELECT * FROM rel_entities WHERE id = ?`)
      .get(id) as unknown as EntityRow | undefined;
    return row ? mapEntityRow(row) : null;
  }

  private prepareCreateEntity(input: CreateRelEntityRequest): {
    id: string;
    kind: RelEntityKind;
    name: string;
    affinityLevel: number | null;
    color: string;
    isSelf: boolean;
  } {
    const name = input.name.trim();
    if (!name) {
      throw new RelationshipsError(400, 'Entity name is required', 'VALIDATION_ERROR');
    }
    const isSelf = Boolean(input.isSelf);
    const kind: RelEntityKind = isSelf ? 'system' : input.kind;
    if (kind !== 'system' && kind !== 'person') {
      throw new RelationshipsError(400, `Invalid entity kind: ${String(kind)}`, 'VALIDATION_ERROR');
    }

    const affinityLevel = isSelf
      ? 0
      : normalizeAffinityInput(input.affinityLevel, { allowZero: false });

    const id = input.id?.trim() || `rel_ent_${crypto.randomUUID().slice(0, 12)}`;
    const color = normalizeColor(input.color, kind === 'system' ? '#6366f1' : '#38bdf8');
    return { id, kind, name, affinityLevel, color, isSelf };
  }

  private insertEntityInTx(
    prepared: {
      id: string;
      kind: RelEntityKind;
      name: string;
      affinityLevel: number | null;
      color: string;
      isSelf: boolean;
    },
    input: CreateRelEntityRequest,
    enclosedLayerId: string | null,
  ): RelEntity {
    const now = Date.now();
    try {
      if (prepared.isSelf) {
        // Ensure only a single self entity exists and clear reserved level 0 on previous self
        this.db
          .prepare(
            `UPDATE rel_entities
             SET is_self = 0,
                 affinity_level = CASE WHEN affinity_level = 0 THEN NULL ELSE affinity_level END,
                 updated_at_ms = ?
             WHERE is_self = 1`,
          )
          .run(now);
      }
      this.db
        .prepare(
          `INSERT INTO rel_entities (
             id, kind, name, affinity_level, pronouns, description, notes, color,
             avatar_url, is_self, did_sync_enabled, enclosed_layer_id, metadata_json,
             created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          prepared.id,
          prepared.kind,
          prepared.name,
          prepared.affinityLevel,
          input.pronouns ?? null,
          input.description ?? null,
          input.notes ?? null,
          prepared.color,
          input.avatarUrl ?? null,
          prepared.isSelf ? 1 : 0,
          input.didSyncEnabled ? 1 : 0,
          enclosedLayerId,
          JSON.stringify(input.metadata ?? {}),
          now,
          now,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new RelationshipsError(409, `Entity already exists: ${prepared.id}`, 'ALREADY_EXISTS');
      }
      throw err;
    }

    return this.getEntity(prepared.id)!;
  }

  private prepareUpdateEntity(
    id: string,
    patch: UpdateRelEntityRequest,
  ): {
    existing: RelEntity;
    nextIsSelf: boolean;
    nextKind: RelEntityKind;
    nextName: string;
    nextAffinityLevel: number | null;
    existingValidLayerId: string | null;
    needsNewLayer: boolean;
  } {
    const existing = this.getEntity(id);
    if (!existing) {
      throw new RelationshipsError(404, `Entity not found: ${id}`, 'NOT_FOUND');
    }

    const nextIsSelf = patch.isSelf !== undefined ? Boolean(patch.isSelf) : existing.isSelf;
    const nextKind: RelEntityKind = nextIsSelf
      ? 'system'
      : patch.kind !== undefined
        ? patch.kind
        : existing.kind;
    if (nextKind !== 'system' && nextKind !== 'person') {
      throw new RelationshipsError(400, `Invalid entity kind: ${String(nextKind)}`, 'VALIDATION_ERROR');
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) {
      throw new RelationshipsError(400, 'Entity name cannot be empty', 'VALIDATION_ERROR');
    }

    const nextAffinityLevel = nextIsSelf
      ? 0
      : patch.affinityLevel !== undefined
        ? normalizeAffinityInput(patch.affinityLevel, { allowZero: false })
        : existing.affinityLevel === 0
          ? null
          : existing.affinityLevel;

    const existingValidLayerId =
      existing.enclosedLayerId && this.mindspaceService.getLayer(existing.enclosedLayerId)
        ? existing.enclosedLayerId
        : null;
    const needsNewLayer = nextKind === 'system' && !existingValidLayerId;

    return {
      existing,
      nextIsSelf,
      nextKind,
      nextName,
      nextAffinityLevel,
      existingValidLayerId,
      needsNewLayer,
    };
  }

  private updateEntityInTx(
    id: string,
    prepared: {
      existing: RelEntity;
      nextIsSelf: boolean;
      nextKind: RelEntityKind;
      nextName: string;
      nextAffinityLevel: number | null;
    },
    nextEnclosedLayerId: string | null,
    patch: UpdateRelEntityRequest,
  ): RelEntity {
    const now = Date.now();
    if (prepared.nextIsSelf && !prepared.existing.isSelf) {
      this.db
        .prepare(
          `UPDATE rel_entities
           SET is_self = 0,
               affinity_level = CASE WHEN affinity_level = 0 THEN NULL ELSE affinity_level END,
               updated_at_ms = ?
           WHERE is_self = 1 AND id != ?`,
        )
        .run(now, id);
    }

    this.db
      .prepare(
        `UPDATE rel_entities
         SET kind = ?, name = ?, affinity_level = ?, pronouns = ?, description = ?,
             notes = ?, color = ?, avatar_url = ?, is_self = ?, did_sync_enabled = ?,
             enclosed_layer_id = ?, metadata_json = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        prepared.nextKind,
        prepared.nextName,
        prepared.nextAffinityLevel,
        patch.pronouns !== undefined ? patch.pronouns : prepared.existing.pronouns,
        patch.description !== undefined ? patch.description : prepared.existing.description,
        patch.notes !== undefined ? patch.notes : prepared.existing.notes,
        patch.color !== undefined
          ? normalizeColor(patch.color, prepared.existing.color)
          : prepared.existing.color,
        patch.avatarUrl !== undefined ? patch.avatarUrl : prepared.existing.avatarUrl,
        prepared.nextIsSelf ? 1 : 0,
        patch.didSyncEnabled !== undefined
          ? patch.didSyncEnabled
            ? 1
            : 0
          : prepared.existing.didSyncEnabled
            ? 1
            : 0,
        nextEnclosedLayerId,
        JSON.stringify(patch.metadata !== undefined ? patch.metadata : prepared.existing.metadata),
        now,
        id,
      );

    return this.getEntity(id)!;
  }

  async createEntity(input: CreateRelEntityRequest): Promise<RelEntity> {
    const prepared = this.prepareCreateEntity(input);
    const enclosedLayerId =
      prepared.kind === 'system' ? await this.provisionEnclosedLayer(prepared.name) : null;

    try {
      return runInTransaction(this.db, () =>
        this.insertEntityInTx(prepared, input, enclosedLayerId),
      );
    } catch (err) {
      if (enclosedLayerId) {
        await this.mindspaceService.deleteLayer(enclosedLayerId).catch(() => {});
      }
      throw err;
    }
  }

  async updateEntity(id: string, patch: UpdateRelEntityRequest): Promise<RelEntity> {
    const prepared = this.prepareUpdateEntity(id, patch);
    let newlyProvisionedLayerId: string | null = null;
    let nextEnclosedLayerId: string | null = null;
    if (prepared.nextKind === 'system') {
      if (prepared.existingValidLayerId) {
        nextEnclosedLayerId = prepared.existingValidLayerId;
      } else {
        newlyProvisionedLayerId = await this.provisionEnclosedLayer(prepared.nextName);
        nextEnclosedLayerId = newlyProvisionedLayerId;
      }
    }

    let updated: RelEntity;
    try {
      updated = runInTransaction(this.db, () =>
        this.updateEntityInTx(id, prepared, nextEnclosedLayerId, patch),
      );
    } catch (err) {
      if (newlyProvisionedLayerId) {
        await this.mindspaceService.deleteLayer(newlyProvisionedLayerId).catch(() => {});
      }
      throw err;
    }

    if (
      nextEnclosedLayerId &&
      patch.name !== undefined &&
      patch.name.trim() !== prepared.existing.name
    ) {
      try {
        this.mindspaceService.updateLayer(nextEnclosedLayerId, {
          name: `${prepared.nextName} — Mind Space`,
        });
      } catch {
        // Non-fatal if layer was removed externally
      }
    }

    return updated;
  }

  deleteEntity(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM rel_entities WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== System Members ====================

  listMembers(systemEntityId?: string): RelSystemMember[] {
    const rows = systemEntityId
      ? (this.db
          .prepare(
            `SELECT * FROM rel_system_members
             WHERE system_entity_id = ?
             ORDER BY name COLLATE NOCASE ASC, created_at_ms ASC`,
          )
          .all(systemEntityId) as unknown as MemberRow[])
      : (this.db
          .prepare(
            `SELECT * FROM rel_system_members
             ORDER BY system_entity_id ASC, name COLLATE NOCASE ASC, created_at_ms ASC`,
          )
          .all() as unknown as MemberRow[]);
    return rows.map(mapMemberRow);
  }

  getMember(id: string): RelSystemMember | null {
    const row = this.db
      .prepare(`SELECT * FROM rel_system_members WHERE id = ?`)
      .get(id) as unknown as MemberRow | undefined;
    return row ? mapMemberRow(row) : null;
  }

  createMember(input: CreateRelSystemMemberRequest): RelSystemMember {
    const name = input.name.trim();
    if (!name) {
      throw new RelationshipsError(400, 'System member name is required', 'VALIDATION_ERROR');
    }
    const system = this.getEntity(input.systemEntityId);
    if (!system) {
      throw new RelationshipsError(
        404,
        `System entity not found: ${input.systemEntityId}`,
        'NOT_FOUND',
      );
    }
    if (system.kind !== 'system') {
      throw new RelationshipsError(
        400,
        `Entity ${system.name} is not a system and cannot contain system members`,
        'INVALID_ENTITY_KIND',
      );
    }

    const affinityLevel = normalizeAffinityInput(input.affinityLevel, {
      allowZero: system.isSelf,
    });
    const id = input.id?.trim() || `rel_mem_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();

    try {
      this.db
        .prepare(
          `INSERT INTO rel_system_members (
             id, system_entity_id, name, affinity_level, pronouns, role, description,
             notes, color, avatar_url, did_member_id, metadata_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.systemEntityId,
          name,
          affinityLevel,
          input.pronouns ?? null,
          input.role ?? null,
          input.description ?? null,
          input.notes ?? null,
          normalizeColor(input.color, '#818cf8'),
          input.avatarUrl ?? null,
          input.didMemberId ?? null,
          JSON.stringify(input.metadata ?? {}),
          now,
          now,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new RelationshipsError(409, `Member already exists: ${id}`, 'ALREADY_EXISTS');
      }
      throw err;
    }

    return this.getMember(id)!;
  }

  updateMember(id: string, patch: UpdateRelSystemMemberRequest): RelSystemMember {
    const existing = this.getMember(id);
    if (!existing) {
      throw new RelationshipsError(404, `System member not found: ${id}`, 'NOT_FOUND');
    }
    const system = this.getEntity(existing.systemEntityId);
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) {
      throw new RelationshipsError(400, 'System member name cannot be empty', 'VALIDATION_ERROR');
    }
    const nextAffinityLevel =
      patch.affinityLevel !== undefined
        ? normalizeAffinityInput(patch.affinityLevel, { allowZero: Boolean(system?.isSelf) })
        : existing.affinityLevel;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE rel_system_members
         SET name = ?, affinity_level = ?, pronouns = ?, role = ?, description = ?,
             notes = ?, color = ?, avatar_url = ?, metadata_json = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextAffinityLevel,
        patch.pronouns !== undefined ? patch.pronouns : existing.pronouns,
        patch.role !== undefined ? patch.role : existing.role,
        patch.description !== undefined ? patch.description : existing.description,
        patch.notes !== undefined ? patch.notes : existing.notes,
        patch.color !== undefined ? normalizeColor(patch.color, existing.color) : existing.color,
        patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
        JSON.stringify(patch.metadata !== undefined ? patch.metadata : existing.metadata),
        now,
        id,
      );

    return this.getMember(id)!;
  }

  deleteMember(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM rel_system_members WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== Edges (Polycule & Close Relationships) ====================

  private validateEdgeEndpoints(
    sourceEntityId: string,
    sourceMemberId: string | null,
    targetEntityId: string,
    targetMemberId: string | null,
  ): void {
    const sourceEntity = this.getEntity(sourceEntityId);
    if (!sourceEntity) {
      throw new RelationshipsError(404, `Source entity not found: ${sourceEntityId}`, 'NOT_FOUND');
    }
    const targetEntity = this.getEntity(targetEntityId);
    if (!targetEntity) {
      throw new RelationshipsError(404, `Target entity not found: ${targetEntityId}`, 'NOT_FOUND');
    }

    if (sourceMemberId) {
      const m = this.getMember(sourceMemberId);
      if (!m || m.systemEntityId !== sourceEntityId) {
        throw new RelationshipsError(
          400,
          `Source member ${sourceMemberId} does not belong to entity ${sourceEntityId}`,
          'VALIDATION_ERROR',
        );
      }
    }
    if (targetMemberId) {
      const m = this.getMember(targetMemberId);
      if (!m || m.systemEntityId !== targetEntityId) {
        throw new RelationshipsError(
          400,
          `Target member ${targetMemberId} does not belong to entity ${targetEntityId}`,
          'VALIDATION_ERROR',
        );
      }
    }

    if (sourceEntityId === targetEntityId && sourceMemberId === targetMemberId) {
      throw new RelationshipsError(
        400,
        'Cannot create a self-loop relationship edge to the exact same endpoint',
        'VALIDATION_ERROR',
      );
    }
  }

  listEdges(): RelEdge[] {
    const rows = this.db
      .prepare(`SELECT * FROM rel_edges ORDER BY created_at_ms ASC`)
      .all() as unknown as EdgeRow[];
    return rows.map(mapEdgeRow);
  }

  getEdge(id: string): RelEdge | null {
    const row = this.db
      .prepare(`SELECT * FROM rel_edges WHERE id = ?`)
      .get(id) as unknown as EdgeRow | undefined;
    return row ? mapEdgeRow(row) : null;
  }

  createEdge(input: CreateRelEdgeRequest): RelEdge {
    const sourceMemberId = input.sourceMemberId ?? null;
    const targetMemberId = input.targetMemberId ?? null;
    this.validateEdgeEndpoints(
      input.sourceEntityId,
      sourceMemberId,
      input.targetEntityId,
      targetMemberId,
    );

    const sourceToTargetAffinity = normalizeAffinityInput(input.sourceToTargetAffinity, {
      allowZero: false,
      fieldName: 'sourceToTargetAffinity',
    });
    const targetToSourceAffinity = normalizeAffinityInput(input.targetToSourceAffinity, {
      allowZero: false,
      fieldName: 'targetToSourceAffinity',
    });

    const id = input.id?.trim() || `rel_edge_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const relType = normalizeRelationshipType(input.relationshipType);
    const weight =
      typeof input.weight === 'number' && Number.isFinite(input.weight) && input.weight > 0
        ? input.weight
        : 1.0;

    try {
      this.db
        .prepare(
          `INSERT INTO rel_edges (
             id, source_entity_id, source_member_id, target_entity_id, target_member_id,
             relationship_type, label, status, tags_json, notes, directed,
             source_to_target_affinity, target_to_source_affinity, color, weight,
             metadata_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.sourceEntityId,
          sourceMemberId,
          input.targetEntityId,
          targetMemberId,
          relType,
          normalizeOptionalLabel(input.label),
          normalizeOptionalLabel(input.status),
          JSON.stringify(dedupeStrings(input.tags)),
          input.notes ?? null,
          input.directed ? 1 : 0,
          sourceToTargetAffinity,
          targetToSourceAffinity,
          input.color ? normalizeColor(input.color) : null,
          weight,
          JSON.stringify(input.metadata ?? {}),
          now,
          now,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new RelationshipsError(409, `Edge already exists: ${id}`, 'ALREADY_EXISTS');
      }
      throw err;
    }

    return this.getEdge(id)!;
  }

  updateEdge(id: string, patch: UpdateRelEdgeRequest): RelEdge {
    const existing = this.getEdge(id);
    if (!existing) {
      throw new RelationshipsError(404, `Edge not found: ${id}`, 'NOT_FOUND');
    }

    const nextSourceEntityId = patch.sourceEntityId ?? existing.sourceEntityId;
    const nextSourceMemberId =
      patch.sourceMemberId !== undefined ? patch.sourceMemberId : existing.sourceMemberId;
    const nextTargetEntityId = patch.targetEntityId ?? existing.targetEntityId;
    const nextTargetMemberId =
      patch.targetMemberId !== undefined ? patch.targetMemberId : existing.targetMemberId;

    this.validateEdgeEndpoints(
      nextSourceEntityId,
      nextSourceMemberId,
      nextTargetEntityId,
      nextTargetMemberId,
    );

    const nextS2T =
      patch.sourceToTargetAffinity !== undefined
        ? normalizeAffinityInput(patch.sourceToTargetAffinity, {
            allowZero: false,
            fieldName: 'sourceToTargetAffinity',
          })
        : existing.sourceToTargetAffinity;
    const nextT2S =
      patch.targetToSourceAffinity !== undefined
        ? normalizeAffinityInput(patch.targetToSourceAffinity, {
            allowZero: false,
            fieldName: 'targetToSourceAffinity',
          })
        : existing.targetToSourceAffinity;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE rel_edges
         SET source_entity_id = ?, source_member_id = ?, target_entity_id = ?, target_member_id = ?,
             relationship_type = ?, label = ?, status = ?, tags_json = ?, notes = ?, directed = ?,
             source_to_target_affinity = ?, target_to_source_affinity = ?, color = ?, weight = ?,
             metadata_json = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        nextSourceEntityId,
        nextSourceMemberId,
        nextTargetEntityId,
        nextTargetMemberId,
        patch.relationshipType !== undefined
          ? normalizeRelationshipType(patch.relationshipType)
          : existing.relationshipType,
        patch.label !== undefined ? normalizeOptionalLabel(patch.label) : existing.label,
        patch.status !== undefined ? normalizeOptionalLabel(patch.status) : existing.status,
        JSON.stringify(patch.tags !== undefined ? dedupeStrings(patch.tags) : existing.tags),
        patch.notes !== undefined ? patch.notes : existing.notes,
        patch.directed !== undefined ? (patch.directed ? 1 : 0) : existing.directed ? 1 : 0,
        nextS2T,
        nextT2S,
        patch.color !== undefined ? (patch.color ? normalizeColor(patch.color) : null) : existing.color,
        patch.weight !== undefined && Number.isFinite(patch.weight) && patch.weight > 0
          ? patch.weight
          : existing.weight,
        JSON.stringify(patch.metadata !== undefined ? patch.metadata : existing.metadata),
        now,
        id,
      );

    return this.getEdge(id)!;
  }

  deleteEdge(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM rel_edges WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== Groups & Memberships ====================

  listGroups(): RelGroup[] {
    const rows = this.db
      .prepare(`SELECT * FROM rel_groups ORDER BY created_at_ms ASC`)
      .all() as unknown as GroupRow[];
    return rows.map(mapGroupRow);
  }

  getGroup(id: string): RelGroup | null {
    const row = this.db
      .prepare(`SELECT * FROM rel_groups WHERE id = ?`)
      .get(id) as unknown as GroupRow | undefined;
    return row ? mapGroupRow(row) : null;
  }

  createGroup(input: CreateRelGroupRequest): RelGroup {
    const id = input.id?.trim() || `rel_grp_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const label = normalizeOptionalLabel(input.label);
    const color = normalizeColor(input.color, '#10b981');

    try {
      this.db
        .prepare(
          `INSERT INTO rel_groups (id, label, color, description, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, label, color, input.description ?? null, now, now);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new RelationshipsError(409, `Group already exists: ${id}`, 'ALREADY_EXISTS');
      }
      throw err;
    }

    return this.getGroup(id)!;
  }

  updateGroup(id: string, patch: UpdateRelGroupRequest): RelGroup {
    const existing = this.getGroup(id);
    if (!existing) {
      throw new RelationshipsError(404, `Group not found: ${id}`, 'NOT_FOUND');
    }
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE rel_groups
         SET label = ?, color = ?, description = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        patch.label !== undefined ? normalizeOptionalLabel(patch.label) : existing.label,
        patch.color !== undefined ? normalizeColor(patch.color, existing.color) : existing.color,
        patch.description !== undefined ? patch.description : existing.description,
        now,
        id,
      );
    return this.getGroup(id)!;
  }

  deleteGroup(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM rel_groups WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  listMemberships(groupId?: string): RelGroupMembership[] {
    const rows = groupId
      ? (this.db
          .prepare(
            `SELECT * FROM rel_group_memberships WHERE group_id = ? ORDER BY created_at_ms ASC`,
          )
          .all(groupId) as unknown as MembershipRow[])
      : (this.db
          .prepare(`SELECT * FROM rel_group_memberships ORDER BY created_at_ms ASC`)
          .all() as unknown as MembershipRow[]);
    return rows.map(mapMembershipRow);
  }

  addMembership(input: AddRelGroupMembershipRequest): RelGroupMembership {
    const group = this.getGroup(input.groupId);
    if (!group) {
      throw new RelationshipsError(404, `Group not found: ${input.groupId}`, 'NOT_FOUND');
    }
    const entity = this.getEntity(input.entityId);
    if (!entity) {
      throw new RelationshipsError(404, `Entity not found: ${input.entityId}`, 'NOT_FOUND');
    }
    const memberId = input.memberId ?? null;
    if (memberId) {
      const m = this.getMember(memberId);
      if (!m || m.systemEntityId !== entity.id) {
        throw new RelationshipsError(
          400,
          `Member ${memberId} does not belong to entity ${entity.id}`,
          'VALIDATION_ERROR',
        );
      }
    }

    const existing = memberId
      ? (this.db
          .prepare(
            `SELECT * FROM rel_group_memberships WHERE group_id = ? AND entity_id = ? AND member_id = ?`,
          )
          .get(input.groupId, input.entityId, memberId) as unknown as MembershipRow | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM rel_group_memberships WHERE group_id = ? AND entity_id = ? AND member_id IS NULL`,
          )
          .get(input.groupId, input.entityId) as unknown as MembershipRow | undefined);

    if (existing) {
      return mapMembershipRow(existing);
    }

    const id = `rel_gm_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO rel_group_memberships (id, group_id, entity_id, member_id, created_at_ms)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, input.groupId, input.entityId, memberId, now);

    const inserted = this.db
      .prepare(`SELECT * FROM rel_group_memberships WHERE id = ?`)
      .get(id) as unknown as MembershipRow;
    return mapMembershipRow(inserted);
  }

  removeMembership(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM rel_group_memberships WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  removeMembershipByKey(input: AddRelGroupMembershipRequest): boolean {
    const memberId = input.memberId ?? null;
    const res = memberId
      ? this.db
          .prepare(
            `DELETE FROM rel_group_memberships WHERE group_id = ? AND entity_id = ? AND member_id = ?`,
          )
          .run(input.groupId, input.entityId, memberId)
      : this.db
          .prepare(
            `DELETE FROM rel_group_memberships WHERE group_id = ? AND entity_id = ? AND member_id IS NULL`,
          )
          .run(input.groupId, input.entityId);
    return Number(res.changes) > 0;
  }

  // ==================== JSON Import & Export ====================

  exportAdstraticaJson(): RelExportBundleAdstratica {
    return {
      format: 'adstratica-relationships-v1',
      exportedAtMs: Date.now(),
      entities: this.listEntities(),
      members: this.listMembers(),
      edges: this.listEdges(),
      groups: this.listGroups(),
      memberships: this.listMemberships(),
    };
  }

  exportPolyculesJson(): PolyculeExportBundle {
    const entities = this.listEntities();
    const members = this.listMembers();
    const edges = this.listEdges();
    const groups = this.listGroups();
    const memberships = this.listMemberships();

    const entityGroupsMap = new Map<string, string[]>();
    const memberGroupsMap = new Map<string, string[]>();
    for (const m of memberships) {
      if (m.memberId) {
        const list = memberGroupsMap.get(m.memberId) ?? [];
        list.push(m.groupId);
        memberGroupsMap.set(m.memberId, list);
      } else {
        const list = entityGroupsMap.get(m.entityId) ?? [];
        list.push(m.groupId);
        entityGroupsMap.set(m.entityId, list);
      }
    }

    const nodes: PolyculeExportNode[] = [];
    for (const e of entities) {
      nodes.push({
        id: e.id,
        name: e.name,
        label: e.name,
        kind: e.kind,
        affinityLevel: e.affinityLevel,
        pronouns: e.pronouns,
        description: e.description,
        notes: e.notes,
        color: e.color,
        isSelf: e.isSelf,
        groups: entityGroupsMap.get(e.id) ?? [],
      });
    }
    for (const m of members) {
      nodes.push({
        id: m.id,
        name: m.name,
        label: m.name,
        kind: 'member',
        parent: m.systemEntityId,
        affinityLevel: m.affinityLevel,
        pronouns: m.pronouns,
        role: m.role,
        description: m.description,
        notes: m.notes,
        color: m.color,
        groups: memberGroupsMap.get(m.id) ?? [],
      });
    }

    const links: PolyculeExportLink[] = edges.map((edge) => ({
      id: edge.id,
      source: edge.sourceMemberId ?? edge.sourceEntityId,
      target: edge.targetMemberId ?? edge.targetEntityId,
      sourceEntityId: edge.sourceEntityId,
      sourceMemberId: edge.sourceMemberId,
      targetEntityId: edge.targetEntityId,
      targetMemberId: edge.targetMemberId,
      type: edge.relationshipType,
      label: edge.label,
      meaning: edge.label ?? edge.relationshipType,
      status: edge.status,
      tags: edge.tags,
      notes: edge.notes,
      directed: edge.directed,
      sourceToTargetAffinity: edge.sourceToTargetAffinity,
      targetToSourceAffinity: edge.targetToSourceAffinity,
      color: edge.color,
    }));

    return {
      format: 'polycules-v1',
      exportedAtMs: Date.now(),
      nodes,
      links,
      groups: groups.map((g) => ({
        id: g.id,
        label: g.label,
        color: g.color,
        description: g.description,
      })),
    };
  }

  private upsertEntityInTx(
    rawId: string,
    input: CreateRelEntityRequest,
    preProvisionedLayers: Map<string, string>,
    layerNameUpdates: Array<{ layerId: string; name: string }>,
  ): RelEntity {
    const existing = this.getEntity(rawId);
    if (existing) {
      const patch: UpdateRelEntityRequest = {
        kind: input.kind,
        name: input.name,
        affinityLevel: input.affinityLevel,
        pronouns: input.pronouns,
        description: input.description,
        notes: input.notes,
        color: input.color,
        isSelf: input.isSelf,
        didSyncEnabled: input.didSyncEnabled,
      };
      const prepared = this.prepareUpdateEntity(rawId, patch);
      const nextEnclosedLayerId =
        prepared.nextKind === 'person'
          ? null
          : prepared.existingValidLayerId ?? preProvisionedLayers.get(rawId) ?? null;
      const updated = this.updateEntityInTx(rawId, prepared, nextEnclosedLayerId, patch);
      if (nextEnclosedLayerId && prepared.nextName !== prepared.existing.name) {
        layerNameUpdates.push({
          layerId: nextEnclosedLayerId,
          name: `${prepared.nextName} — Mind Space`,
        });
      }
      return updated;
    }

    const prepared = this.prepareCreateEntity({ ...input, id: rawId });
    const enclosedLayerId =
      prepared.kind === 'system' ? (preProvisionedLayers.get(rawId) ?? null) : null;
    return this.insertEntityInTx(prepared, { ...input, id: rawId }, enclosedLayerId);
  }

  private assertOptionalArrayField(value: unknown, fieldName: string): unknown[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      throw new RelationshipsError(
        400,
        `Invalid import JSON: ${fieldName} must be an array`,
        'VALIDATION_ERROR',
      );
    }
    return value;
  }

  private parseAdstraticaImport(obj: Record<string, unknown>): {
    format: 'adstratica-relationships-v1';
    entities: Array<{ rawId: string; input: CreateRelEntityRequest }>;
    members: Array<Record<string, unknown>>;
    groups: Array<Record<string, unknown>>;
    memberships: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
    systemNamesById: Map<string, string>;
  } {
    if (!Array.isArray(obj.entities)) {
      throw new RelationshipsError(
        400,
        'Invalid Adstratica import JSON: expected entities[] array',
        'VALIDATION_ERROR',
      );
    }

    const rawEntities = obj.entities;
    const rawMembers = this.assertOptionalArrayField(obj.members, 'members');
    const rawEdges = this.assertOptionalArrayField(obj.edges, 'edges');
    const rawGroups = this.assertOptionalArrayField(obj.groups, 'groups');
    const rawMemberships = this.assertOptionalArrayField(obj.memberships, 'memberships');

    const entities: Array<{ rawId: string; input: CreateRelEntityRequest }> = [];
    const systemNamesById = new Map<string, string>();

    for (const item of rawEntities) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const rawId = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : crypto.randomUUID();
      const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Unnamed';
      const isSelf = Boolean(r.isSelf);
      const kind: RelEntityKind = isSelf
        ? 'system'
        : r.kind === 'system'
          ? 'system'
          : 'person';
      const affRaw =
        typeof r.affinityLevel === 'number' && Number.isInteger(r.affinityLevel)
          ? r.affinityLevel
          : null;

      const input: CreateRelEntityRequest = {
        id: rawId,
        kind,
        name,
        affinityLevel: isSelf ? 0 : affRaw === 0 ? null : affRaw,
        pronouns: typeof r.pronouns === 'string' ? r.pronouns : null,
        description: typeof r.description === 'string' ? r.description : null,
        notes: typeof r.notes === 'string' ? r.notes : null,
        color: typeof r.color === 'string' ? r.color : undefined,
        isSelf,
        didSyncEnabled: Boolean(r.didSyncEnabled),
      };
      entities.push({ rawId, input });
      if (kind === 'system') {
        systemNamesById.set(rawId, name);
      }
    }

    return {
      format: 'adstratica-relationships-v1',
      entities,
      members: rawMembers.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
      ),
      groups: rawGroups.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
      ),
      memberships: rawMemberships.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
      ),
      edges: rawEdges.filter(
        (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
      ),
      systemNamesById,
    };
  }

  private parsePolyculesImport(obj: Record<string, unknown>): {
    format: 'polycules';
    groups: Array<Record<string, unknown>>;
    topLevelNodes: Array<{
      nodeIdx: number;
      rawId: string;
      input: CreateRelEntityRequest;
      inlineMembers: Array<Record<string, unknown>>;
      groupRefs: string[];
    }>;
    childNodes: Array<{
      nodeIdx: number;
      parentId: string;
      rawId: string;
      node: Record<string, unknown>;
      groupRefs: string[];
    }>;
    flatLinks: Array<Record<string, unknown>>;
    systemNamesById: Map<string, string>;
  } {
    if (
      obj.elements !== undefined &&
      obj.elements !== null &&
      (typeof obj.elements !== 'object' || Array.isArray(obj.elements))
    ) {
      throw new RelationshipsError(
        400,
        'Invalid Cytoscape import JSON: elements must be an object',
        'VALIDATION_ERROR',
      );
    }

    const elementsObj =
      obj.elements && typeof obj.elements === 'object' && !Array.isArray(obj.elements)
        ? (obj.elements as Record<string, unknown>)
        : null;

    const rawNodesInput = Array.isArray(obj.nodes)
      ? obj.nodes
      : Array.isArray(elementsObj?.nodes)
        ? elementsObj.nodes
        : Array.isArray(obj.people)
          ? obj.people
          : null;

    if (!rawNodesInput) {
      throw new RelationshipsError(
        400,
        'Unrecognized import JSON: expected entities[] or nodes[] (polycul.es / Cytoscape)',
        'VALIDATION_ERROR',
      );
    }

    let rawLinksInput: unknown[] = [];
    if (obj.links !== undefined && obj.links !== null) {
      rawLinksInput = this.assertOptionalArrayField(obj.links, 'links');
    } else if (obj.edges !== undefined && obj.edges !== null) {
      rawLinksInput = this.assertOptionalArrayField(obj.edges, 'edges');
    } else if (elementsObj?.edges !== undefined && elementsObj?.edges !== null) {
      rawLinksInput = this.assertOptionalArrayField(elementsObj.edges, 'elements.edges');
    } else if (obj.relationships !== undefined && obj.relationships !== null) {
      rawLinksInput = this.assertOptionalArrayField(obj.relationships, 'relationships');
    }

    const rawGroups = this.assertOptionalArrayField(obj.groups, 'groups');

    const flatNodes: Array<Record<string, unknown>> = rawNodesInput
      .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
      .map((n) =>
        n.data && typeof n.data === 'object' && !Array.isArray(n.data)
          ? ({ ...(n.data as Record<string, unknown>) } as Record<string, unknown>)
          : n,
      );

    const flatLinks: Array<Record<string, unknown>> = rawLinksInput
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e) =>
        e.data && typeof e.data === 'object' && !Array.isArray(e.data)
          ? ({ ...(e.data as Record<string, unknown>) } as Record<string, unknown>)
          : e,
      );

    // Identify parent IDs (any node referenced as `parent` by another node is automatically a 'system')
    const parentIds = new Set<string>();
    for (const n of flatNodes) {
      if (typeof n.parent === 'string' && n.parent.trim()) {
        parentIds.add(n.parent.trim());
      }
    }

    const topLevelNodes: Array<{
      nodeIdx: number;
      rawId: string;
      input: CreateRelEntityRequest;
      inlineMembers: Array<Record<string, unknown>>;
      groupRefs: string[];
    }> = [];
    const childNodes: Array<{
      nodeIdx: number;
      parentId: string;
      rawId: string;
      node: Record<string, unknown>;
      groupRefs: string[];
    }> = [];
    const systemNamesById = new Map<string, string>();

    for (let nodeIdx = 0; nodeIdx < flatNodes.length; nodeIdx += 1) {
      const n = flatNodes[nodeIdx]!;
      const parentId = typeof n.parent === 'string' && n.parent.trim() ? n.parent.trim() : null;
      const groupRefs = Array.isArray(n.groups)
        ? n.groups.filter((g): g is string => typeof g === 'string')
        : [];

      if (!parentId) {
        const rawId =
          typeof n.id === 'string' && n.id.trim()
            ? n.id.trim()
            : `rel_ent_${crypto.randomUUID().slice(0, 12)}`;
        const name =
          (typeof n.name === 'string' && n.name.trim()) ||
          (typeof n.label === 'string' && n.label.trim()) ||
          rawId;
        const isSelf = Boolean(n.isSelf);
        const isSystem =
          isSelf ||
          parentIds.has(rawId) ||
          n.kind === 'system' ||
          n.type === 'system' ||
          Array.isArray(n.members);
        const kind: RelEntityKind = isSystem ? 'system' : 'person';
        const affRaw =
          typeof n.affinityLevel === 'number' && Number.isInteger(n.affinityLevel)
            ? n.affinityLevel
            : null;

        const input: CreateRelEntityRequest = {
          id: rawId,
          kind,
          name,
          affinityLevel: isSelf ? 0 : affRaw === 0 ? null : affRaw,
          pronouns: typeof n.pronouns === 'string' ? n.pronouns : null,
          description: typeof n.description === 'string' ? n.description : null,
          notes: typeof n.notes === 'string' ? n.notes : null,
          color: typeof n.color === 'string' ? n.color : undefined,
          isSelf,
        };
        const inlineMembers = Array.isArray(n.members)
          ? n.members.filter(
              (m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'),
            )
          : [];
        topLevelNodes.push({ nodeIdx, rawId, input, inlineMembers, groupRefs });
        if (kind === 'system') {
          systemNamesById.set(rawId, name);
        }
      } else {
        const rawId =
          typeof n.id === 'string' && n.id.trim()
            ? n.id.trim()
            : `rel_mem_${crypto.randomUUID().slice(0, 12)}`;
        childNodes.push({ nodeIdx, parentId, rawId, node: n, groupRefs });
      }
    }

    return {
      format: 'polycules',
      groups: rawGroups.filter(
        (g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'),
      ),
      topLevelNodes,
      childNodes,
      flatLinks,
      systemNamesById,
    };
  }

  private async provisionImportLayers(
    systemNamesById: Map<string, string>,
    replace: boolean,
  ): Promise<{
    preProvisionedLayers: Map<string, string>;
    createdLayerIds: string[];
  }> {
    const preProvisionedLayers = new Map<string, string>();
    const createdLayerIds: string[] = [];

    try {
      for (const [entityId, systemName] of systemNamesById.entries()) {
        const existing = replace ? null : this.getEntity(entityId);
        const hasValidLayer = Boolean(
          existing?.enclosedLayerId && this.mindspaceService.getLayer(existing.enclosedLayerId),
        );
        if (!hasValidLayer) {
          const layerId = await this.provisionEnclosedLayer(systemName);
          preProvisionedLayers.set(entityId, layerId);
          createdLayerIds.push(layerId);
        }
      }
    } catch (err) {
      for (const layerId of createdLayerIds) {
        await this.mindspaceService.deleteLayer(layerId).catch(() => {});
      }
      throw err;
    }

    return { preProvisionedLayers, createdLayerIds };
  }

  private clearAllRelationshipsInTx(): void {
    this.db.exec(`
      DELETE FROM rel_group_memberships;
      DELETE FROM rel_edges;
      DELETE FROM rel_system_members;
      DELETE FROM rel_groups;
      DELETE FROM rel_entities;
    `);
  }

  async importJson(payload: unknown, opts?: { replace?: boolean }): Promise<RelImportReport> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new RelationshipsError(400, 'Import payload must be a JSON object', 'VALIDATION_ERROR');
    }
    const obj = payload as Record<string, unknown>;
    const replace = Boolean(opts?.replace);

    // Validate and parse completely BEFORE any DELETE, INSERT, or layer provisioning
    const isAdstratica =
      obj.format === 'adstratica-relationships-v1' || Array.isArray(obj.entities);

    if (isAdstratica) {
      const parsed = this.parseAdstraticaImport(obj);
      const { preProvisionedLayers, createdLayerIds } = await this.provisionImportLayers(
        parsed.systemNamesById,
        replace,
      );
      const layerNameUpdates: Array<{ layerId: string; name: string }> = [];

      let report: RelImportReport;
      try {
        report = runInTransaction(this.db, () => {
          if (replace) {
            this.clearAllRelationshipsInTx();
          }
          return this.executeAdstraticaImportInTx(
            parsed,
            preProvisionedLayers,
            layerNameUpdates,
          );
        });
      } catch (err) {
        for (const layerId of createdLayerIds) {
          await this.mindspaceService.deleteLayer(layerId).catch(() => {});
        }
        throw err;
      }

      for (const upd of layerNameUpdates) {
        try {
          this.mindspaceService.updateLayer(upd.layerId, { name: upd.name });
        } catch {
          // Non-fatal if layer was removed externally
        }
      }
      return report;
    }

    // Detect Cytoscape / deniz-blue/polycules elements format or polycul.es nodes + links/edges
    const parsed = this.parsePolyculesImport(obj);
    const { preProvisionedLayers, createdLayerIds } = await this.provisionImportLayers(
      parsed.systemNamesById,
      replace,
    );
    const layerNameUpdates: Array<{ layerId: string; name: string }> = [];

    let report: RelImportReport;
    try {
      report = runInTransaction(this.db, () => {
        if (replace) {
          this.clearAllRelationshipsInTx();
        }
        return this.executePolyculesImportInTx(
          parsed,
          preProvisionedLayers,
          layerNameUpdates,
        );
      });
    } catch (err) {
      for (const layerId of createdLayerIds) {
        await this.mindspaceService.deleteLayer(layerId).catch(() => {});
      }
      throw err;
    }

    for (const upd of layerNameUpdates) {
      try {
        this.mindspaceService.updateLayer(upd.layerId, { name: upd.name });
      } catch {
        // Non-fatal if layer was removed externally
      }
    }
    return report;
  }

  private executeAdstraticaImportInTx(
    parsed: ReturnType<RelationshipsService['parseAdstraticaImport']>,
    preProvisionedLayers: Map<string, string>,
    layerNameUpdates: Array<{ layerId: string; name: string }>,
  ): RelImportReport {
    const entityIdMap = new Map<string, string>();
    const memberIdMap = new Map<string, string>();
    const groupIdMap = new Map<string, string>();

    let entitiesImported = 0;
    let membersImported = 0;
    let edgesImported = 0;
    let groupsImported = 0;
    let membershipsImported = 0;

    for (const { rawId, input } of parsed.entities) {
      const entity = this.upsertEntityInTx(rawId, input, preProvisionedLayers, layerNameUpdates);
      entityIdMap.set(rawId, entity.id);
      entitiesImported += 1;
    }

    for (const r of parsed.members) {
      const rawSysId = typeof r.systemEntityId === 'string' ? r.systemEntityId : '';
      const systemEntityId = entityIdMap.get(rawSysId) ?? rawSysId;
      const sys = this.getEntity(systemEntityId);
      if (!sys) continue;
      const rawId = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined;
      const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Member';
      const affRaw =
        typeof r.affinityLevel === 'number' && Number.isInteger(r.affinityLevel)
          ? r.affinityLevel
          : null;
      const safeAff = affRaw === 0 && !sys.isSelf ? null : affRaw;

      const existing = rawId ? this.getMember(rawId) : null;
      if (existing) {
        const updated = this.updateMember(existing.id, {
          name,
          affinityLevel: safeAff,
          pronouns: typeof r.pronouns === 'string' ? r.pronouns : null,
          role: typeof r.role === 'string' ? r.role : null,
          description: typeof r.description === 'string' ? r.description : null,
          notes: typeof r.notes === 'string' ? r.notes : null,
          color: typeof r.color === 'string' ? r.color : undefined,
        });
        if (rawId) memberIdMap.set(rawId, updated.id);
      } else {
        const created = this.createMember({
          id: rawId,
          systemEntityId,
          name,
          affinityLevel: safeAff,
          pronouns: typeof r.pronouns === 'string' ? r.pronouns : null,
          role: typeof r.role === 'string' ? r.role : null,
          description: typeof r.description === 'string' ? r.description : null,
          notes: typeof r.notes === 'string' ? r.notes : null,
          color: typeof r.color === 'string' ? r.color : undefined,
          didMemberId: typeof r.didMemberId === 'string' ? r.didMemberId : null,
        });
        if (rawId) memberIdMap.set(rawId, created.id);
      }
      membersImported += 1;
    }

    for (const r of parsed.groups) {
      const rawId = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined;
      const label =
        typeof r.label === 'string' ? r.label : typeof r.name === 'string' ? r.name : null;
      const existing = rawId ? this.getGroup(rawId) : null;
      if (existing) {
        const updated = this.updateGroup(existing.id, {
          label,
          color: typeof r.color === 'string' ? r.color : undefined,
          description: typeof r.description === 'string' ? r.description : null,
        });
        if (rawId) groupIdMap.set(rawId, updated.id);
      } else {
        const created = this.createGroup({
          id: rawId,
          label,
          color: typeof r.color === 'string' ? r.color : undefined,
          description: typeof r.description === 'string' ? r.description : null,
        });
        if (rawId) groupIdMap.set(rawId, created.id);
      }
      groupsImported += 1;
    }

    for (const r of parsed.memberships) {
      const gId = typeof r.groupId === 'string' ? (groupIdMap.get(r.groupId) ?? r.groupId) : '';
      const eId = typeof r.entityId === 'string' ? (entityIdMap.get(r.entityId) ?? r.entityId) : '';
      const mId =
        typeof r.memberId === 'string' ? (memberIdMap.get(r.memberId) ?? r.memberId) : null;
      if (!gId || !eId) continue;
      try {
        this.addMembership({ groupId: gId, entityId: eId, memberId: mId });
        membershipsImported += 1;
      } catch {
        // Skip dangling references in imported bundle
      }
    }

    for (const r of parsed.edges) {
      const srcE =
        typeof r.sourceEntityId === 'string'
          ? (entityIdMap.get(r.sourceEntityId) ?? r.sourceEntityId)
          : '';
      const tgtE =
        typeof r.targetEntityId === 'string'
          ? (entityIdMap.get(r.targetEntityId) ?? r.targetEntityId)
          : '';
      if (!srcE || !tgtE) continue;
      const srcM =
        typeof r.sourceMemberId === 'string'
          ? (memberIdMap.get(r.sourceMemberId) ?? r.sourceMemberId)
          : null;
      const tgtM =
        typeof r.targetMemberId === 'string'
          ? (memberIdMap.get(r.targetMemberId) ?? r.targetMemberId)
          : null;
      const rawId = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined;
      const s2t =
        typeof r.sourceToTargetAffinity === 'number' &&
        Number.isInteger(r.sourceToTargetAffinity) &&
        r.sourceToTargetAffinity !== 0
          ? r.sourceToTargetAffinity
          : null;
      const t2s =
        typeof r.targetToSourceAffinity === 'number' &&
        Number.isInteger(r.targetToSourceAffinity) &&
        r.targetToSourceAffinity !== 0
          ? r.targetToSourceAffinity
          : null;

      try {
        if (rawId && this.getEdge(rawId)) {
          this.updateEdge(rawId, {
            sourceEntityId: srcE,
            sourceMemberId: srcM,
            targetEntityId: tgtE,
            targetMemberId: tgtM,
            relationshipType:
              typeof r.relationshipType === 'string'
                ? normalizeRelationshipType(r.relationshipType)
                : 'partner',
            label: typeof r.label === 'string' ? r.label : null,
            status: typeof r.status === 'string' ? r.status : null,
            tags: Array.isArray(r.tags)
              ? r.tags.filter((t): t is string => typeof t === 'string')
              : [],
            notes: typeof r.notes === 'string' ? r.notes : null,
            directed: Boolean(r.directed),
            sourceToTargetAffinity: s2t,
            targetToSourceAffinity: t2s,
            color: typeof r.color === 'string' ? r.color : null,
          });
        } else {
          this.createEdge({
            id: rawId,
            sourceEntityId: srcE,
            sourceMemberId: srcM,
            targetEntityId: tgtE,
            targetMemberId: tgtM,
            relationshipType:
              typeof r.relationshipType === 'string'
                ? normalizeRelationshipType(r.relationshipType)
                : 'partner',
            label: typeof r.label === 'string' ? r.label : null,
            status: typeof r.status === 'string' ? r.status : null,
            tags: Array.isArray(r.tags)
              ? r.tags.filter((t): t is string => typeof t === 'string')
              : [],
            notes: typeof r.notes === 'string' ? r.notes : null,
            directed: Boolean(r.directed),
            sourceToTargetAffinity: s2t,
            targetToSourceAffinity: t2s,
            color: typeof r.color === 'string' ? r.color : null,
          });
        }
        edgesImported += 1;
      } catch {
        // Skip invalid edges
      }
    }

    return {
      format: 'adstratica-relationships-v1',
      entitiesImported,
      membersImported,
      edgesImported,
      groupsImported,
      membershipsImported,
    };
  }

  private executePolyculesImportInTx(
    parsed: ReturnType<RelationshipsService['parsePolyculesImport']>,
    preProvisionedLayers: Map<string, string>,
    layerNameUpdates: Array<{ layerId: string; name: string }>,
  ): RelImportReport {
    const nodeToEndpoint = new Map<string, { entityId: string; memberId: string | null }>();
    const nodeIndexToEndpoint = new Map<number, { entityId: string; memberId: string | null }>();
    const groupIdMap = new Map<string, string>();

    let entitiesImported = 0;
    let membersImported = 0;
    let edgesImported = 0;
    let groupsImported = 0;
    let membershipsImported = 0;

    // Import groups first if present
    for (const r of parsed.groups) {
      const rawId = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined;
      const label =
        typeof r.label === 'string' ? r.label : typeof r.name === 'string' ? r.name : null;
      const existing = rawId ? this.getGroup(rawId) : null;
      const grp = existing
        ? this.updateGroup(existing.id, {
            label,
            color: typeof r.color === 'string' ? r.color : undefined,
            description: typeof r.description === 'string' ? r.description : null,
          })
        : this.createGroup({
            id: rawId,
            label,
            color: typeof r.color === 'string' ? r.color : undefined,
            description: typeof r.description === 'string' ? r.description : null,
          });
      if (rawId) groupIdMap.set(rawId, grp.id);
      groupsImported += 1;
    }

    // Pass 1: Top-level entities (nodes without `parent`)
    for (const item of parsed.topLevelNodes) {
      const entity = this.upsertEntityInTx(
        item.rawId,
        item.input,
        preProvisionedLayers,
        layerNameUpdates,
      );
      const ep = { entityId: entity.id, memberId: null };
      nodeToEndpoint.set(item.rawId, ep);
      nodeIndexToEndpoint.set(item.nodeIdx, ep);
      entitiesImported += 1;

      // Inline nested members array if present
      for (const m of item.inlineMembers) {
        const mRawId = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : undefined;
        const mName =
          (typeof m.name === 'string' && m.name.trim()) ||
          (typeof m.label === 'string' && m.label.trim()) ||
          'Member';
        const created = this.createMember({
          id: mRawId,
          systemEntityId: entity.id,
          name: mName,
          pronouns: typeof m.pronouns === 'string' ? m.pronouns : null,
          role: typeof m.role === 'string' ? m.role : null,
          description: typeof m.description === 'string' ? m.description : null,
          notes: typeof m.notes === 'string' ? m.notes : null,
          color: typeof m.color === 'string' ? m.color : undefined,
        });
        if (mRawId) {
          nodeToEndpoint.set(mRawId, { entityId: entity.id, memberId: created.id });
        }
        membersImported += 1;
      }

      // Attach entity groups if listed on node
      for (const rawG of item.groupRefs) {
        const gId = groupIdMap.get(rawG) ?? rawG;
        if (this.getGroup(gId)) {
          this.addMembership({ groupId: gId, entityId: entity.id, memberId: null });
          membershipsImported += 1;
        }
      }
    }

    // Pass 2: Member child nodes (nodes with `parent`)
    for (const item of parsed.childNodes) {
      const parentEp = nodeToEndpoint.get(item.parentId);
      const systemEntityId = parentEp?.entityId ?? item.parentId;
      const sys = this.getEntity(systemEntityId);
      if (!sys || sys.kind !== 'system') continue;

      const n = item.node;
      const name =
        (typeof n.name === 'string' && n.name.trim()) ||
        (typeof n.label === 'string' && n.label.trim()) ||
        item.rawId;
      const affRaw =
        typeof n.affinityLevel === 'number' && Number.isInteger(n.affinityLevel)
          ? n.affinityLevel
          : null;
      const safeAff = affRaw === 0 && !sys.isSelf ? null : affRaw;

      const existing = this.getMember(item.rawId);
      const member = existing
        ? this.updateMember(existing.id, {
            name,
            affinityLevel: safeAff,
            pronouns: typeof n.pronouns === 'string' ? n.pronouns : null,
            role: typeof n.role === 'string' ? n.role : null,
            description: typeof n.description === 'string' ? n.description : null,
            notes: typeof n.notes === 'string' ? n.notes : null,
            color: typeof n.color === 'string' ? n.color : undefined,
          })
        : this.createMember({
            id: item.rawId,
            systemEntityId: sys.id,
            name,
            affinityLevel: safeAff,
            pronouns: typeof n.pronouns === 'string' ? n.pronouns : null,
            role: typeof n.role === 'string' ? n.role : null,
            description: typeof n.description === 'string' ? n.description : null,
            notes: typeof n.notes === 'string' ? n.notes : null,
            color: typeof n.color === 'string' ? n.color : undefined,
          });
      const memEp = { entityId: sys.id, memberId: member.id };
      nodeToEndpoint.set(item.rawId, memEp);
      nodeIndexToEndpoint.set(item.nodeIdx, memEp);
      membersImported += 1;

      for (const rawG of item.groupRefs) {
        const gId = groupIdMap.get(rawG) ?? rawG;
        if (this.getGroup(gId)) {
          this.addMembership({ groupId: gId, entityId: sys.id, memberId: member.id });
          membershipsImported += 1;
        }
      }
    }

    const resolveD3LinkRef = (
      ref: unknown,
      fallbackEntityId: unknown,
      fallbackMemberId: unknown,
    ): { entityId: string; memberId: string | null } => {
      if (typeof ref === 'number' && Number.isInteger(ref)) {
        const byIdx = nodeIndexToEndpoint.get(ref);
        if (byIdx) return byIdx;
      }
      if (ref && typeof ref === 'object') {
        const ro = ref as Record<string, unknown>;
        if (typeof ro.id === 'string' && ro.id.trim()) {
          const byId = nodeToEndpoint.get(ro.id.trim());
          if (byId) return byId;
        }
        if (typeof ro.index === 'number' && Number.isInteger(ro.index)) {
          const byIdx = nodeIndexToEndpoint.get(ro.index);
          if (byIdx) return byIdx;
        }
      }
      const rawStr = typeof ref === 'string' ? ref.trim() : '';
      return (
        nodeToEndpoint.get(rawStr) ?? {
          entityId: typeof fallbackEntityId === 'string' ? fallbackEntityId : rawStr,
          memberId: typeof fallbackMemberId === 'string' ? fallbackMemberId : null,
        }
      );
    };

    // Pass 3: Links / edges
    for (const l of parsed.flatLinks) {
      const srcEp = resolveD3LinkRef(l.source, l.sourceEntityId, l.sourceMemberId);
      const tgtEp = resolveD3LinkRef(l.target, l.targetEntityId, l.targetMemberId);

      if (!srcEp.entityId || !tgtEp.entityId) continue;

      const rawType =
        (typeof l.type === 'string' && l.type) ||
        (typeof l.relationshipType === 'string' && l.relationshipType) ||
        (typeof l.kind === 'string' && l.kind) ||
        (typeof l.meaning === 'string' && l.meaning) ||
        (typeof l.label === 'string' && l.label) ||
        'partner';

      const s2t =
        typeof l.sourceToTargetAffinity === 'number' &&
        Number.isInteger(l.sourceToTargetAffinity) &&
        l.sourceToTargetAffinity !== 0
          ? l.sourceToTargetAffinity
          : null;
      const t2s =
        typeof l.targetToSourceAffinity === 'number' &&
        Number.isInteger(l.targetToSourceAffinity) &&
        l.targetToSourceAffinity !== 0
          ? l.targetToSourceAffinity
          : null;

      try {
        this.createEdge({
          id: typeof l.id === 'string' && l.id.trim() ? l.id.trim() : undefined,
          sourceEntityId: srcEp.entityId,
          sourceMemberId: srcEp.memberId,
          targetEntityId: tgtEp.entityId,
          targetMemberId: tgtEp.memberId,
          relationshipType: normalizeRelationshipType(rawType),
          label:
            typeof l.label === 'string'
              ? l.label
              : typeof l.meaning === 'string'
                ? l.meaning
                : null,
          status: typeof l.status === 'string' ? l.status : null,
          tags: Array.isArray(l.tags)
            ? l.tags.filter((t): t is string => typeof t === 'string')
            : [],
          notes: typeof l.notes === 'string' ? l.notes : null,
          directed: Boolean(l.directed),
          sourceToTargetAffinity: s2t,
          targetToSourceAffinity: t2s,
          color: typeof l.color === 'string' ? l.color : null,
        });
        edgesImported += 1;
      } catch {
        // Skip invalid or duplicate links
      }
    }

    return {
      format: 'polycules',
      entitiesImported,
      membersImported,
      edgesImported,
      groupsImported,
      membershipsImported,
    };
  }
}
