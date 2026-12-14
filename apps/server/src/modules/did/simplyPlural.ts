import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  DidPrivacyLevel,
  SimplyPluralExportBundle,
  SimplyPluralImportReport,
} from '@adstratica/shared';
import {
  DidRepository,
  DidValidationError,
  formatJournalRelPath,
  normalizeColor,
  runInTransaction,
} from './repository.js';

interface NormalizedCustomField {
  id: string;
  name: string;
  type: number;
  order: number;
}

interface NormalizedGroup {
  id: string;
  name: string;
  description: string | null;
  color: string;
  emoji: string | null;
  parentSubsystemId: string | null;
  members: string[];
  hasMembersField: boolean;
  hasParentField: boolean;
}

interface NormalizedMember {
  id: string;
  name: string;
  displayName: string | null;
  pronouns: string | null;
  role: string | null;
  description: string | null;
  color: string;
  avatarUrl: string | null;
  birthday: string | null;
  privacy: DidPrivacyLevel | null;
  metadata: Record<string, unknown>;
  groupIds: string[];
  isArchived: boolean;
  hasGroupField: boolean;
  hasMetadataField: boolean;
  hasArchivedField: boolean;
}

interface NormalizedCustomFront {
  id: string;
  name: string;
  color: string;
  description: string | null;
  avatarUrl: string | null;
}

interface NormalizedSwitch {
  id: string;
  memberIds: string[];
  customFrontIds: string[];
  customStatus: string | null;
  note: string | null;
  startTimeMs: number;
  endTimeMs: number | null;
}

interface NormalizedNote {
  id: string;
  authorMemberIds: string[];
  title: string;
  content: string;
  tags: string[];
  mood: string | null;
  isPrivate: boolean;
  createdAtMs: number;
}

interface NormalizedPoll {
  id: string;
  question: string;
  description: string | null;
  allowMultiple: boolean;
  isClosed: boolean;
  expiresAtMs: number | null;
  options: Array<{ id: string; label: string }>;
  votes: Array<{
    memberId: string;
    optionSelector: string;
    comment: string | null;
    votedAtMs: number;
  }>;
}

const RECOGNIZED_KEYS = [
  'members',
  'groups',
  'buckets',
  'customFields',
  'customFronts',
  'frontHistory',
  'switches',
  'fronters',
  'notes',
  'journals',
  'polls',
] as const;

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function parseOptionalPrivacy(val: unknown): DidPrivacyLevel | null {
  if (val === 'public' || val === 'private' || val === 'friends' || val === 'trusted') {
    return val;
  }
  return null;
}

function asOptionalString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    }
  }
  return Array.from(new Set(out));
}

function normalizeSectionEntries(
  rawSection: unknown,
  sectionName: string,
): Array<{ fallbackId?: string; item: Record<string, unknown> }> {
  if (rawSection === undefined) return [];
  if (Array.isArray(rawSection)) {
    return rawSection.map((el, idx) => {
      if (!isPlainObject(el)) {
        throw new DidValidationError(
          `Simply Plural "${sectionName}[${idx}]" must be an object`,
        );
      }
      return { item: el };
    });
  }
  if (isPlainObject(rawSection)) {
    return Object.entries(rawSection).map(([key, val]) => {
      if (!isPlainObject(val)) {
        throw new DidValidationError(
          `Simply Plural "${sectionName}.${key}" must be an object`,
        );
      }
      return { fallbackId: key, item: val };
    });
  }
  throw new DidValidationError(
    `Simply Plural "${sectionName}" must be an array or ID-keyed object`,
  );
}

export function parseSimplyPluralTimestampMs(
  raw: unknown,
  fieldName: string,
): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      throw new DidValidationError(`Invalid timestamp in "${fieldName}"`);
    }
    if (raw > 0 && raw < 1e12) {
      return Math.trunc(raw * 1000);
    }
    return Math.trunc(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) {
        throw new DidValidationError(`Invalid numeric timestamp in "${fieldName}"`);
      }
      return num > 0 && num < 1e12 ? Math.trunc(num * 1000) : Math.trunc(num);
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new DidValidationError(`Invalid ISO timestamp in "${fieldName}": ${trimmed}`);
    }
    return Math.trunc(parsed);
  }
  throw new DidValidationError(`Unsupported timestamp type in "${fieldName}"`);
}

