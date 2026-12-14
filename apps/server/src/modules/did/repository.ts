import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { stringify as stringifyYaml } from 'yaml';
import type {
  CreateDidAlterRequest,
  CreateDidJournalRequest,
  CreateDidPollRequest,
  CreateDidSubsystemRequest,
  CreateDidSwitchRequest,
  DidAlter,
  DidCoFrontState,
  DidCustomField,
  DidCustomFront,
  DidFrontSwitch,
  DidJournalEntry,
  DidPoll,
  DidPollOption,
  DidPollVote,
  DidPrivacyLevel,
  DidSubsystem,
  SetDidFrontRequest,
  UpdateDidAlterRequest,
  UpdateDidJournalRequest,
  UpdateDidSubsystemRequest,
  VoteDidPollRequest,
} from '@adstratica/shared';

export class DidValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DidValidationError';
  }
}

export class DidNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DidNotFoundError';
  }
}

interface AlterRow {
  id: string;
  name: string;
  display_name: string | null;
  pronouns: string | null;
  role: string | null;
  description: string | null;
  color: string;
  avatar_url: string | null;
  birthday: string | null;
  subsystem_id: string | null;
  privacy: string;
  is_archived: number;
  metadata_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface SubsystemRow {
  id: string;
  name: string;
  description: string | null;
  color: string;
  emoji: string | null;
  parent_subsystem_id: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface SwitchRow {
  id: string;
  member_ids_json: string;
  custom_front_ids_json: string;
  custom_status: string | null;
  note: string | null;
  start_time_ms: number;
  end_time_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface JournalRow {
  id: string;
  author_member_ids_json: string;
  title: string;
  content: string;
  tags_json: string;
  mood: string | null;
  is_private: number;
  vault_rel_path: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface PollRow {
  id: string;
  question: string;
  description: string | null;
  allow_multiple: number;
  is_closed: number;
  created_at_ms: number;
  expires_at_ms: number | null;
}

interface PollOptionRow {
  id: string;
  poll_id: string;
  label: string;
  sort_order: number;
}

interface PollVoteRow {
  id: string;
  poll_id: string;
  member_id: string;
  option_id: string;
  comment: string | null;
  voted_at_ms: number;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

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

function dedupeStrings(items: string[]): string[] {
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

export function normalizeColor(color: string | null | undefined, fallback = '#6366f1'): string {
  if (!color || typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (!trimmed) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return trimmed.slice(0, 7);
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed}`;
  }
  return fallback;
}

function normalizePrivacy(privacy: string | null | undefined): DidPrivacyLevel {
  if (
    privacy === 'public' ||
    privacy === 'private' ||
    privacy === 'friends' ||
    privacy === 'trusted'
  ) {
    return privacy;
  }
  return 'private';
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction already aborted
    }
    throw err;
  }
}

export function formatJournalRelPath(journalId: string): string {
  const safeId = journalId.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+/, '') || 'entry';
  if (safeId === journalId) {
    return `did/journals/${safeId}.md`;
  }
  const hash = crypto
    .createHash('sha256')
    .update(journalId, 'utf8')
    .digest('hex')
    .slice(0, 8);
  return `did/journals/${safeId}-${hash}.md`;
}

export function serializeJournalMarkdown(
  journal: DidJournalEntry,
  authorNames: string[],
): string {
  const frontmatterObj: Record<string, unknown> = {
    title: journal.title,
    didJournalId: journal.id,
    authorMemberIds: journal.authorMemberIds,
    authors: authorNames,
    tags: journal.tags,
    private: journal.isPrivate,
    createdAtMs: journal.createdAtMs,
    updatedAtMs: journal.updatedAtMs,
  };
  if (journal.mood) {
    frontmatterObj.mood = journal.mood;
  }
  const yaml = stringifyYaml(frontmatterObj).trimEnd();
  const authorsLine = authorNames.length > 0 ? `*Fronters: ${authorNames.join(', ')}*\n\n` : '';
  return `---\n${yaml}\n---\n\n# ${journal.title}\n\n${authorsLine}${journal.content}\n`;
}

export class DidRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private getSubsystemMembersMap(): Map<string, string[]> {
    const map = new Map<string, string[]>();
    const rows = this.db
      .prepare(`SELECT subsystem_id, member_id FROM did_subsystem_members ORDER BY member_id ASC`)
      .all() as unknown as Array<{ subsystem_id: string; member_id: string }>;
    for (const r of rows) {
      const list = map.get(r.subsystem_id);
      if (list) list.push(r.member_id);
      else map.set(r.subsystem_id, [r.member_id]);
    }
    return map;
  }

  private getMemberSubsystemsMap(): Map<string, string[]> {
    const map = new Map<string, string[]>();
    const rows = this.db
      .prepare(`SELECT subsystem_id, member_id FROM did_subsystem_members ORDER BY subsystem_id ASC`)
      .all() as unknown as Array<{ subsystem_id: string; member_id: string }>;
    for (const r of rows) {
      const list = map.get(r.member_id);
      if (list) list.push(r.subsystem_id);
      else map.set(r.member_id, [r.subsystem_id]);
    }
    return map;
  }

  private mapAlterRow(row: AlterRow, memberSubsMap: Map<string, string[]>): DidAlter {
    const joinedSubs = memberSubsMap.get(row.id) ?? [];
    const subsystemIds = dedupeStrings(
      row.subsystem_id ? [row.subsystem_id, ...joinedSubs] : joinedSubs,
    );
    return {
      id: row.id,
      name: row.name,
      displayName: row.display_name,
      pronouns: row.pronouns,
      role: row.role,
      description: row.description,
      color: row.color,
      avatarUrl: row.avatar_url,
      birthday: row.birthday,
      subsystemId: row.subsystem_id ?? subsystemIds[0] ?? null,
      subsystemIds,
      privacy: normalizePrivacy(row.privacy),
      isArchived: Boolean(row.is_archived),
      metadata: parseJsonRecord(row.metadata_json),
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  private mapSwitchRow(row: SwitchRow): DidFrontSwitch {
    return {
      id: row.id,
      memberIds: parseJsonArray<string>(row.member_ids_json),
      customFrontIds: parseJsonArray<string>(row.custom_front_ids_json),
      customStatus: row.custom_status,
      note: row.note,
      startTimeMs: Number(row.start_time_ms),
      endTimeMs: row.end_time_ms !== null ? Number(row.end_time_ms) : null,
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  private mapJournalRow(row: JournalRow): DidJournalEntry {
    return {
      id: row.id,
      authorMemberIds: parseJsonArray<string>(row.author_member_ids_json),
      title: row.title,
      content: row.content,
      tags: parseJsonArray<string>(row.tags_json),
      mood: row.mood,
      isPrivate: Boolean(row.is_private),
      vaultRelPath: row.vault_rel_path,
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  private assertMembersExist(memberIds: string[]): void {
    if (memberIds.length === 0) return;
    const placeholders = memberIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT id FROM did_alters WHERE id IN (${placeholders})`)
      .all(...memberIds) as unknown as Array<{ id: string }>;
    const found = new Set(rows.map((r) => r.id));
    const missing = memberIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new DidValidationError(`Unknown alter/member ID(s): ${missing.join(', ')}`);
    }
  }

  private assertSubsystemsExist(subsystemIds: string[]): void {
    if (subsystemIds.length === 0) return;
    const placeholders = subsystemIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT id FROM did_subsystems WHERE id IN (${placeholders})`)
      .all(...subsystemIds) as unknown as Array<{ id: string }>;
    const found = new Set(rows.map((r) => r.id));
    const missing = subsystemIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new DidValidationError(`Unknown subsystem ID(s): ${missing.join(', ')}`);
    }
  }

  private assertCustomFrontsExist(customFrontIds: string[]): void {
    if (customFrontIds.length === 0) return;
    const placeholders = customFrontIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT id FROM did_custom_fronts WHERE id IN (${placeholders})`)
      .all(...customFrontIds) as unknown as Array<{ id: string }>;
    const found = new Set(rows.map((r) => r.id));
    const missing = customFrontIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new DidValidationError(`Unknown custom front ID(s): ${missing.join(', ')}`);
    }
  }

  // ==================== Alters ====================

  listAlters(filters?: {
    subsystemId?: string;
    includeArchived?: boolean;
    q?: string;
  }): DidAlter[] {
    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (!filters?.includeArchived) {
      conditions.push(`is_archived = 0`);
    }
    if (filters?.subsystemId) {
      conditions.push(
        `(subsystem_id = ? OR EXISTS (SELECT 1 FROM did_subsystem_members sm WHERE sm.member_id = did_alters.id AND sm.subsystem_id = ?))`,
      );
      args.push(filters.subsystemId, filters.subsystemId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM did_alters ${whereClause} ORDER BY name COLLATE NOCASE ASC, created_at_ms ASC`)
      .all(...args) as unknown as AlterRow[];

    const memberSubsMap = this.getMemberSubsystemsMap();
    let alters = rows.map((r) => this.mapAlterRow(r, memberSubsMap));

    if (filters?.q && filters.q.trim()) {
      const needle = filters.q.trim().toLowerCase();
      alters = alters.filter(
        (a) =>
          a.name.toLowerCase().includes(needle) ||
          (a.displayName?.toLowerCase().includes(needle) ?? false) ||
          (a.pronouns?.toLowerCase().includes(needle) ?? false) ||
          (a.role?.toLowerCase().includes(needle) ?? false) ||
          (a.description?.toLowerCase().includes(needle) ?? false),
      );
    }

    return alters;
  }

  getAlter(id: string): DidAlter | null {
    const row = this.db
      .prepare(`SELECT * FROM did_alters WHERE id = ?`)
      .get(id) as unknown as AlterRow | undefined;
    if (!row) return null;
    const memberSubsMap = this.getMemberSubsystemsMap();
    return this.mapAlterRow(row, memberSubsMap);
  }

  createAlter(input: CreateDidAlterRequest): DidAlter {
    const name = input.name.trim();
    if (!name) {
      throw new DidValidationError('Alter name is required');
    }
    const subsystemIds = dedupeStrings([
      ...(input.subsystemId ? [input.subsystemId] : []),
      ...(input.subsystemIds ?? []),
    ]);
    this.assertSubsystemsExist(subsystemIds);

    const primarySubsystemId =
      input.subsystemId === null
        ? null
        : (input.subsystemId ?? subsystemIds[0] ?? null);

    const now = Date.now();
    const id = crypto.randomUUID();
    const metadata = input.metadata ?? input.customFields ?? {};
    const description = input.description !== undefined ? input.description : (input.desc ?? null);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO did_alters (
            id, name, display_name, pronouns, role, description, color, avatar_url, birthday,
            subsystem_id, privacy, is_archived, metadata_json, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          name,
          input.displayName ?? null,
          input.pronouns ?? null,
          input.role ?? null,
          description,
          normalizeColor(input.color, '#6366f1'),
          input.avatarUrl ?? null,
          input.birthday ?? null,
          primarySubsystemId,
          normalizePrivacy(input.privacy),
          input.isArchived ? 1 : 0,
          JSON.stringify(metadata),
          now,
          now,
        );

      const insertMemberSub = this.db.prepare(
        `INSERT OR IGNORE INTO did_subsystem_members (subsystem_id, member_id) VALUES (?, ?)`,
      );
      for (const sId of subsystemIds) {
        insertMemberSub.run(sId, id);
      }
    });

    return this.getAlter(id)!;
  }

  updateAlter(id: string, input: UpdateDidAlterRequest): DidAlter {
    const existing = this.getAlter(id);
    if (!existing) {
      throw new DidNotFoundError(`Alter not found: ${id}`);
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName) {
      throw new DidValidationError('Alter name cannot be empty');
    }

    let nextSubsystemId = existing.subsystemId;
    let nextSubsystemIds = existing.subsystemIds ?? [];

    if (input.subsystemIds !== undefined) {
      nextSubsystemIds = dedupeStrings(input.subsystemIds);
      this.assertSubsystemsExist(nextSubsystemIds);
      if (input.subsystemId === undefined) {
        nextSubsystemId = nextSubsystemIds[0] ?? null;
      }
    }

    if (input.subsystemId !== undefined) {
      if (input.subsystemId === null) {
        nextSubsystemId = null;
        if (input.subsystemIds === undefined) {
          nextSubsystemIds = [];
        }
      } else {
        this.assertSubsystemsExist([input.subsystemId]);
        nextSubsystemId = input.subsystemId;
        if (input.subsystemIds === undefined) {
          nextSubsystemIds = dedupeStrings([input.subsystemId]);
        } else if (!nextSubsystemIds.includes(input.subsystemId)) {
          nextSubsystemIds = dedupeStrings([input.subsystemId, ...nextSubsystemIds]);
        }
      }
    }

    const nextDescription =
      input.description !== undefined
        ? input.description
        : input.desc !== undefined
          ? input.desc
          : existing.description;

    const nextMetadata =
      input.metadata !== undefined
        ? input.metadata
        : input.customFields !== undefined
          ? input.customFields
          : existing.metadata;

    const now = Date.now();
    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE did_alters SET
            name = ?, display_name = ?, pronouns = ?, role = ?, description = ?,
            color = ?, avatar_url = ?, birthday = ?, subsystem_id = ?, privacy = ?,
            is_archived = ?, metadata_json = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextName,
          input.displayName !== undefined ? input.displayName : (existing.displayName ?? null),
          input.pronouns !== undefined ? input.pronouns : existing.pronouns,
          input.role !== undefined ? input.role : existing.role,
          nextDescription,
          input.color !== undefined ? normalizeColor(input.color, existing.color) : existing.color,
          input.avatarUrl !== undefined ? input.avatarUrl : existing.avatarUrl,
          input.birthday !== undefined ? input.birthday : (existing.birthday ?? null),
          nextSubsystemId,
          input.privacy !== undefined ? normalizePrivacy(input.privacy) : (existing.privacy ?? 'private'),
          input.isArchived !== undefined ? (input.isArchived ? 1 : 0) : existing.isArchived ? 1 : 0,
          JSON.stringify(nextMetadata),
          now,
          id,
        );

      if (input.subsystemId !== undefined || input.subsystemIds !== undefined) {
        this.db.prepare(`DELETE FROM did_subsystem_members WHERE member_id = ?`).run(id);
        const ins = this.db.prepare(
          `INSERT OR IGNORE INTO did_subsystem_members (subsystem_id, member_id) VALUES (?, ?)`,
        );
        for (const sId of nextSubsystemIds) {
          ins.run(sId, id);
        }
      }
    });

    return this.getAlter(id)!;
  }

  deleteAlter(id: string): boolean {
    return runInTransaction(this.db, () => {
      const res = this.db.prepare(`DELETE FROM did_alters WHERE id = ?`).run(id);
      if (Number(res.changes) === 0) return false;

      const now = Date.now();
      const activeRows = this.db
        .prepare(`SELECT * FROM did_switches WHERE end_time_ms IS NULL`)
        .all() as unknown as SwitchRow[];

      const closeStmt = this.db.prepare(
        `UPDATE did_switches SET member_ids_json = ?, end_time_ms = ?, updated_at_ms = ? WHERE id = ?`,
      );
      const updateMembersStmt = this.db.prepare(
        `UPDATE did_switches SET member_ids_json = ?, updated_at_ms = ? WHERE id = ?`,
      );

      for (const row of activeRows) {
        const sw = this.mapSwitchRow(row);
        if (!sw.memberIds.includes(id)) continue;

        const remainingMembers = sw.memberIds.filter((mId) => mId !== id);
        const remainingCustomFronts = sw.customFrontIds ?? [];
        const nextMembersJson = JSON.stringify(remainingMembers);
        if (remainingMembers.length === 0 && remainingCustomFronts.length === 0) {
          closeStmt.run(nextMembersJson, now, now, sw.id);
        } else {
          updateMembersStmt.run(nextMembersJson, now, sw.id);
        }
      }

      return true;
    });
  }

  // ==================== Subsystems ====================

  listSubsystems(): DidSubsystem[] {
    const rows = this.db
      .prepare(`SELECT * FROM did_subsystems ORDER BY name COLLATE NOCASE ASC, created_at_ms ASC`)
      .all() as unknown as SubsystemRow[];
    const subMembersMap = this.getSubsystemMembersMap();
    const primaryRows = this.db
      .prepare(`SELECT id, subsystem_id FROM did_alters WHERE subsystem_id IS NOT NULL`)
      .all() as unknown as Array<{ id: string; subsystem_id: string }>;

    for (const r of primaryRows) {
      const list = subMembersMap.get(r.subsystem_id);
      if (list) {
        if (!list.includes(r.id)) list.push(r.id);
      } else {
        subMembersMap.set(r.subsystem_id, [r.id]);
      }
    }

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      color: r.color,
      emoji: r.emoji,
      parentSubsystemId: r.parent_subsystem_id,
      memberIds: subMembersMap.get(r.id) ?? [],
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  getSubsystem(id: string): DidSubsystem | null {
    return this.listSubsystems().find((s) => s.id === id) ?? null;
  }

  createSubsystem(input: CreateDidSubsystemRequest): DidSubsystem {
    const name = input.name.trim();
    if (!name) {
      throw new DidValidationError('Subsystem name is required');
    }
    if (input.parentSubsystemId) {
      this.assertSubsystemsExist([input.parentSubsystemId]);
    }
    const memberIds = dedupeStrings(input.memberIds ?? []);
    this.assertMembersExist(memberIds);

    const id = crypto.randomUUID();
    const now = Date.now();
    const description = input.description !== undefined ? input.description : (input.desc ?? null);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO did_subsystems (
            id, name, description, color, emoji, parent_subsystem_id, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          name,
          description,
          normalizeColor(input.color, '#6366f1'),
          input.emoji ?? null,
          input.parentSubsystemId ?? null,
          now,
          now,
        );

      const ins = this.db.prepare(
        `INSERT OR IGNORE INTO did_subsystem_members (subsystem_id, member_id) VALUES (?, ?)`,
      );
      const updAlter = this.db.prepare(
        `UPDATE did_alters SET subsystem_id = COALESCE(subsystem_id, ?) WHERE id = ?`,
      );
      for (const mId of memberIds) {
        ins.run(id, mId);
        updAlter.run(id, mId);
      }
    });

    return this.getSubsystem(id)!;
  }

  updateSubsystem(id: string, input: UpdateDidSubsystemRequest): DidSubsystem {
    const existing = this.getSubsystem(id);
    if (!existing) {
      throw new DidNotFoundError(`Subsystem not found: ${id}`);
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName) {
      throw new DidValidationError('Subsystem name cannot be empty');
    }
    if (input.parentSubsystemId) {
      if (input.parentSubsystemId === id) {
        throw new DidValidationError('Subsystem cannot be its own parent');
      }
      this.assertSubsystemsExist([input.parentSubsystemId]);
    }
    if (input.memberIds !== undefined) {
      this.assertMembersExist(dedupeStrings(input.memberIds));
    }

    const nextDescription =
      input.description !== undefined
        ? input.description
        : input.desc !== undefined
          ? input.desc
          : existing.description;

    const now = Date.now();
    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE did_subsystems SET
            name = ?, description = ?, color = ?, emoji = ?, parent_subsystem_id = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          nextName,
          nextDescription,
          input.color !== undefined ? normalizeColor(input.color, existing.color) : existing.color,
          input.emoji !== undefined ? input.emoji : (existing.emoji ?? null),
          input.parentSubsystemId !== undefined ? input.parentSubsystemId : existing.parentSubsystemId,
          now,
          id,
        );

      if (input.memberIds !== undefined) {
        const nextMembers = dedupeStrings(input.memberIds);
        const nextMemberSet = new Set(nextMembers);
        const primaryRows = this.db
          .prepare(`SELECT id FROM did_alters WHERE subsystem_id = ?`)
          .all(id) as unknown as Array<{ id: string }>;

        this.db.prepare(`DELETE FROM did_subsystem_members WHERE subsystem_id = ?`).run(id);
        const ins = this.db.prepare(
          `INSERT OR IGNORE INTO did_subsystem_members (subsystem_id, member_id) VALUES (?, ?)`,
        );
        const setPrimaryIfNull = this.db.prepare(
          `UPDATE did_alters SET subsystem_id = COALESCE(subsystem_id, ?) WHERE id = ?`,
        );
        for (const mId of nextMembers) {
          ins.run(id, mId);
          setPrimaryIfNull.run(id, mId);
        }

        const findFallbackSub = this.db.prepare(
          `SELECT subsystem_id FROM did_subsystem_members WHERE member_id = ? ORDER BY subsystem_id ASC LIMIT 1`,
        );
        const setAlterPrimarySub = this.db.prepare(
          `UPDATE did_alters SET subsystem_id = ?, updated_at_ms = ? WHERE id = ?`,
        );
        for (const row of primaryRows) {
          if (!nextMemberSet.has(row.id)) {
            const fallback = findFallbackSub.get(row.id) as unknown as
              | { subsystem_id: string }
              | undefined;
            setAlterPrimarySub.run(fallback?.subsystem_id ?? null, now, row.id);
          }
        }
      }
    });