function deterministicId(prefix: string, seedObj: unknown): string {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(seedObj), 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `${prefix}_${hash}`;
}

export function importSimplyPluralBundle(
  db: DatabaseSync,
  rawPayload: unknown,
): { report: SimplyPluralImportReport; journalIds: string[] } {
  if (!isPlainObject(rawPayload)) {
    throw new DidValidationError('Simply Plural payload must be a JSON object');
  }

  const hasRecognizedSection = RECOGNIZED_KEYS.some((k) => k in rawPayload);
  if (!hasRecognizedSection) {
    throw new DidValidationError(
      'Simply Plural payload contains no recognized sections (members, groups/buckets, customFields, customFronts, frontHistory/switches, notes, polls)',
    );
  }

  for (const key of RECOGNIZED_KEYS) {
    if (key in rawPayload && rawPayload[key] !== undefined) {
      const val = rawPayload[key];
      if (!Array.isArray(val) && !isPlainObject(val)) {
        throw new DidValidationError(
          `Simply Plural section "${key}" must be an array or object`,
        );
      }
    }
  }

  const warnings: string[] = [];

  // 1. Custom fields
  const customFields: NormalizedCustomField[] = normalizeSectionEntries(
    rawPayload.customFields,
    'customFields',
  ).map(({ fallbackId, item }, idx) => {
    const name = asOptionalString(item.name) ?? asOptionalString(item.fieldName);
    if (!name) {
      throw new DidValidationError(`customFields[${idx}] is missing a name`);
    }
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_cf', { name, idx });
    const rawType = item.type ?? item.fieldTypeCode ?? 0;
    const rawOrder = item.order ?? idx;
    return {
      id,
      name,
      type: typeof rawType === 'number' && Number.isFinite(rawType) ? Math.trunc(rawType) : 0,
      order: typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? Math.trunc(rawOrder) : idx,
    };
  });

  // 2. Groups / Buckets
  const rawGroups = [
    ...normalizeSectionEntries(rawPayload.groups, 'groups'),
    ...normalizeSectionEntries(rawPayload.buckets, 'buckets'),
  ];
  const groupsMap = new Map<string, NormalizedGroup>();
  rawGroups.forEach(({ fallbackId, item }, idx) => {
    const name = asOptionalString(item.name);
    if (!name) {
      throw new DidValidationError(`groups[${idx}] is missing a name`);
    }
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_grp', { name, idx });
    const existing = groupsMap.get(id);
    const hasMembersField = Array.isArray(item.members);
    const hasParentField = 'parent' in item || 'parentSubsystemId' in item;
    const members = asStringArray(item.members);
    groupsMap.set(id, {
      id,
      name,
      description: asOptionalString(item.desc) ?? asOptionalString(item.description) ?? existing?.description ?? null,
      color: normalizeColor(asOptionalString(item.color), existing?.color ?? '#6366f1'),
      emoji: asOptionalString(item.emoji) ?? existing?.emoji ?? null,
      parentSubsystemId:
        asOptionalString(item.parent) ??
        asOptionalString(item.parentSubsystemId) ??
        existing?.parentSubsystemId ??
        null,
      members: Array.from(new Set([...(existing?.members ?? []), ...members])),
      hasMembersField: Boolean(existing?.hasMembersField || hasMembersField),
      hasParentField: Boolean(existing?.hasParentField || hasParentField),
    });
  });
  const groups = Array.from(groupsMap.values());

  // 3. Members
  const members: NormalizedMember[] = normalizeSectionEntries(
    rawPayload.members,
    'members',
  ).map(({ fallbackId, item }, idx) => {
    const name = asOptionalString(item.name) ?? asOptionalString(item.displayName);
    if (!name) {
      throw new DidValidationError(`members[${idx}] is missing a name`);
    }
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_m', { name, idx });
    const hasMetadataField = isPlainObject(item.metadata) || isPlainObject(item.customFields);
    const metadata: Record<string, unknown> = isPlainObject(item.metadata)
      ? { ...item.metadata }
      : isPlainObject(item.customFields)
        ? { ...item.customFields }
        : {};
    const hasGroupField =
      'buckets' in item || 'groups' in item || 'subsystemId' in item;
    const groupIds = Array.from(
      new Set([
        ...asStringArray(item.buckets),
        ...asStringArray(item.groups),
        ...(asOptionalString(item.subsystemId) ? [asOptionalString(item.subsystemId)!] : []),
      ]),
    );
    const hasArchivedField = 'isArchived' in item || 'archived' in item;
    return {
      id,
      name,
      displayName: asOptionalString(item.displayName),
      pronouns: asOptionalString(item.pronouns),
      role: asOptionalString(item.role),
      description: asOptionalString(item.desc) ?? asOptionalString(item.description),
      color: normalizeColor(asOptionalString(item.color), '#6366f1'),
      avatarUrl: asOptionalString(item.avatarUrl) ?? asOptionalString(item.avatarUuid),
      birthday: asOptionalString(item.birthday) ?? asOptionalString(item.dob),
      privacy: parseOptionalPrivacy(item.privacy),
      metadata,
      groupIds,
      isArchived: Boolean(item.isArchived ?? item.archived ?? false),
      hasGroupField,
      hasMetadataField,
      hasArchivedField,
    };
  });

  // 4. Custom Fronts
  const customFronts: NormalizedCustomFront[] = normalizeSectionEntries(
    rawPayload.customFronts,
    'customFronts',
  ).map(({ fallbackId, item }, idx) => {
    const name = asOptionalString(item.name);
    if (!name) {
      throw new DidValidationError(`customFronts[${idx}] is missing a name`);
    }
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_cf_front', { name, idx });
    return {
      id,
      name,
      color: normalizeColor(asOptionalString(item.color), '#94a3b8'),
      description: asOptionalString(item.desc) ?? asOptionalString(item.description),
      avatarUrl: asOptionalString(item.avatarUrl) ?? asOptionalString(item.avatarUuid),
    };
  });

  // 5. Front history / switches / fronters (deduplicated by id; frontHistory takes precedence)
  const rawSwitches = [
    ...normalizeSectionEntries(rawPayload.frontHistory, 'frontHistory'),
    ...normalizeSectionEntries(rawPayload.switches, 'switches'),
    ...normalizeSectionEntries(rawPayload.fronters, 'fronters'),
  ];
  const switchesById = new Map<string, NormalizedSwitch>();
  rawSwitches.forEach(({ fallbackId, item }, idx) => {
    const startTimeMs = parseSimplyPluralTimestampMs(
      item.startTime ?? item.startTimeMs ?? item.start ?? item.timestamp,
      `switches[${idx}].startTime`,
    );
    if (startTimeMs === null) {
      throw new DidValidationError(`switches[${idx}] is missing startTime`);
    }
    const isLive = item.live === true;
    const parsedEnd = isLive
      ? null
      : parseSimplyPluralTimestampMs(
          item.endTime ?? item.endTimeMs ?? item.end,
          `switches[${idx}].endTime`,
        );
    if (parsedEnd !== null && parsedEnd < startTimeMs) {
      throw new DidValidationError(
        `switches[${idx}] has endTime earlier than startTime`,
      );
    }

    const isCustom = item.custom === true;
    const singleMember = asOptionalString(item.member);
    const listMembers = asStringArray(item.memberIds);
    const listCustomFronts = asStringArray(item.customFrontIds);

    let memberIds: string[] = [];
    let customFrontIds: string[] = [...listCustomFronts];

    if (listMembers.length > 0) {
      memberIds = listMembers;
    }
    if (singleMember) {
      if (isCustom) {
        if (!customFrontIds.includes(singleMember)) customFrontIds.push(singleMember);
      } else if (!memberIds.includes(singleMember)) {
        memberIds.push(singleMember);
      }
    }

    if (memberIds.length === 0 && customFrontIds.length === 0) {
      throw new DidValidationError(
        `switches[${idx}] has no member or customFront reference`,
      );
    }

    const customStatus = asOptionalString(item.customStatus);
    const note = asOptionalString(item.note);
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_sw', { memberIds, customFrontIds, startTimeMs, parsedEnd, customStatus });

    if (!switchesById.has(id)) {
      switchesById.set(id, {
        id,
        memberIds,
        customFrontIds,
        customStatus,
        note,
        startTimeMs,
        endTimeMs: parsedEnd,
      });
    }
  });
  const switches: NormalizedSwitch[] = Array.from(switchesById.values());

  // 6. Notes / Journals
  const rawNotes = [
    ...normalizeSectionEntries(rawPayload.notes, 'notes'),
    ...normalizeSectionEntries(rawPayload.journals, 'journals'),
  ];
  const notes: NormalizedNote[] = rawNotes.map(({ fallbackId, item }, idx) => {
    const title = asOptionalString(item.title) ?? `Imported Note ${idx + 1}`;
    const content =
      typeof item.note === 'string'
        ? item.note
        : typeof item.content === 'string'
          ? item.content
          : '';
    const authorMemberIds = Array.from(
      new Set([
        ...asStringArray(item.authorMemberIds),
        ...asStringArray(item.fronterIds),
        ...(asOptionalString(item.member) ? [asOptionalString(item.member)!] : []),
      ]),
    );
    const createdAtMs =
      parseSimplyPluralTimestampMs(
        item.date ?? item.createdAtMs ?? item.createdAt,
        `notes[${idx}].date`,
      ) ?? Date.now();
    const id =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_note', { title, authorMemberIds, createdAtMs });
    return {
      id,
      authorMemberIds,
      title,
      content,
      tags: asStringArray(item.tags),
      mood: asOptionalString(item.mood),
      isPrivate: Boolean(item.isPrivate ?? item.private ?? false),
      createdAtMs,
    };
  });

  // 7. Polls
  const polls: NormalizedPoll[] = normalizeSectionEntries(
    rawPayload.polls,
    'polls',
  ).map(({ fallbackId, item }, idx) => {
    const question = asOptionalString(item.question) ?? asOptionalString(item.name);
    if (!question) {
      throw new DidValidationError(`polls[${idx}] is missing question/name`);
    }
    const pollId =
      asOptionalString(item.id) ??
      asOptionalString(item.uid) ??
      fallbackId ??
      deterministicId('sp_poll', { question, idx });

    const rawOptions = Array.isArray(item.options) ? item.options : [];
    if (rawOptions.length === 0) {
      throw new DidValidationError(`polls[${idx}] has no options`);
    }

    const seenOptIds = new Set<string>();
    const options = rawOptions.map((opt, optIdx) => {
      let optId: string;
      let label: string;
      if (typeof opt === 'string') {
        label = opt.trim();
        if (!label) throw new DidValidationError(`polls[${idx}].options[${optIdx}] is empty`);
        optId = deterministicId(`${pollId}_opt`, { optIdx, label });
      } else if (isPlainObject(opt)) {
        label = (asOptionalString(opt.label) ?? asOptionalString(opt.name)) ?? '';
        if (!label) throw new DidValidationError(`polls[${idx}].options[${optIdx}] is missing label`);
        optId = asOptionalString(opt.id) ?? deterministicId(`${pollId}_opt`, { optIdx, label });
      } else {
        throw new DidValidationError(`polls[${idx}].options[${optIdx}] has invalid type`);
      }
      if (seenOptIds.has(optId)) {
        throw new DidValidationError(`polls[${idx}].options[${optIdx}] has duplicate option ID: ${optId}`);
      }
      seenOptIds.add(optId);
      return { id: optId, label };
    });

    const rawVotes = Array.isArray(item.votes) ? item.votes : [];
    const votes: NormalizedPoll['votes'] = [];
    rawVotes.forEach((v, vIdx) => {
      if (!isPlainObject(v)) {
        throw new DidValidationError(`polls[${idx}].votes[${vIdx}] must be an object`);
      }
      const memberId =
        asOptionalString(v.memberId) ??
        asOptionalString(v.uid) ??
        asOptionalString(v.member);
      const optionSelector =
        asOptionalString(v.optionId) ??
        asOptionalString(v.option) ??
        asOptionalString(v.vote);
      if (!memberId || !optionSelector) return;
      const votedAtMs =
        parseSimplyPluralTimestampMs(v.votedAtMs ?? v.date, `polls[${idx}].votes[${vIdx}].date`) ??
        Date.now();
      votes.push({
        memberId,
        optionSelector,
        comment: asOptionalString(v.comment),
        votedAtMs,
      });
    });

    return {
      id: pollId,
      question,
      description: asOptionalString(item.description) ?? asOptionalString(item.desc),
      allowMultiple: Boolean(item.allowMultiple ?? false),
      isClosed: Boolean(item.isClosed ?? false),
      expiresAtMs: parseSimplyPluralTimestampMs(
        item.expiresAtMs ?? item.endTime,
        `polls[${idx}].expiresAtMs`,
      ),
      options,
      votes,
    };
  });

  // Execute atomic SQLite import
  const now = Date.now();
  const importedJournalIds: string[] = [];

  runInTransaction(db, () => {
    const existingAlterRows = db
      .prepare(`SELECT id, privacy, subsystem_id, is_archived, metadata_json FROM did_alters`)
      .all() as unknown as Array<{
      id: string;
      privacy: string;
      subsystem_id: string | null;
      is_archived: number;
      metadata_json: string;
    }>;
    const existingAltersMap = new Map(existingAlterRows.map((r) => [r.id, r]));

    // 1. Custom fields
    const upsertCf = db.prepare(
      `INSERT INTO did_custom_fields (id, name, field_type, sort_order, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         field_type = excluded.field_type,
         sort_order = excluded.sort_order,
         updated_at_ms = excluded.updated_at_ms`,
    );
    for (const cf of customFields) {
      upsertCf.run(cf.id, cf.name, cf.type, cf.order, now, now);
    }

    // 2. Subsystems (without parent first to ensure FK safety, then link parents)
    const upsertSub = db.prepare(
      `INSERT INTO did_subsystems (
        id, name, description, color, emoji, parent_subsystem_id, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        color = excluded.color,
        emoji = excluded.emoji,
        updated_at_ms = excluded.updated_at_ms`,
    );
    for (const grp of groups) {
      upsertSub.run(grp.id, grp.name, grp.description, grp.color, grp.emoji, now, now);
    }
    const knownSubIds = new Set(
      (db.prepare(`SELECT id FROM did_subsystems`).all() as unknown as Array<{ id: string }>).map(
        (r) => r.id,
      ),
    );
    const setSubParent = db.prepare(`UPDATE did_subsystems SET parent_subsystem_id = ? WHERE id = ?`);
    for (const grp of groups) {
      if (!grp.hasParentField) continue;
      const validParent =
        grp.parentSubsystemId &&
        grp.parentSubsystemId !== grp.id &&
        knownSubIds.has(grp.parentSubsystemId)
          ? grp.parentSubsystemId
          : null;
      setSubParent.run(validParent, grp.id);
    }

    // Map group.members -> member -> groupIds as well
    const memberToGroups = new Map<string, Set<string>>();
    const memberHasGroupFromGroups = new Set<string>();
    for (const m of members) {
      memberToGroups.set(
        m.id,
        new Set(m.groupIds.filter((gid) => knownSubIds.has(gid))),
      );
    }
    for (const grp of groups) {
      for (const mId of grp.members) {
        memberHasGroupFromGroups.add(mId);
        const set = memberToGroups.get(mId);
        if (set) set.add(grp.id);
        else memberToGroups.set(mId, new Set([grp.id]));
      }
    }

    // 3. Members -> did_alters & did_subsystem_members
    const upsertAlter = db.prepare(
      `INSERT INTO did_alters (
        id, name, display_name, pronouns, role, description, color, avatar_url, birthday,
        subsystem_id, privacy, is_archived, metadata_json, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        display_name = excluded.display_name,
        pronouns = excluded.pronouns,
        role = excluded.role,
        description = excluded.description,
        color = excluded.color,
        avatar_url = excluded.avatar_url,
        birthday = excluded.birthday,
        subsystem_id = excluded.subsystem_id,
        privacy = excluded.privacy,
        is_archived = excluded.is_archived,
        metadata_json = excluded.metadata_json,
        updated_at_ms = excluded.updated_at_ms`,
    );
    const deleteMemberSubs = db.prepare(`DELETE FROM did_subsystem_members WHERE member_id = ?`);
    const insertMemberSub = db.prepare(
      `INSERT OR IGNORE INTO did_subsystem_members (subsystem_id, member_id) VALUES (?, ?)`,
    );

    for (const m of members) {
      const existingAlter = existingAltersMap.get(m.id);
      const hasGroupInfo = m.hasGroupField || memberHasGroupFromGroups.has(m.id);
      const validGroupIds = Array.from(memberToGroups.get(m.id) ?? []).filter((gid) =>
        knownSubIds.has(gid),
      );
      const primarySub = hasGroupInfo
        ? (validGroupIds[0] ?? null)
        : (existingAlter?.subsystem_id ?? null);
      const effectivePrivacy = m.privacy ?? existingAlter?.privacy ?? 'private';
      const effectiveArchived = m.hasArchivedField
        ? m.isArchived
          ? 1
          : 0
        : (existingAlter?.is_archived ?? 0);
      const effectiveMetadataJson = m.hasMetadataField
        ? JSON.stringify(m.metadata)
        : (existingAlter?.metadata_json ?? '{}');

      upsertAlter.run(
        m.id,
        m.name,
        m.displayName,
        m.pronouns,
        m.role,
        m.description,
        m.color,
        m.avatarUrl,
        m.birthday,
        primarySub,
        effectivePrivacy,
        effectiveArchived,
        effectiveMetadataJson,
        now,
        now,
      );
      if (hasGroupInfo) {
        deleteMemberSubs.run(m.id);
        for (const gid of validGroupIds) {
          insertMemberSub.run(gid, m.id);
        }
      }
    }

    // Sync group.members only for groups that explicitly included a members array;
    // preserve existing did_subsystem_members when groups omit the members property.
    const knownMemberIds = new Set(
      (db.prepare(`SELECT id FROM did_alters`).all() as unknown as Array<{ id: string }>).map(
        (r) => r.id,
      ),
    );
    const listSubMembers = db.prepare(
      `SELECT member_id FROM did_subsystem_members WHERE subsystem_id = ?`,
    );
    const deleteSubMember = db.prepare(
      `DELETE FROM did_subsystem_members WHERE subsystem_id = ? AND member_id = ?`,
    );
    const findFallbackSub = db.prepare(
      `SELECT subsystem_id FROM did_subsystem_members WHERE member_id = ? ORDER BY subsystem_id ASC LIMIT 1`,
    );
    const updateAlterSubIfMatches = db.prepare(
      `UPDATE did_alters SET subsystem_id = ? WHERE id = ? AND subsystem_id = ?`,
    );
    const setAlterSubIfNull = db.prepare(
      `UPDATE did_alters SET subsystem_id = COALESCE(subsystem_id, ?) WHERE id = ?`,
    );

    for (const grp of groups) {
      if (!grp.hasMembersField) continue;

      const desiredMembers = new Set(grp.members.filter((mId) => knownMemberIds.has(mId)));
      for (const m of members) {
        if (m.groupIds.includes(grp.id)) {
          desiredMembers.add(m.id);
        }
      }

      const currentRows = listSubMembers.all(grp.id) as unknown as Array<{ member_id: string }>;
      for (const row of currentRows) {
        if (!desiredMembers.has(row.member_id)) {
          deleteSubMember.run(grp.id, row.member_id);
          const fallback = findFallbackSub.get(row.member_id) as unknown as
            | { subsystem_id: string }
            | undefined;
          updateAlterSubIfMatches.run(fallback?.subsystem_id ?? null, row.member_id, grp.id);
        }
      }

      for (const mId of desiredMembers) {
        insertMemberSub.run(grp.id, mId);
        setAlterSubIfNull.run(grp.id, mId);
      }
    }

    // 4. Custom Fronts
    const upsertCustomFront = db.prepare(
      `INSERT INTO did_custom_fronts (
        id, name, color, description, avatar_url, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        color = excluded.color,
        description = excluded.description,
        avatar_url = excluded.avatar_url,
        updated_at_ms = excluded.updated_at_ms`,
    );
    for (const cf of customFronts) {
      upsertCustomFront.run(cf.id, cf.name, cf.color, cf.description, cf.avatarUrl, now, now);
    }

    // 5. Switches
    const upsertSwitch = db.prepare(
      `INSERT INTO did_switches (
        id, member_ids_json, custom_front_ids_json, custom_status, note,
        start_time_ms, end_time_ms, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        member_ids_json = excluded.member_ids_json,
        custom_front_ids_json = excluded.custom_front_ids_json,
        custom_status = excluded.custom_status,
        note = excluded.note,
        start_time_ms = excluded.start_time_ms,
        end_time_ms = excluded.end_time_ms,
        updated_at_ms = excluded.updated_at_ms`,
    );
    for (const sw of switches) {
      upsertSwitch.run(
        sw.id,
        JSON.stringify(sw.memberIds),
        JSON.stringify(sw.customFrontIds),
        sw.customStatus,
        sw.note,
        sw.startTimeMs,
        sw.endTimeMs,
        now,
        now,
      );
    }

    // 6. Notes / Journals
    const upsertJournal = db.prepare(
      `INSERT INTO did_journals (
        id, author_member_ids_json, title, content, tags_json, mood, is_private,
        vault_rel_path, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        author_member_ids_json = excluded.author_member_ids_json,
        title = excluded.title,
        content = excluded.content,
        tags_json = excluded.tags_json,
        mood = excluded.mood,
        is_private = excluded.is_private,
        vault_rel_path = excluded.vault_rel_path,
        updated_at_ms = excluded.updated_at_ms`,
    );
    for (const n of notes) {
      const relPath = formatJournalRelPath(n.id);
      upsertJournal.run(
        n.id,
        JSON.stringify(n.authorMemberIds),
        n.title,
        n.content,
        JSON.stringify(n.tags),
        n.mood,
        n.isPrivate ? 1 : 0,
        relPath,
        n.createdAtMs,
        now,
      );
      importedJournalIds.push(n.id);
    }

    // 7. Polls
    const upsertPoll = db.prepare(
      `INSERT INTO did_polls (
        id, question, description, allow_multiple, is_closed, created_at_ms, expires_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        question = excluded.question,
        description = excluded.description,
        allow_multiple = excluded.allow_multiple,
        is_closed = excluded.is_closed,
        expires_at_ms = excluded.expires_at_ms`,
    );
    const upsertPollOpt = db.prepare(
      `INSERT INTO did_poll_options (id, poll_id, label, sort_order)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         poll_id = excluded.poll_id,
         label = excluded.label,
         sort_order = excluded.sort_order`,
    );
    const deleteMemberPollVotes = db.prepare(
      `DELETE FROM did_poll_votes WHERE poll_id = ? AND member_id = ?`,
    );
    const insertPollVote = db.prepare(
      `INSERT INTO did_poll_votes (id, poll_id, member_id, option_id, comment, voted_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(poll_id, member_id, option_id) DO UPDATE SET
         comment = excluded.comment,
         voted_at_ms = excluded.voted_at_ms`,
    );

    for (const p of polls) {
      upsertPoll.run(
        p.id,
        p.question,
        p.description,
        p.allowMultiple ? 1 : 0,
        p.isClosed ? 1 : 0,
        now,
        p.expiresAtMs,
      );

      p.options.forEach((opt, idx) => {
        upsertPollOpt.run(opt.id, p.id, opt.label, idx);
      });
      const optPlaceholders = p.options.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM did_poll_options WHERE poll_id = ? AND id NOT IN (${optPlaceholders})`,
      ).run(p.id, ...p.options.map((o) => o.id));

      const resolvedVotes: Array<{
        memberId: string;
        optionId: string;
        comment: string | null;
        votedAtMs: number;
        seq: number;
      }> = [];

      p.votes.forEach((v, seq) => {
        if (!knownMemberIds.has(v.memberId)) {
          warnings.push(`Skipped poll vote for unknown member "${v.memberId}" on poll "${p.question}"`);
          return;
        }
        const matchedOpt =
          p.options.find((o) => o.id === v.optionSelector) ??
          p.options.find((o) => o.label === v.optionSelector) ??
          p.options.find((o) => o.label.toLowerCase() === v.optionSelector.toLowerCase());
        if (!matchedOpt) {
          warnings.push(`Skipped poll vote for unknown option "${v.optionSelector}" on poll "${p.question}"`);
          return;
        }
        resolvedVotes.push({
          memberId: v.memberId,
          optionId: matchedOpt.id,
          comment: v.comment,
          votedAtMs: v.votedAtMs,
          seq,
        });
      });

      let votesToApply = resolvedVotes;
      if (!p.allowMultiple) {
        const latestByMember = new Map<string, (typeof resolvedVotes)[number]>();
        for (const rv of resolvedVotes) {
          const prev = latestByMember.get(rv.memberId);
          if (
            !prev ||
            rv.votedAtMs > prev.votedAtMs ||
            (rv.votedAtMs === prev.votedAtMs && rv.seq > prev.seq)
          ) {
            latestByMember.set(rv.memberId, rv);
          }
        }
        votesToApply = Array.from(latestByMember.values());
      }

      for (const rv of votesToApply) {
        if (!p.allowMultiple) {
          deleteMemberPollVotes.run(p.id, rv.memberId);
        }
        insertPollVote.run(
          deterministicId(`${p.id}_vote`, { memberId: rv.memberId, optionId: rv.optionId }),
          p.id,
          rv.memberId,
          rv.optionId,
          rv.comment,
          rv.votedAtMs,
        );
      }
    }
  });

  return {
    report: {
      ok: true,
      importedMembers: members.length,
      importedGroups: groups.length,
      importedCustomFields: customFields.length,
      importedCustomFronts: customFronts.length,
      importedSwitches: switches.length,
      importedJournals: notes.length,
      importedPolls: polls.length,
      warnings,
    },
    journalIds: importedJournalIds,
  };
}

export function exportSimplyPluralBundle(db: DatabaseSync): SimplyPluralExportBundle {
  const repo = new DidRepository(db);
  const alters = repo.listAlters({ includeArchived: true });
  const subsystems = repo.listSubsystems();
  const customFields = repo.listCustomFields();
  const customFronts = repo.listCustomFronts();
  const switches = repo.listSwitches();
  const journals = repo.listJournals({ includePrivate: true });
  const polls = repo.listPolls();

  const members = alters.map((a) => ({
    id: a.id,
    uid: a.id,
    name: a.name,
    displayName: a.displayName ?? a.name,
    pronouns: a.pronouns,
    role: a.role,
    desc: a.description,
    description: a.description,
    color: a.color,
    avatarUrl: a.avatarUrl,
    birthday: a.birthday ?? null,
    customFields: a.metadata,
    buckets: a.subsystemIds ?? (a.subsystemId ? [a.subsystemId] : []),
    groups: a.subsystemIds ?? (a.subsystemId ? [a.subsystemId] : []),
    privacy: a.privacy ?? 'private',
    isArchived: a.isArchived,
  }));

  const groups = subsystems.map((s) => ({
    id: s.id,
    name: s.name,
    desc: s.description,
    description: s.description,
    color: s.color,
    emoji: s.emoji ?? null,
    parent: s.parentSubsystemId,
    members: s.memberIds ?? [],
  }));

  const spCustomFields = customFields.map((cf) => ({
    id: cf.id,
    name: cf.name,
    type: cf.type,
    order: cf.order,
  }));

  const spCustomFronts = customFronts.map((cf) => ({
    id: cf.id,
    name: cf.name,
    color: cf.color,
    desc: cf.description,
    avatarUrl: cf.avatarUrl,
  }));

  const spSwitches = switches.map((sw) => ({
    id: sw.id,
    memberIds: sw.memberIds,
    customFrontIds: sw.customFrontIds ?? [],
    member: sw.memberIds[0] ?? sw.customFrontIds?.[0] ?? null,
    custom: sw.memberIds.length === 0 && (sw.customFrontIds?.length ?? 0) > 0,
    live: sw.endTimeMs === null,
    startTime: sw.startTimeMs,
    endTime: sw.endTimeMs,
    startTimeMs: sw.startTimeMs,
    endTimeMs: sw.endTimeMs,
    customStatus: sw.customStatus,
    note: sw.note,
  }));

  const notes = journals.map((j) => ({
    id: j.id,
    member: j.authorMemberIds[0] ?? null,
    authorMemberIds: j.authorMemberIds,
    title: j.title,
    note: j.content,
    content: j.content,
    tags: j.tags,
    mood: j.mood,
    isPrivate: j.isPrivate,
    date: j.createdAtMs,
  }));

  const spPolls = polls.map((p) => ({
    id: p.id,
    name: p.question,
    question: p.question,
    desc: p.description,
    description: p.description,
    allowMultiple: p.allowMultiple,
    isClosed: p.isClosed,
    expiresAtMs: p.expiresAtMs,
    options: p.options,
    votes: p.votes.map((v) => ({
      uid: v.memberId,
      memberId: v.memberId,
      optionId: v.optionId,
      comment: v.comment,
      votedAtMs: v.votedAtMs,
    })),
  }));

  return {
    version: '1.0',
    exportedAtMs: Date.now(),
    members,
    groups,
    switches: spSwitches,
    frontHistory: spSwitches,
    customFields: spCustomFields,
    customFronts: spCustomFronts,
    notes,
    polls: spPolls,
  };
}