    return this.getSubsystem(id)!;
  }

  deleteSubsystem(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM did_subsystems WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== Custom Fields & Custom Fronts ====================

  listCustomFields(): DidCustomField[] {
    const rows = this.db
      .prepare(`SELECT * FROM did_custom_fields ORDER BY sort_order ASC, name COLLATE NOCASE ASC`)
      .all() as unknown as Array<{
      id: string;
      name: string;
      field_type: number;
      sort_order: number;
      created_at_ms: number;
      updated_at_ms: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: Number(r.field_type),
      order: Number(r.sort_order),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  upsertCustomField(input: {
    id?: string;
    name: string;
    type?: number;
    order?: number;
  }): DidCustomField {
    const name = input.name.trim();
    if (!name) throw new DidValidationError('Custom field name is required');
    const id = input.id?.trim() || crypto.randomUUID();
    const now = Date.now();
    const existing = this.db
      .prepare(`SELECT created_at_ms FROM did_custom_fields WHERE id = ?`)
      .get(id) as unknown as { created_at_ms: number } | undefined;

    this.db
      .prepare(
        `INSERT INTO did_custom_fields (id, name, field_type, sort_order, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           field_type = excluded.field_type,
           sort_order = excluded.sort_order,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(id, name, input.type ?? 0, input.order ?? 0, existing?.created_at_ms ?? now, now);

    return this.listCustomFields().find((f) => f.id === id)!;
  }

  deleteCustomField(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM did_custom_fields WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  listCustomFronts(): DidCustomFront[] {
    const rows = this.db
      .prepare(`SELECT * FROM did_custom_fronts ORDER BY name COLLATE NOCASE ASC`)
      .all() as unknown as Array<{
      id: string;
      name: string;
      color: string;
      description: string | null;
      avatar_url: string | null;
      created_at_ms: number;
      updated_at_ms: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      description: r.description,
      avatarUrl: r.avatar_url,
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  upsertCustomFront(input: {
    id?: string;
    name: string;
    color?: string;
    description?: string | null;
    avatarUrl?: string | null;
  }): DidCustomFront {
    const name = input.name.trim();
    if (!name) throw new DidValidationError('Custom front name is required');
    const id = input.id?.trim() || crypto.randomUUID();
    const now = Date.now();
    const existing = this.db
      .prepare(`SELECT created_at_ms FROM did_custom_fronts WHERE id = ?`)
      .get(id) as unknown as { created_at_ms: number } | undefined;

    this.db
      .prepare(
        `INSERT INTO did_custom_fronts (id, name, color, description, avatar_url, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           color = excluded.color,
           description = excluded.description,
           avatar_url = excluded.avatar_url,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        id,
        name,
        normalizeColor(input.color, '#94a3b8'),
        input.description ?? null,
        input.avatarUrl ?? null,
        existing?.created_at_ms ?? now,
        now,
      );

    return this.listCustomFronts().find((cf) => cf.id === id)!;
  }

  deleteCustomFront(id: string): boolean {
    return runInTransaction(this.db, () => {
      const res = this.db.prepare(`DELETE FROM did_custom_fronts WHERE id = ?`).run(id);
      if (Number(res.changes) === 0) return false;

      const now = Date.now();
      const activeRows = this.db
        .prepare(`SELECT * FROM did_switches WHERE end_time_ms IS NULL`)
        .all() as unknown as SwitchRow[];

      const closeStmt = this.db.prepare(
        `UPDATE did_switches SET custom_front_ids_json = ?, end_time_ms = ?, updated_at_ms = ? WHERE id = ?`,
      );
      const updateCfStmt = this.db.prepare(
        `UPDATE did_switches SET custom_front_ids_json = ?, updated_at_ms = ? WHERE id = ?`,
      );

      for (const row of activeRows) {
        const sw = this.mapSwitchRow(row);
        const existingCfIds = sw.customFrontIds ?? [];
        if (!existingCfIds.includes(id)) continue;

        const remainingCustomFronts = existingCfIds.filter((cfId) => cfId !== id);
        const nextCfJson = JSON.stringify(remainingCustomFronts);
        if (sw.memberIds.length === 0 && remainingCustomFronts.length === 0) {
          closeStmt.run(nextCfJson, now, now, sw.id);
        } else {
          updateCfStmt.run(nextCfJson, now, sw.id);
        }
      }

      return true;
    });
  }

  // ==================== Live Co-Fronting & Switches ====================

  getLiveFrontState(): DidCoFrontState {
    const rows = this.db
      .prepare(`SELECT * FROM did_switches WHERE end_time_ms IS NULL ORDER BY start_time_ms ASC, created_at_ms ASC`)
      .all() as unknown as SwitchRow[];
    const validAlterIds = new Set(
      (this.db.prepare(`SELECT id FROM did_alters`).all() as unknown as Array<{ id: string }>).map(
        (r) => r.id,
      ),
    );
    const validCustomFrontIds = new Set(
      (
        this.db.prepare(`SELECT id FROM did_custom_fronts`).all() as unknown as Array<{
          id: string;
        }>
      ).map((r) => r.id),
    );

    const activeSwitches = rows
      .map((r) => {
        const mapped = this.mapSwitchRow(r);
        return {
          ...mapped,
          memberIds: mapped.memberIds.filter((mId) => validAlterIds.has(mId)),
          customFrontIds: (mapped.customFrontIds ?? []).filter((cfId) =>
            validCustomFrontIds.has(cfId),
          ),
        };
      })
      .filter((sw) => sw.memberIds.length > 0 || (sw.customFrontIds?.length ?? 0) > 0);

    const activeMemberIds = dedupeStrings(activeSwitches.flatMap((s) => s.memberIds));
    const customFrontIds = dedupeStrings(activeSwitches.flatMap((s) => s.customFrontIds ?? []));
    const customStatus = activeSwitches.find((s) => s.customStatus)?.customStatus ?? null;
    const note = activeSwitches.find((s) => s.note)?.note ?? null;
    const startedAtMs =
      activeSwitches.length > 0
        ? Math.min(...activeSwitches.map((s) => s.startTimeMs))
        : null;

    return {
      activeSwitches,
      activeMemberIds,
      customFrontIds,
      customStatus,
      note,
      startedAtMs,
    };
  }

  setLiveFront(input: SetDidFrontRequest): DidCoFrontState {
    const desiredMembers = dedupeStrings(input.memberIds ?? []);
    const desiredCustomFronts = dedupeStrings(input.customFrontIds ?? []);
    this.assertMembersExist(desiredMembers);
    this.assertCustomFrontsExist(desiredCustomFronts);

    const now = Date.now();
    const desiredMemberSet = new Set(desiredMembers);
    const customStatus = input.customStatus !== undefined ? input.customStatus : null;
    const note = input.note !== undefined ? input.note : null;

    runInTransaction(this.db, () => {
      const activeRows = this.db
        .prepare(`SELECT * FROM did_switches WHERE end_time_ms IS NULL ORDER BY start_time_ms ASC`)
        .all() as unknown as SwitchRow[];

      const keptMembers = new Set<string>();
      let keptCustomOnly = false;

      const closeStmt = this.db.prepare(
        `UPDATE did_switches SET end_time_ms = ?, updated_at_ms = ? WHERE id = ?`,
      );
      const updateMetaStmt = this.db.prepare(
        `UPDATE did_switches SET custom_front_ids_json = ?, custom_status = ?, note = ?, updated_at_ms = ? WHERE id = ?`,
      );

      for (const row of activeRows) {
        const sw = this.mapSwitchRow(row);
        if (sw.memberIds.length === 1) {
          const mId = sw.memberIds[0]!;
          if (desiredMemberSet.has(mId) && !keptMembers.has(mId)) {
            keptMembers.add(mId);
            updateMetaStmt.run(
              JSON.stringify(desiredCustomFronts),
              customStatus,
              note,
              now,
              sw.id,
            );
          } else {
            closeStmt.run(now, now, sw.id);
          }
        } else if (sw.memberIds.length > 1) {
          const allMatch =
            sw.memberIds.length === desiredMemberSet.size &&
            sw.memberIds.every((mId) => desiredMemberSet.has(mId));
          if (allMatch) {
            for (const mId of sw.memberIds) keptMembers.add(mId);
            updateMetaStmt.run(
              JSON.stringify(desiredCustomFronts),
              customStatus,
              note,
              now,
              sw.id,
            );
          } else {
            closeStmt.run(now, now, sw.id);
          }
        } else {
          // Custom-front-only active row
          if (desiredMembers.length === 0 && desiredCustomFronts.length > 0 && !keptCustomOnly) {
            keptCustomOnly = true;
            updateMetaStmt.run(
              JSON.stringify(desiredCustomFronts),
              customStatus,
              note,
              now,
              sw.id,
            );
          } else {
            closeStmt.run(now, now, sw.id);
          }
        }
      }

      const insertStmt = this.db.prepare(
        `INSERT INTO did_switches (
          id, member_ids_json, custom_front_ids_json, custom_status, note,
          start_time_ms, end_time_ms, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      );

      for (const mId of desiredMembers) {
        if (!keptMembers.has(mId)) {
          insertStmt.run(
            crypto.randomUUID(),
            JSON.stringify([mId]),
            JSON.stringify(desiredCustomFronts),
            customStatus,
            note,
            now,
            now,
            now,
          );
        }
      }

      if (desiredMembers.length === 0 && desiredCustomFronts.length > 0 && !keptCustomOnly) {
        insertStmt.run(
          crypto.randomUUID(),
          '[]',
          JSON.stringify(desiredCustomFronts),
          customStatus,
          note,
          now,
          now,
          now,
        );
      }
    });

    return this.getLiveFrontState();
  }

  addToFront(input: {
    memberId?: string;
    customFrontId?: string;
    customStatus?: string | null;
    note?: string | null;
  }): DidCoFrontState {
    const current = this.getLiveFrontState();
    const memberIds = input.memberId
      ? dedupeStrings([...current.activeMemberIds, input.memberId])
      : current.activeMemberIds;
    const customFrontIds = input.customFrontId
      ? dedupeStrings([...current.customFrontIds, input.customFrontId])
      : current.customFrontIds;

    return this.setLiveFront({
      memberIds,
      customFrontIds,
      customStatus: input.customStatus !== undefined ? input.customStatus : current.customStatus,
      note: input.note !== undefined ? input.note : current.note,
    });
  }

  removeFromFront(input: { memberId?: string; customFrontId?: string }): DidCoFrontState {
    const current = this.getLiveFrontState();
    const memberIds = input.memberId
      ? current.activeMemberIds.filter((id) => id !== input.memberId)
      : current.activeMemberIds;
    const customFrontIds = input.customFrontId
      ? current.customFrontIds.filter((id) => id !== input.customFrontId)
      : current.customFrontIds;

    return this.setLiveFront({
      memberIds,
      customFrontIds,
      customStatus: current.customStatus,
      note: current.note,
    });
  }

  listSwitches(filters?: {
    fromMs?: number | null;
    toMs?: number | null;
    memberId?: string;
    subsystemId?: string;
    limit?: number;
  }): DidFrontSwitch[] {
    const conditions: string[] = [];
    const args: Array<string | number> = [];

    if (filters?.toMs !== undefined && filters.toMs !== null) {
      conditions.push(`start_time_ms <= ?`);
      args.push(filters.toMs);
    }
    if (filters?.fromMs !== undefined && filters.fromMs !== null) {
      const nowMs = Date.now();
      conditions.push(`(end_time_ms >= ? OR (end_time_ms IS NULL AND ? <= ?))`);
      args.push(filters.fromMs, filters.fromMs, nowMs);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM did_switches ${whereClause} ORDER BY start_time_ms DESC, created_at_ms DESC`)
      .all(...args) as unknown as SwitchRow[];

    let switches = rows.map((r) => this.mapSwitchRow(r));

    if (filters?.memberId) {
      switches = switches.filter((sw) => sw.memberIds.includes(filters.memberId!));
    }

    if (filters?.subsystemId) {
      const alters = this.listAlters({ subsystemId: filters.subsystemId, includeArchived: true });
      const memberSet = new Set(alters.map((a) => a.id));
      switches = switches.filter((sw) => sw.memberIds.some((mId) => memberSet.has(mId)));
    }

    if (filters?.limit && filters.limit > 0) {
      switches = switches.slice(0, filters.limit);
    }

    return switches;
  }

  createSwitch(input: CreateDidSwitchRequest): DidFrontSwitch {
    const memberIds = dedupeStrings(input.memberIds ?? []);
    const customFrontIds = dedupeStrings(input.customFrontIds ?? []);
    if (memberIds.length === 0 && customFrontIds.length === 0) {
      throw new DidValidationError('At least one memberId or customFrontId is required');
    }
    if (!Number.isFinite(input.startTimeMs) || input.startTimeMs < 0) {
      throw new DidValidationError('startTimeMs must be a valid non-negative timestamp');
    }
    const endTimeMs = input.endTimeMs !== undefined ? input.endTimeMs : null;
    if (endTimeMs !== null) {
      if (!Number.isFinite(endTimeMs) || endTimeMs < input.startTimeMs) {
        throw new DidValidationError('endTimeMs cannot be earlier than startTimeMs');
      }
    }

    this.assertMembersExist(memberIds);
    this.assertCustomFrontsExist(customFrontIds);

    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO did_switches (
          id, member_ids_json, custom_front_ids_json, custom_status, note,
          start_time_ms, end_time_ms, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        JSON.stringify(memberIds),
        JSON.stringify(customFrontIds),
        input.customStatus ?? null,
        input.note ?? null,
        Math.trunc(input.startTimeMs),
        endTimeMs !== null ? Math.trunc(endTimeMs) : null,
        now,
        now,
      );

    const row = this.db
      .prepare(`SELECT * FROM did_switches WHERE id = ?`)
      .get(id) as unknown as SwitchRow;
    return this.mapSwitchRow(row);
  }

  updateSwitch(
    id: string,
    input: Partial<CreateDidSwitchRequest>,
  ): DidFrontSwitch {
    const existingRow = this.db
      .prepare(`SELECT * FROM did_switches WHERE id = ?`)
      .get(id) as unknown as SwitchRow | undefined;
    if (!existingRow) {
      throw new DidNotFoundError(`Switch not found: ${id}`);
    }
    const existing = this.mapSwitchRow(existingRow);

    const nextMemberIds =
      input.memberIds !== undefined ? dedupeStrings(input.memberIds) : existing.memberIds;
    const nextCustomFrontIds =
      input.customFrontIds !== undefined
        ? dedupeStrings(input.customFrontIds)
        : (existing.customFrontIds ?? []);

    if (nextMemberIds.length === 0 && nextCustomFrontIds.length === 0) {
      throw new DidValidationError('At least one memberId or customFrontId is required');
    }

    const nextStart = input.startTimeMs !== undefined ? input.startTimeMs : existing.startTimeMs;
    const nextEnd = input.endTimeMs !== undefined ? input.endTimeMs : existing.endTimeMs;

    if (!Number.isFinite(nextStart) || nextStart < 0) {
      throw new DidValidationError('startTimeMs must be a valid non-negative timestamp');
    }
    if (nextEnd !== null && (!Number.isFinite(nextEnd) || nextEnd < nextStart)) {
      throw new DidValidationError('endTimeMs cannot be earlier than startTimeMs');
    }

    this.assertMembersExist(nextMemberIds);
    this.assertCustomFrontsExist(nextCustomFrontIds);

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE did_switches SET
          member_ids_json = ?, custom_front_ids_json = ?, custom_status = ?, note = ?,
          start_time_ms = ?, end_time_ms = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        JSON.stringify(nextMemberIds),
        JSON.stringify(nextCustomFrontIds),
        input.customStatus !== undefined ? input.customStatus : existing.customStatus,
        input.note !== undefined ? input.note : existing.note,
        Math.trunc(nextStart),
        nextEnd !== null ? Math.trunc(nextEnd) : null,
        now,
        id,
      );

    const updated = this.db
      .prepare(`SELECT * FROM did_switches WHERE id = ?`)
      .get(id) as unknown as SwitchRow;
    return this.mapSwitchRow(updated);
  }

  deleteSwitch(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM did_switches WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== Journals ====================

  listJournals(filters?: {
    memberId?: string;
    tag?: string;
    includePrivate?: boolean;
  }): DidJournalEntry[] {
    const includePrivate = filters?.includePrivate ?? true;
    const whereClause = includePrivate ? '' : 'WHERE is_private = 0';
    const rows = this.db
      .prepare(`SELECT * FROM did_journals ${whereClause} ORDER BY created_at_ms DESC`)
      .all() as unknown as JournalRow[];

    let journals = rows.map((r) => this.mapJournalRow(r));
    if (filters?.memberId) {
      journals = journals.filter((j) => j.authorMemberIds.includes(filters.memberId!));
    }
    if (filters?.tag) {
      const needle = filters.tag.trim().toLowerCase();
      journals = journals.filter((j) => j.tags.some((t) => t.toLowerCase() === needle));
    }
    return journals;
  }

  getJournal(id: string): DidJournalEntry | null {
    const row = this.db
      .prepare(`SELECT * FROM did_journals WHERE id = ?`)
      .get(id) as unknown as JournalRow | undefined;
    return row ? this.mapJournalRow(row) : null;
  }

  getAuthorNamesForJournal(authorMemberIds: string[]): string[] {
    if (authorMemberIds.length === 0) return [];
    const alters = this.listAlters({ includeArchived: true });
    const nameMap = new Map(alters.map((a) => [a.id, a.name]));
    return authorMemberIds.map((id) => nameMap.get(id) ?? id);
  }

  createJournal(input: CreateDidJournalRequest): DidJournalEntry {
    const title = input.title.trim();
    if (!title) throw new DidValidationError('Journal title is required');

    const providedAuthors =
      input.authorMemberIds !== undefined
        ? input.authorMemberIds
        : input.fronterIds !== undefined
          ? input.fronterIds
          : undefined;

    const authorMemberIds =
      providedAuthors !== undefined
        ? dedupeStrings(providedAuthors)
        : this.getLiveFrontState().activeMemberIds;

    if (providedAuthors !== undefined) {
      this.assertMembersExist(authorMemberIds);
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    const tags = dedupeStrings(input.tags ?? []);
    const vaultRelPath = formatJournalRelPath(id);

    this.db
      .prepare(
        `INSERT INTO did_journals (
          id, author_member_ids_json, title, content, tags_json, mood, is_private,
          vault_rel_path, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        JSON.stringify(authorMemberIds),
        title,
        input.content,
        JSON.stringify(tags),
        input.mood ?? null,
        input.isPrivate ? 1 : 0,
        vaultRelPath,
        now,
        now,
      );

    return this.getJournal(id)!;
  }

  updateJournal(id: string, input: UpdateDidJournalRequest): DidJournalEntry {
    const existing = this.getJournal(id);
    if (!existing) {
      throw new DidNotFoundError(`Journal not found: ${id}`);
    }

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) throw new DidValidationError('Journal title cannot be empty');

    const providedAuthors =
      input.authorMemberIds !== undefined
        ? input.authorMemberIds
        : input.fronterIds !== undefined
          ? input.fronterIds
          : undefined;

    const nextAuthors =
      providedAuthors !== undefined ? dedupeStrings(providedAuthors) : existing.authorMemberIds;
    if (providedAuthors !== undefined) {
      this.assertMembersExist(nextAuthors);
    }

    const nextTags = input.tags !== undefined ? dedupeStrings(input.tags) : existing.tags;
    const vaultRelPath = existing.vaultRelPath ?? formatJournalRelPath(id);
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE did_journals SET
          author_member_ids_json = ?, title = ?, content = ?, tags_json = ?,
          mood = ?, is_private = ?, vault_rel_path = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        JSON.stringify(nextAuthors),
        nextTitle,
        input.content !== undefined ? input.content : existing.content,
        JSON.stringify(nextTags),
        input.mood !== undefined ? input.mood : existing.mood,
        input.isPrivate !== undefined ? (input.isPrivate ? 1 : 0) : existing.isPrivate ? 1 : 0,
        vaultRelPath,
        now,
        id,
      );

    return this.getJournal(id)!;
  }

  deleteJournal(id: string): { deleted: boolean; vaultRelPath: string | null } {
    const existing = this.getJournal(id);
    if (!existing) return { deleted: false, vaultRelPath: null };
    const res = this.db.prepare(`DELETE FROM did_journals WHERE id = ?`).run(id);
    return {
      deleted: Number(res.changes) > 0,
      vaultRelPath: existing.vaultRelPath ?? null,
    };
  }

  // ==================== Polls ====================

  private hydratePoll(row: PollRow): DidPoll {
    const optionRows = this.db
      .prepare(`SELECT * FROM did_poll_options WHERE poll_id = ? ORDER BY sort_order ASC`)
      .all(row.id) as unknown as PollOptionRow[];
    const voteRows = this.db
      .prepare(`SELECT * FROM did_poll_votes WHERE poll_id = ? ORDER BY voted_at_ms ASC`)
      .all(row.id) as unknown as PollVoteRow[];

    const options: DidPollOption[] = optionRows.map((o) => ({
      id: o.id,
      label: o.label,
    }));
    const votes: DidPollVote[] = voteRows.map((v) => ({
      memberId: v.member_id,
      optionId: v.option_id,
      comment: v.comment,
      votedAtMs: Number(v.voted_at_ms),
    }));

    return {
      id: row.id,
      question: row.question,
      description: row.description,
      allowMultiple: Boolean(row.allow_multiple),
      isClosed: Boolean(row.is_closed),
      options,
      votes,
      createdAtMs: Number(row.created_at_ms),
      expiresAtMs: row.expires_at_ms !== null ? Number(row.expires_at_ms) : null,
    };
  }

  listPolls(): DidPoll[] {
    const rows = this.db
      .prepare(`SELECT * FROM did_polls ORDER BY created_at_ms DESC`)
      .all() as unknown as PollRow[];
    return rows.map((r) => this.hydratePoll(r));
  }

  getPoll(id: string): DidPoll | null {
    const row = this.db
      .prepare(`SELECT * FROM did_polls WHERE id = ?`)
      .get(id) as unknown as PollRow | undefined;
    return row ? this.hydratePoll(row) : null;
  }

  createPoll(input: CreateDidPollRequest): DidPoll {
    const question = (input.question ?? input.name ?? '').trim();
    if (!question) {
      throw new DidValidationError('Poll question is required');
    }
    if (!Array.isArray(input.options) || input.options.length === 0) {
      throw new DidValidationError('Poll must have at least one option');
    }

    const seenOptionIds = new Set<string>();
    const normalizedOptions = input.options.map((opt) => {
      let optId: string;
      let label: string;
      if (typeof opt === 'string') {
        label = opt.trim();
        if (!label) throw new DidValidationError('Poll option label cannot be empty');
        optId = crypto.randomUUID();
      } else {
        label = opt.label.trim();
        if (!label) throw new DidValidationError('Poll option label cannot be empty');
        optId = opt.id?.trim() || crypto.randomUUID();
      }
      if (seenOptionIds.has(optId)) {
        throw new DidValidationError(`Duplicate poll option ID: ${optId}`);
      }
      seenOptionIds.add(optId);
      return { id: optId, label };
    });

    if (normalizedOptions.length > 0) {
      const placeholders = normalizedOptions.map(() => '?').join(', ');
      const existingOpts = this.db
        .prepare(`SELECT id FROM did_poll_options WHERE id IN (${placeholders})`)
        .all(...normalizedOptions.map((o) => o.id)) as unknown as Array<{ id: string }>;
      if (existingOpts.length > 0) {
        throw new DidValidationError(
          `Poll option ID already exists: ${existingOpts.map((o) => o.id).join(', ')}`,
        );
      }
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    const description = input.description !== undefined ? input.description : (input.desc ?? null);

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO did_polls (
            id, question, description, allow_multiple, is_closed, created_at_ms, expires_at_ms
          ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          id,
          question,
          description,
          input.allowMultiple ? 1 : 0,
          now,
          input.expiresAtMs ?? null,
        );

      const insOpt = this.db.prepare(
        `INSERT INTO did_poll_options (id, poll_id, label, sort_order) VALUES (?, ?, ?, ?)`,
      );
      normalizedOptions.forEach((opt, idx) => {
        insOpt.run(opt.id, id, opt.label, idx);
      });
    });

    return this.getPoll(id)!;
  }

  updatePoll(
    id: string,
    input: { question?: string; description?: string | null; isClosed?: boolean; expiresAtMs?: number | null },
  ): DidPoll {
    const existing = this.getPoll(id);
    if (!existing) throw new DidNotFoundError(`Poll not found: ${id}`);

    const nextQuestion = input.question !== undefined ? input.question.trim() : existing.question;
    if (!nextQuestion) throw new DidValidationError('Poll question cannot be empty');

    this.db
      .prepare(
        `UPDATE did_polls SET question = ?, description = ?, is_closed = ?, expires_at_ms = ? WHERE id = ?`,
      )
      .run(
        nextQuestion,
        input.description !== undefined ? input.description : existing.description,
        input.isClosed !== undefined ? (input.isClosed ? 1 : 0) : existing.isClosed ? 1 : 0,
        input.expiresAtMs !== undefined ? input.expiresAtMs : existing.expiresAtMs,
        id,
      );

    return this.getPoll(id)!;
  }

  votePoll(pollId: string, input: VoteDidPollRequest): DidPoll {
    const poll = this.getPoll(pollId);
    if (!poll) throw new DidNotFoundError(`Poll not found: ${pollId}`);
    if (poll.isClosed) {
      throw new DidValidationError('Poll is closed');
    }
    if (poll.expiresAtMs !== null && poll.expiresAtMs <= Date.now()) {
      throw new DidValidationError('Poll has expired');
    }

    this.assertMembersExist([input.memberId]);

    const selector = (input.optionId ?? input.option ?? '').trim();
    if (!selector) {
      throw new DidValidationError('optionId or option is required');
    }

    const matchedOption =
      poll.options.find((o) => o.id === selector) ??
      poll.options.find((o) => o.label === selector) ??
      poll.options.find((o) => o.label.toLowerCase() === selector.toLowerCase());

    if (!matchedOption) {
      throw new DidValidationError(`Invalid poll option: ${selector}`);
    }

    const now = Date.now();
    runInTransaction(this.db, () => {
      if (!poll.allowMultiple) {
        this.db
          .prepare(`DELETE FROM did_poll_votes WHERE poll_id = ? AND member_id = ?`)
          .run(pollId, input.memberId);
      }

      this.db
        .prepare(
          `INSERT INTO did_poll_votes (id, poll_id, member_id, option_id, comment, voted_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(poll_id, member_id, option_id) DO UPDATE SET
             comment = excluded.comment,
             voted_at_ms = excluded.voted_at_ms`,
        )
        .run(
          crypto.randomUUID(),
          pollId,
          input.memberId,
          matchedOption.id,
          input.comment ?? null,
          now,
        );
    });

    return this.getPoll(pollId)!;
  }

  deletePoll(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM did_polls WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }
}
