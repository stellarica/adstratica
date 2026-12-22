import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CalendarMindspaceSourceKind,
  HydratedCalendarEventCard,
  LinkedMindspaceRefDto,
  MindspaceCalendarEventCreateInput,
  MindspaceCalendarLinkCreateRequest,
  MindspaceCalendarLinkDto,
  MindspaceCalendarLinkRole,
  MindspaceCalendarNodeUpdateRequest,
  MindspaceCalendarRef,
  MindspaceEdge,
  MindspaceNode,
  MindspacePlaceCalendarNodeRequest,
  MindspacePlaceCalendarNodeResponse,
  UnifiedCalendarEventDto,
} from '@adstratica/shared';
import { FinanceDomainError } from '../finance/mihogarImport.js';
import {
  createDeadline,
  markDoneDeadline,
  updateDeadline,
} from '../finance/service.js';
import {
  appendChoreCompletionHistory,
  computeNextChoreDueDate,
  isValidIsoDate,
  isValidTimeText,
} from '../mihogar/scheduleEngine.js';
import {
  ensureHomeRow,
  getConnection,
  nextEntityId,
  resolveActiveHomeId,
  rowToHouseholdChore,
} from '../mihogar/schema.js';
import { MindspaceError, type MindspaceService } from './service.js';

const VALID_SOURCE_KINDS = new Set<CalendarMindspaceSourceKind>([
  'mihogar_activity',
  'mihogar_task',
  'mihogar_chore',
  'mihogar_day_off',
  'finance_deadline',
]);

export function normalizeCalendarSourceKind(raw: unknown): CalendarMindspaceSourceKind {
  if (typeof raw !== 'string') {
    throw new MindspaceError(400, 'Calendar sourceKind is required', 'VALIDATION_ERROR');
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'mihogar_dayoff') {
    return 'mihogar_day_off';
  }
  if (VALID_SOURCE_KINDS.has(trimmed as CalendarMindspaceSourceKind)) {
    return trimmed as CalendarMindspaceSourceKind;
  }
  throw new MindspaceError(400, `Unsupported calendar sourceKind: ${raw}`, 'VALIDATION_ERROR');
}

export function argbIntToCssHex(argb: number | null | undefined, fallback = '#6366f1'): string {
  if (argb === null || argb === undefined || !Number.isFinite(argb)) return fallback;
  const unsigned = Number(argb) >>> 0;
  const rgb = unsigned & 0xffffff;
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function parsePositiveIntId(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function extractNodeCalendarRef(node: {
  extra?: Record<string, unknown>;
}): { ref: MindspaceCalendarRef; snapshot: Record<string, unknown> | null } | null {
  const extra = node.extra;
  if (!extra || typeof extra !== 'object') return null;
  if (extra.adstraticaKind !== 'calendar-event') return null;
  const rawRef = extra.calendarRef as Record<string, unknown> | undefined;
  if (!rawRef || typeof rawRef !== 'object') return null;
  try {
    const sourceKind = normalizeCalendarSourceKind(rawRef.sourceKind);
    const sourceId = String(rawRef.sourceId ?? '').trim();
    if (!sourceId) return null;
    const homeId =
      typeof rawRef.homeId === 'string' && rawRef.homeId.trim() ? rawRef.homeId.trim() : null;
    const snapshot =
      extra.calendarSnapshot && typeof extra.calendarSnapshot === 'object'
        ? (extra.calendarSnapshot as Record<string, unknown>)
        : null;
    return {
      ref: { sourceKind, sourceId, homeId },
      snapshot,
    };
  } catch {
    return null;
  }
}

function buildArchivedFallback(
  ref: MindspaceCalendarRef,
  fallback?: {
    title?: string | null;
    startDateIso?: string | null;
    endDateIso?: string | null;
    startTimeText?: string | null;
    endTimeText?: string | null;
    location?: string | null;
    notes?: string | null;
    colorHex?: string | null;
  } | null,
): HydratedCalendarEventCard {
  return {
    sourceKind: ref.sourceKind,
    sourceId: ref.sourceId,
    homeId: ref.homeId ?? null,
    title: fallback?.title?.trim() || `Archived Event (${ref.sourceId})`,
    startDateIso: fallback?.startDateIso?.trim() || '',
    endDateIso: fallback?.endDateIso?.trim() || null,
    startTimeText: fallback?.startTimeText?.trim() || null,
    endTimeText: fallback?.endTimeText?.trim() || null,
    isAllDay: !fallback?.startTimeText,
    location: fallback?.location ?? null,
    notes: fallback?.notes ?? null,
    status: 'archived',
    isArchived: true,
    canComplete: false,
    completed: false,
    syncState: null,
    badgeLabel: 'Archived/Deleted Event',
    colorHex: fallback?.colorHex ?? '#94a3b8',
    amountClp: null,
    currency: null,
    accountId: null,
    priority: null,
    scheduleMode: null,
  };
}

export function hydrateCalendarEvent(
  db: DatabaseSync,
  ref: MindspaceCalendarRef,
  fallback?: {
    title?: string | null;
    startDateIso?: string | null;
    endDateIso?: string | null;
    startTimeText?: string | null;
    endTimeText?: string | null;
    location?: string | null;
    notes?: string | null;
  } | null,
): HydratedCalendarEventCard {
  const sourceId = String(ref.sourceId).trim();
  const explicitHomeId = ref.homeId?.trim() || null;

  if (ref.sourceKind === 'mihogar_activity') {
    if (!tableExists(db, 'mihogar_calendar_activities')) {
      return buildArchivedFallback(ref, fallback);
    }
    const id = parsePositiveIntId(sourceId);
    if (!id) return buildArchivedFallback(ref, fallback);
    const row = (
      explicitHomeId
        ? db
            .prepare(
              `SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND activity_id = ?`,
            )
            .get(explicitHomeId, id)
        : db
            .prepare(
              `SELECT * FROM mihogar_calendar_activities
               WHERE activity_id = ?
               ORDER BY is_deleted ASC, updated_at_ms DESC LIMIT 1`,
            )
            .get(id)
    ) as Record<string, unknown> | undefined;

    if (!row) return buildArchivedFallback(ref, fallback);
    const isDeleted = Number(row.is_deleted ?? 0) !== 0;
    const colorHex = argbIntToCssHex(Number(row.color_hex), '#3b82f6');
    if (isDeleted) {
      return buildArchivedFallback(
        { ...ref, homeId: String(row.home_id) },
        {
          title: String(row.title ?? ''),
          startDateIso: String(row.start_date_iso ?? ''),
          endDateIso: String(row.end_date_iso ?? '') || null,
          startTimeText: String(row.start_time_text ?? '') || null,
          endTimeText: String(row.end_time_text ?? '') || null,
          location: String(row.location ?? '') || null,
          notes: String(row.notes ?? '') || null,
          colorHex,
        },
      );
    }
    return {
      sourceKind: 'mihogar_activity',
      sourceId: String(row.activity_id),
      homeId: String(row.home_id),
      title: String(row.title),
      startDateIso: String(row.start_date_iso),
      endDateIso: String(row.end_date_iso || '') || null,
      startTimeText: String(row.start_time_text || '') || null,
      endTimeText: String(row.end_time_text || '') || null,
      isAllDay: Boolean(row.is_all_day),
      location: String(row.location || '') || null,
      notes: String(row.notes || '') || null,
      status: 'active',
      isArchived: false,
      canComplete: false,
      completed: false,
      syncState: String(row.sync_state ?? 'SYNCED'),
      badgeLabel: `Activity (${String(row.activity_type || 'EVENT')})`,
      colorHex,
      amountClp: null,
      currency: null,
      accountId: null,
      priority: null,
      scheduleMode: null,
    };
  }

  if (ref.sourceKind === 'mihogar_task') {
    if (!tableExists(db, 'mihogar_calendar_tasks')) {
      return buildArchivedFallback(ref, fallback);
    }
    const id = parsePositiveIntId(sourceId);
    if (!id) return buildArchivedFallback(ref, fallback);
    const row = (
      explicitHomeId
        ? db
            .prepare(`SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND task_id = ?`)
            .get(explicitHomeId, id)
        : db
            .prepare(
              `SELECT * FROM mihogar_calendar_tasks
               WHERE task_id = ?
               ORDER BY is_deleted ASC, updated_at_ms DESC LIMIT 1`,
            )
            .get(id)
    ) as Record<string, unknown> | undefined;

    if (!row) return buildArchivedFallback(ref, fallback);
    if (Number(row.is_deleted ?? 0) !== 0) {
      return buildArchivedFallback(
        { ...ref, homeId: String(row.home_id) },
        {
          title: String(row.title ?? ''),
          startDateIso: String(row.due_date_iso ?? ''),
          startTimeText: String(row.due_time_text ?? '') || null,
          notes: String(row.notes ?? '') || null,
        },
      );
    }
    const completed = Boolean(row.is_completed);
    return {
      sourceKind: 'mihogar_task',
      sourceId: String(row.task_id),
      homeId: String(row.home_id),
      title: String(row.title),
      startDateIso: String(row.due_date_iso),
      endDateIso: null,
      startTimeText: String(row.due_time_text || '') || null,
      endTimeText: null,
      isAllDay: !String(row.due_time_text || '').trim(),
      location: null,
      notes: String(row.notes || '') || null,
      status: completed ? 'completed' : 'active',
      isArchived: false,
      canComplete: true,
      completed,
      syncState: String(row.sync_state ?? 'SYNCED'),
      badgeLabel: 'Task',
      colorHex: completed ? '#10b981' : '#6366f1',
      amountClp: null,
      currency: null,
      accountId: null,
      priority: String(row.priority ?? 'NORMAL'),
      scheduleMode: null,
    };
  }

  if (ref.sourceKind === 'mihogar_chore') {
    if (!tableExists(db, 'mihogar_household_chores')) {
      return buildArchivedFallback(ref, fallback);
    }
    const id = parsePositiveIntId(sourceId);
    if (!id) return buildArchivedFallback(ref, fallback);
    const row = (
      explicitHomeId
        ? db
            .prepare(`SELECT * FROM mihogar_household_chores WHERE home_id = ? AND chore_id = ?`)
            .get(explicitHomeId, id)
        : db
            .prepare(
              `SELECT * FROM mihogar_household_chores
               WHERE chore_id = ?
               ORDER BY is_deleted ASC, updated_at_ms DESC LIMIT 1`,
            )
            .get(id)
    ) as Record<string, unknown> | undefined;

    if (!row) return buildArchivedFallback(ref, fallback);
    if (Number(row.is_deleted ?? 0) !== 0) {
      return buildArchivedFallback(
        { ...ref, homeId: String(row.home_id) },
        {
          title: String(row.title ?? ''),
          startDateIso: String(row.next_due_date_iso ?? ''),
          startTimeText: String(row.scheduled_time_text ?? '') || null,
          notes: String(row.notes ?? '') || null,
        },
      );
    }
    const scheduleMode = String(row.schedule_mode ?? 'EVERY_N_DAYS');
    const lastDoneDateText =
      row.last_done_date_text !== null && row.last_done_date_text !== undefined
        ? String(row.last_done_date_text)
        : null;
    const todayIso = new Date().toISOString().slice(0, 10);
    const completed =
      scheduleMode === 'ONCE'
        ? Boolean(row.last_done_at_ms)
        : Boolean(lastDoneDateText && lastDoneDateText === todayIso && String(row.next_due_date_iso) > todayIso);

    return {
      sourceKind: 'mihogar_chore',
      sourceId: String(row.chore_id),
      homeId: String(row.home_id),
      title: String(row.title),
      startDateIso: String(row.next_due_date_iso),
      endDateIso: null,
      startTimeText: String(row.scheduled_time_text || '') || null,
      endTimeText: null,
      isAllDay: !String(row.scheduled_time_text || '').trim(),
      location: null,
      notes: String(row.notes || '') || null,
      status: completed ? 'completed' : 'active',
      isArchived: false,
      canComplete: true,
      completed,
      syncState: String(row.sync_state ?? 'SYNCED'),
      badgeLabel: 'Household Chore',
      colorHex: '#14b8a6',
      amountClp: null,
      currency: null,
      accountId: null,
      priority: null,
      scheduleMode,
    };
  }

  if (ref.sourceKind === 'mihogar_day_off') {
    if (!tableExists(db, 'mihogar_calendar_days_off')) {
      return buildArchivedFallback(ref, fallback);
    }
    const id = parsePositiveIntId(sourceId);
    if (!id) return buildArchivedFallback(ref, fallback);
    const row = (
      explicitHomeId
        ? db
            .prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND day_off_id = ?`)
            .get(explicitHomeId, id)
        : db
            .prepare(
              `SELECT * FROM mihogar_calendar_days_off
               WHERE day_off_id = ?
               ORDER BY is_deleted ASC, updated_at_ms DESC LIMIT 1`,
            )
            .get(id)
    ) as Record<string, unknown> | undefined;

    if (!row) return buildArchivedFallback(ref, fallback);
    const colorHex = argbIntToCssHex(Number(row.color_hex), '#f59e0b');
    if (Number(row.is_deleted ?? 0) !== 0) {
      return buildArchivedFallback(
        { ...ref, homeId: String(row.home_id) },
        {
          title: String(row.title ?? ''),
          startDateIso: String(row.start_date_iso ?? ''),
          endDateIso: String(row.end_date_iso ?? '') || null,
          startTimeText: String(row.start_time_text ?? '') || null,
          endTimeText: String(row.end_time_text ?? '') || null,
          colorHex,
        },
      );
    }
    return {
      sourceKind: 'mihogar_day_off',
      sourceId: String(row.day_off_id),
      homeId: String(row.home_id),
      title: String(row.title),
      startDateIso: String(row.start_date_iso),
      endDateIso: String(row.end_date_iso || '') || null,
      startTimeText: String(row.start_time_text || '') || null,
      endTimeText: String(row.end_time_text || '') || null,
      isAllDay: Boolean(row.is_full_day),
      location: null,
      notes: null,
      status: 'active',
      isArchived: false,
      canComplete: false,
      completed: false,
      syncState: String(row.sync_state ?? 'SYNCED'),
      badgeLabel: 'Day Off',
      colorHex,
      amountClp: null,
      currency: null,
      accountId: null,
      priority: null,
      scheduleMode: null,
    };
  }

  // finance_deadline
  if (!tableExists(db, 'finance_deadlines')) {
    return buildArchivedFallback(ref, fallback);
  }
  const dlRow = db
    .prepare(
      `SELECT id, title, amount_clp, currency, due_date_iso, is_paid, account_id, notes
       FROM finance_deadlines WHERE id = ?`,
    )
    .get(sourceId) as Record<string, unknown> | undefined;
  if (!dlRow) {
    return buildArchivedFallback(ref, fallback);
  }
  const isPaid = Boolean(dlRow.is_paid);
  return {
    sourceKind: 'finance_deadline',
    sourceId: String(dlRow.id),
    homeId: null,
    title: String(dlRow.title),
    startDateIso: String(dlRow.due_date_iso),
    endDateIso: null,
    startTimeText: null,
    endTimeText: null,
    isAllDay: true,
    location: null,
    notes: dlRow.notes ? String(dlRow.notes) : null,
    status: isPaid ? 'completed' : 'active',
    isArchived: false,
    canComplete: !isPaid,
    completed: isPaid,
    syncState: null,
    badgeLabel: 'Finance Deadline',
    colorHex: isPaid ? '#10b981' : '#ef4444',
    amountClp: Number(dlRow.amount_clp),
    currency: String(dlRow.currency || 'CLP'),
    accountId: String(dlRow.account_id || '') || null,
    priority: null,
    scheduleMode: null,
  };
}

export function formatPortableCalendarMarkdown(card: HydratedCalendarEventCard): string {
  const lines: string[] = [`### ${card.title}`];
  const datePart =
    card.endDateIso && card.endDateIso !== card.startDateIso
      ? `${card.startDateIso} → ${card.endDateIso}`
      : card.startDateIso || 'Unscheduled';
  const timePart = card.isAllDay
    ? 'All day'
    : card.startTimeText
      ? card.endTimeText
        ? `${card.startTimeText}–${card.endTimeText}`
        : card.startTimeText
      : '';
  lines.push(`- **Source:** ${card.badgeLabel}`);
  lines.push(`- **When:** ${datePart}${timePart ? ` · ${timePart}` : ''}`);
  lines.push(
    `- **Status:** ${
      card.isArchived ? 'Archived/Deleted' : card.completed ? 'Completed' : 'Active'
    }`,
  );
  if (card.location) {
    lines.push(`- **Location:** ${card.location}`);
  }
  if (card.amountClp !== null && card.currency) {
    lines.push(`- **Amount:** ${card.amountClp.toLocaleString('es-CL')} ${card.currency}`);
  }
  if (card.notes) {
    lines.push('', card.notes);
  }
  return lines.join('\n');
}

interface CalendarLinkRow {
  id: string;
  source_kind: string;
  source_id: string;
  home_id: string | null;
  layer_id: string;
  node_id: string | null;
  note_rel_path: string | null;
  link_role: string;
  label: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function mapCalendarLinkRow(db: DatabaseSync, row: CalendarLinkRow): MindspaceCalendarLinkDto {
  const sourceKind = normalizeCalendarSourceKind(row.source_kind);
  const calendarEvent = hydrateCalendarEvent(
    db,
    {
      sourceKind,
      sourceId: row.source_id,
      homeId: row.home_id,
    },
    { title: row.label },
  );
  return {
    id: row.id,
    sourceKind,
    sourceId: row.source_id,
    homeId: row.home_id,
    layerId: row.layer_id,
    nodeId: row.node_id,
    noteRelPath: row.note_rel_path,
    linkRole: (row.link_role === 'card' ? 'card' : 'reference') as MindspaceCalendarLinkRole,
    label: row.label,
    calendarEvent,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

export function listMindspaceCalendarLinks(
  db: DatabaseSync,
  filter?: {
    layerId?: string;
    nodeId?: string;
    sourceKind?: CalendarMindspaceSourceKind;
    sourceId?: string;
  },
): MindspaceCalendarLinkDto[] {
  if (!tableExists(db, 'mindspace_calendar_links')) return [];
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filter?.layerId) {
    clauses.push('layer_id = ?');
    params.push(filter.layerId);
  }
  if (filter?.nodeId) {
    clauses.push('node_id = ?');
    params.push(filter.nodeId);
  }
  if (filter?.sourceKind) {
    clauses.push('source_kind = ?');
    params.push(filter.sourceKind);
  }
  if (filter?.sourceId) {
    clauses.push('source_id = ?');
    params.push(filter.sourceId);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT * FROM mindspace_calendar_links ${whereSql} ORDER BY created_at_ms ASC`,
    )
    .all(...params) as unknown as CalendarLinkRow[];
  return rows.map((r) => mapCalendarLinkRow(db, r));
}

export function hydrateMindspaceNodesWithCalendar(
  db: DatabaseSync,
  nodes: MindspaceNode[],
  layerId?: string,
): MindspaceNode[] {
  if (nodes.length === 0) return nodes;
  const links = listMindspaceCalendarLinks(db, layerId ? { layerId } : undefined);
  const linksByNodeId = new Map<string, MindspaceCalendarLinkDto[]>();
  for (const link of links) {
    if (!link.nodeId) continue;
    const arr = linksByNodeId.get(link.nodeId) ?? [];
    arr.push(link);
    linksByNodeId.set(link.nodeId, arr);
  }

  return nodes.map((node) => {
    const extracted = extractNodeCalendarRef(node);
    const nodeLinks = linksByNodeId.get(node.id) ?? [];
    let calendarEvent: HydratedCalendarEventCard | null | undefined = undefined;

    if (extracted) {
      const snap = extracted.snapshot;
      calendarEvent = hydrateCalendarEvent(db, extracted.ref, {
        title:
          (typeof snap?.title === 'string' && snap.title) ||
          node.label ||
          node.text.split('\n')[0]?.replace(/^#+\s*/, '') ||
          null,
        startDateIso: typeof snap?.startDateIso === 'string' ? snap.startDateIso : null,
        endDateIso: typeof snap?.endDateIso === 'string' ? snap.endDateIso : null,
        startTimeText: typeof snap?.startTimeText === 'string' ? snap.startTimeText : null,
        endTimeText: typeof snap?.endTimeText === 'string' ? snap.endTimeText : null,
        location: typeof snap?.location === 'string' ? snap.location : null,
      });
    } else {
      const cardLink = nodeLinks.find((l) => l.linkRole === 'card');
      if (cardLink?.calendarEvent) {
        calendarEvent = cardLink.calendarEvent;
      }
    }

    const refEvents = nodeLinks
      .filter((l) => l.linkRole === 'reference' && l.calendarEvent)
      .map((l) => l.calendarEvent!);

    if (!calendarEvent && refEvents.length === 0) {
      return node;
    }

    return {
      ...node,
      ...(calendarEvent ? { calendarEvent } : {}),
      ...(refEvents.length > 0 ? { linkedCalendarEvents: refEvents } : {}),
    };
  });
}

export function createCalendarEntityForMindspace(
  db: DatabaseSync,
  input: MindspaceCalendarEventCreateInput,
): MindspaceCalendarRef {
  const sourceKind = normalizeCalendarSourceKind(input.sourceKind);
  const title = (input.title ?? '').trim();
  if (!title) {
    throw new MindspaceError(400, 'Calendar event title is required', 'VALIDATION_ERROR');
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const nowMs = Date.now();

  if (sourceKind === 'mihogar_activity') {
    const startDateIso = (input.startDateIso ?? todayIso).trim();
    if (!isValidIsoDate(startDateIso)) {
      throw new MindspaceError(400, 'startDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const endDateIso = (input.endDateIso ?? startDateIso).trim();
    if (endDateIso && (!isValidIsoDate(endDateIso) || endDateIso < startDateIso)) {
      throw new MindspaceError(
        400,
        'endDateIso must be valid YYYY-MM-DD >= startDateIso',
        'VALIDATION_ERROR',
      );
    }
    const isAllDay = Boolean(input.isAllDay);
    const startTimeText = isAllDay ? '' : (input.startTimeText ?? '09:00').trim();
    const endTimeText = isAllDay ? '' : (input.endTimeText ?? '10:00').trim();
    if (!isAllDay) {
      if (startTimeText && !isValidTimeText(startTimeText)) {
        throw new MindspaceError(400, 'startTimeText must be HH:MM', 'VALIDATION_ERROR');
      }
      if (endTimeText && !isValidTimeText(endTimeText, true)) {
        throw new MindspaceError(400, 'endTimeText must be HH:MM', 'VALIDATION_ERROR');
      }
    }

    const homeId = resolveActiveHomeId(db, input.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const activityId = nextEntityId(db, 'mihogar_calendar_activities', 'activity_id', homeId);

    db.prepare(
      `INSERT INTO mihogar_calendar_activities (
         home_id, activity_id, owner_user_id, owner_name, title, activity_type, visibility_scope,
         color_hex, location, notes, is_recurring_weekly, start_date_iso, end_date_iso,
         is_all_day, start_time_text, end_time_text, blocks_json, lunch_breaks_json,
         google_calendar_id, google_event_id, is_deleted, updated_at_ms, sync_state
       ) VALUES (?, ?, ?, ?, ?, ?, 'EVERYONE', 4281908984, ?, ?, 0, ?, ?, ?, ?, ?, '[]', '[]', NULL, NULL, 0, ?, 'PENDING_UPLOAD')`,
    ).run(
      homeId,
      activityId,
      conn?.userId || 'user_admin',
      conn?.displayName || 'Admin',
      title,
      input.activityType || 'EVENT',
      (input.location ?? '').trim(),
      input.notes ?? '',
      startDateIso,
      endDateIso,
      isAllDay ? 1 : 0,
      startTimeText,
      endTimeText,
      nowMs,
    );

    return { sourceKind, sourceId: String(activityId), homeId };
  }

  if (sourceKind === 'mihogar_task') {
    const dueDateIso = (input.dueDateIso ?? input.startDateIso ?? todayIso).trim();
    if (!isValidIsoDate(dueDateIso)) {
      throw new MindspaceError(400, 'dueDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const dueTimeText = (input.dueTimeText ?? input.startTimeText ?? '').trim();
    if (dueTimeText && !isValidTimeText(dueTimeText)) {
      throw new MindspaceError(400, 'dueTimeText must be HH:MM', 'VALIDATION_ERROR');
    }
    const homeId = resolveActiveHomeId(db, input.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const taskId = nextEntityId(db, 'mihogar_calendar_tasks', 'task_id', homeId);

    db.prepare(
      `INSERT INTO mihogar_calendar_tasks (
         home_id, task_id, owner_user_id, owner_name, title, notes, due_date_iso,
         due_time_text, priority, visibility_scope, is_completed, completed_at_ms,
         is_deleted, updated_at_ms, sync_state
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'EVERYONE', 0, NULL, 0, ?, 'PENDING_UPLOAD')`,
    ).run(
      homeId,
      taskId,
      conn?.userId || 'user_admin',
      conn?.displayName || 'Admin',
      title,
      input.notes ?? '',
      dueDateIso,
      dueTimeText,
      input.priority || 'NORMAL',
      nowMs,
    );

    return { sourceKind, sourceId: String(taskId), homeId };
  }

  if (sourceKind === 'mihogar_chore') {
    const nextDueDateIso = (input.nextDueDateIso ?? input.startDateIso ?? todayIso).trim();
    if (!isValidIsoDate(nextDueDateIso)) {
      throw new MindspaceError(400, 'nextDueDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const scheduledTimeText = (input.scheduledTimeText ?? input.startTimeText ?? '').trim();
    if (scheduledTimeText && !isValidTimeText(scheduledTimeText)) {
      throw new MindspaceError(400, 'scheduledTimeText must be HH:MM', 'VALIDATION_ERROR');
    }
    const homeId = resolveActiveHomeId(db, input.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const choreId = nextEntityId(db, 'mihogar_household_chores', 'chore_id', homeId);

    db.prepare(
      `INSERT INTO mihogar_household_chores (
         home_id, chore_id, title, notes, schedule_mode, repeat_every_days, days_of_week_csv,
         scheduled_time_text, next_due_date_iso, assigned_user_id, assigned_user_name,
         visibility_scope, created_by_user_id, completion_history_json, is_deleted, updated_at_ms, sync_state
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'EVERYONE', ?, '[]', 0, ?, 'PENDING_UPLOAD')`,
    ).run(
      homeId,
      choreId,
      title,
      input.notes ?? '',
      input.scheduleMode || 'ONCE',
      Math.max(1, Math.round(Number(input.repeatEveryDays ?? 3))),
      input.daysOfWeekCsv ?? '',
      scheduledTimeText,
      nextDueDateIso,
      conn?.userId || 'user_admin',
      nowMs,
    );

    return { sourceKind, sourceId: String(choreId), homeId };
  }

  if (sourceKind === 'mihogar_day_off') {
    const startDateIso = (input.startDateIso ?? todayIso).trim();
    if (!isValidIsoDate(startDateIso)) {
      throw new MindspaceError(400, 'startDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const endDateIso = (input.endDateIso ?? startDateIso).trim();
    if (!isValidIsoDate(endDateIso) || endDateIso < startDateIso) {
      throw new MindspaceError(
        400,
        'endDateIso must be valid YYYY-MM-DD >= startDateIso',
        'VALIDATION_ERROR',
      );
    }
    const isFullDay = input.isFullDay ?? input.isAllDay ?? true;
    const startTimeText = isFullDay ? '' : (input.startTimeText ?? '09:00').trim();
    const endTimeText = isFullDay ? '' : (input.endTimeText ?? '18:00').trim();
    const homeId = resolveActiveHomeId(db, input.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const dayOffId = nextEntityId(db, 'mihogar_calendar_days_off', 'day_off_id', homeId);

    db.prepare(
      `INSERT INTO mihogar_calendar_days_off (
         home_id, day_off_id, owner_user_id, owner_name, title, start_date_iso, end_date_iso,
         is_full_day, start_time_text, end_time_text, target_activity_type, target_activity_id,
         color_hex, visibility_scope, is_deleted, updated_at_ms, sync_state
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ALL', NULL, 4294287883, 'EVERYONE', 0, ?, 'PENDING_UPLOAD')`,
    ).run(
      homeId,
      dayOffId,
      conn?.userId || 'user_admin',
      conn?.displayName || 'Admin',
      title,
      startDateIso,
      endDateIso,
      isFullDay ? 1 : 0,
      startTimeText,
      endTimeText,
      nowMs,
    );

    return { sourceKind, sourceId: String(dayOffId), homeId };
  }

  // finance_deadline
  try {
    const dueDateIso = (input.dueDateIso ?? input.startDateIso ?? todayIso).trim();
    const dl = createDeadline(db, {
      title,
      dueDateIso,
      amount: input.amount ?? input.amountClp ?? 1000,
      amountClp: input.amountClp,
      currency: input.currency ?? 'CLP',
      accountId: input.accountId,
      notes: input.notes,
    });
    return { sourceKind: 'finance_deadline', sourceId: dl.id, homeId: null };
  } catch (err) {
    if (err instanceof FinanceDomainError) {
      throw new MindspaceError(err.statusCode, err.message, err.code);
    }
    throw err;
  }
}

function upsertCalendarLinkRow(
  db: DatabaseSync,
  params: {
    sourceKind: CalendarMindspaceSourceKind;
    sourceId: string;
    homeId: string | null;
    layerId: string;
    nodeId: string | null;
    noteRelPath: string | null;
    linkRole: MindspaceCalendarLinkRole;
    label: string | null;
  },
): MindspaceCalendarLinkDto {
  const existing = db
    .prepare(
      `SELECT * FROM mindspace_calendar_links
       WHERE source_kind = ?
         AND source_id = ?
         AND COALESCE(home_id, '') = ?
         AND layer_id = ?
         AND COALESCE(node_id, '') = ?
         AND COALESCE(note_rel_path, '') = ?
         AND link_role = ?
       LIMIT 1`,
    )
    .get(
      params.sourceKind,
      params.sourceId,
      params.homeId ?? '',
      params.layerId,
      params.nodeId ?? '',
      params.noteRelPath ?? '',
      params.linkRole,
    ) as CalendarLinkRow | undefined;

  const now = Date.now();
  if (existing) {
    db.prepare(
      `UPDATE mindspace_calendar_links SET label = COALESCE(?, label), updated_at_ms = ? WHERE id = ?`,
    ).run(params.label, now, existing.id);
    const updated = db
      .prepare(`SELECT * FROM mindspace_calendar_links WHERE id = ?`)
      .get(existing.id) as unknown as CalendarLinkRow;
    return mapCalendarLinkRow(db, updated);
  }

  const id = `mcal_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(
    `INSERT INTO mindspace_calendar_links (
       id, source_kind, source_id, home_id, layer_id, node_id, note_rel_path,
       link_role, label, created_at_ms, updated_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.sourceKind,
    params.sourceId,
    params.homeId,
    params.layerId,
    params.nodeId,
    params.noteRelPath,
    params.linkRole,
    params.label,
    now,
    now,
  );
  const inserted = db
    .prepare(`SELECT * FROM mindspace_calendar_links WHERE id = ?`)
    .get(id) as unknown as CalendarLinkRow;
  return mapCalendarLinkRow(db, inserted);
}

export async function placeCalendarNodeOnLayer(
  db: DatabaseSync,
  service: MindspaceService,
  layerId: string,
  req: MindspacePlaceCalendarNodeRequest,
): Promise<MindspacePlaceCalendarNodeResponse> {
  const layer = service.getLayer(layerId);
  if (!layer) {
    throw new MindspaceError(404, `Layer not found: ${layerId}`, 'LAYER_NOT_FOUND');
  }

  let ref: MindspaceCalendarRef;
  if (req.createEvent) {
    ref = createCalendarEntityForMindspace(db, req.createEvent);
  } else {
    if (!req.sourceKind || req.sourceId === undefined || req.sourceId === null) {
      throw new MindspaceError(
        400,
        'Either createEvent or (sourceKind + sourceId) is required',
        'VALIDATION_ERROR',
      );
    }
    const sourceKind = normalizeCalendarSourceKind(req.sourceKind);
    const sourceId = String(req.sourceId).trim();
    if (!sourceId) {
      throw new MindspaceError(400, 'sourceId cannot be empty', 'VALIDATION_ERROR');
    }
    ref = {
      sourceKind,
      sourceId,
      homeId: req.homeId?.trim() || null,
    };
  }

  const hydrated = hydrateCalendarEvent(db, ref);
  if (!req.createEvent && hydrated.isArchived) {
    throw new MindspaceError(
      404,
      `Calendar event not found or deleted: ${ref.sourceKind}:${ref.sourceId}`,
      'CALENDAR_EVENT_NOT_FOUND',
    );
  }

  const existingNodesCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM mindspace_nodes WHERE layer_id = ?`)
      .get(layerId) as { cnt: number }
  ).cnt;
  const offset = Number(existingNodesCount);

  const createdNode = await service.createNode({
    layerId,
    type: 'text',
    label: hydrated.title,
    text: formatPortableCalendarMarkdown(hydrated),
    x: req.x ?? 120 + (offset % 3) * 340,
    y: req.y ?? 120 + Math.floor(offset / 3) * 230,
    width: req.width ?? 320,
    height: req.height ?? 200,
    color: req.color ?? hydrated.colorHex ?? '#6366f1',
    displayMode: req.displayMode ?? 'sticky',
    extra: {
      adstraticaKind: 'calendar-event',
      calendarRef: {
        sourceKind: hydrated.sourceKind,
        sourceId: hydrated.sourceId,
        homeId: hydrated.homeId,
      },
      calendarSnapshot: {
        title: hydrated.title,
        startDateIso: hydrated.startDateIso,
        endDateIso: hydrated.endDateIso,
        startTimeText: hydrated.startTimeText,
        endTimeText: hydrated.endTimeText,
        location: hydrated.location,
        badgeLabel: hydrated.badgeLabel,
      },
    },
  });

  const link = upsertCalendarLinkRow(db, {
    sourceKind: hydrated.sourceKind,
    sourceId: hydrated.sourceId,
    homeId: hydrated.homeId,
    layerId,
    nodeId: createdNode.id,
    noteRelPath: null,
    linkRole: 'card',
    label: hydrated.title,
  });

  const createdEdges: MindspaceEdge[] = [];
  if (Array.isArray(req.linkedNodeIds)) {
    for (const rawTargetId of req.linkedNodeIds) {
      const targetId = String(rawTargetId ?? '').trim();
      if (!targetId || targetId === createdNode.id) continue;
      const targetNode = service.getNode(targetId);
      if (!targetNode) continue;

      upsertCalendarLinkRow(db, {
        sourceKind: hydrated.sourceKind,
        sourceId: hydrated.sourceId,
        homeId: hydrated.homeId,
        layerId: targetNode.layerId,
        nodeId: targetNode.id,
        noteRelPath: targetNode.file ?? null,
        linkRole: 'reference',
        label: hydrated.title,
      });

      if (targetNode.layerId === layerId) {
        const edge = await service.createEdge({
          layerId,
          fromNode: createdNode.id,
          toNode: targetNode.id,
          toEnd: 'arrow',
          color: hydrated.colorHex ?? '#6366f1',
          label: 'calendar',
        });
        createdEdges.push(edge);
      } else {
        service.createLink({
          sourceLayerId: layerId,
          sourceNodeId: createdNode.id,
          targetLayerId: targetNode.layerId,
          targetNodeId: targetNode.id,
          isShared: true,
          isInvisible: false,
          label: hydrated.title,
        });
      }
    }
  }

  const finalNode = service.getNode(createdNode.id)!;
  return {
    id: finalNode.id,
    node: finalNode,
    calendarEvent: hydrated,
    link,
    edges: createdEdges,
  };
}

export function createMindspaceCalendarLink(
  db: DatabaseSync,
  service: MindspaceService,
  req: MindspaceCalendarLinkCreateRequest,
): MindspaceCalendarLinkDto {
  const sourceKind = normalizeCalendarSourceKind(req.sourceKind);
  const sourceId = String(req.sourceId ?? '').trim();
  if (!sourceId) {
    throw new MindspaceError(400, 'sourceId is required', 'VALIDATION_ERROR');
  }

  const hydrated = hydrateCalendarEvent(db, {
    sourceKind,
    sourceId,
    homeId: req.homeId?.trim() || null,
  });
  if (hydrated.isArchived) {
    throw new MindspaceError(
      404,
      `Calendar event not found or deleted: ${sourceKind}:${sourceId}`,
      'CALENDAR_EVENT_NOT_FOUND',
    );
  }

  const nodeId = req.nodeId?.trim() || null;
  let noteRelPath = req.noteRelPath?.trim() || null;
  let layerId = req.layerId?.trim() || '';

  if (nodeId) {
    const node = service.getNode(nodeId);
    if (!node) {
      throw new MindspaceError(404, `Mind Space node not found: ${nodeId}`, 'NODE_NOT_FOUND');
    }
    if (!layerId) {
      layerId = node.layerId;
    }
    if (!noteRelPath && node.file) {
      noteRelPath = node.file;
    }
  }

  if (!layerId) {
    throw new MindspaceError(
      400,
      'layerId or nodeId is required to link a calendar event',
      'VALIDATION_ERROR',
    );
  }
  if (!service.getLayer(layerId)) {
    throw new MindspaceError(404, `Layer not found: ${layerId}`, 'LAYER_NOT_FOUND');
  }
  if (!nodeId && !noteRelPath) {
    throw new MindspaceError(
      400,
      'Either nodeId or noteRelPath is required for calendar-links',
      'VALIDATION_ERROR',
    );
  }

  return upsertCalendarLinkRow(db, {
    sourceKind,
    sourceId: hydrated.sourceId,
    homeId: hydrated.homeId,
    layerId,
    nodeId,
    noteRelPath,
    linkRole: req.linkRole ?? 'reference',
    label: req.label?.trim() || hydrated.title,
  });
}

export function deleteMindspaceCalendarLinkById(db: DatabaseSync, id: string): boolean {
  if (!tableExists(db, 'mindspace_calendar_links')) return false;
  const res = db.prepare(`DELETE FROM mindspace_calendar_links WHERE id = ?`).run(id);
  return Number(res.changes) > 0;
}

export function deleteMindspaceCalendarLinkByMatch(
  db: DatabaseSync,
  filter: {
    sourceKind: CalendarMindspaceSourceKind;
    sourceId: string;
    nodeId?: string;
    layerId?: string;
  },
): number {
  if (!tableExists(db, 'mindspace_calendar_links')) return 0;
  const clauses = ['source_kind = ?', 'source_id = ?'];
  const params: string[] = [filter.sourceKind, filter.sourceId];
  if (filter.nodeId) {
    clauses.push('node_id = ?');
    params.push(filter.nodeId);
  }
  if (filter.layerId) {
    clauses.push('layer_id = ?');
    params.push(filter.layerId);
  }
  const res = db
    .prepare(`DELETE FROM mindspace_calendar_links WHERE ${clauses.join(' AND ')}`)
    .run(...params);
  return Number(res.changes);
}

export async function updateCalendarEventFromMindspaceNode(
  db: DatabaseSync,
  service: MindspaceService,
  nodeId: string,
  patch: MindspaceCalendarNodeUpdateRequest,
): Promise<{ node: MindspaceNode; calendarEvent: HydratedCalendarEventCard }> {
  const node = service.getNode(nodeId);
  if (!node) {
    throw new MindspaceError(404, `Node not found: ${nodeId}`, 'NOT_FOUND');
  }

  const extracted = extractNodeCalendarRef(node);
  let ref = extracted?.ref ?? null;
  if (!ref) {
    const links = listMindspaceCalendarLinks(db, { nodeId });
    const primary = links.find((l) => l.linkRole === 'card') ?? links[0];
    if (primary) {
      ref = {
        sourceKind: primary.sourceKind,
        sourceId: primary.sourceId,
        homeId: primary.homeId,
      };
    }
  }
  if (!ref) {
    throw new MindspaceError(
      400,
      `Node ${nodeId} is not backed by a calendar event`,
      'NOT_CALENDAR_NODE',
    );
  }

  const current = hydrateCalendarEvent(db, ref);
  if (current.isArchived) {
    throw new MindspaceError(
      409,
      'Cannot modify an archived or deleted calendar event',
      'ARCHIVED_CALENDAR_EVENT',
    );
  }

  const nowMs = Date.now();
  const nextTitle = patch.title !== undefined ? patch.title.trim() : undefined;
  if (nextTitle !== undefined && !nextTitle) {
    throw new MindspaceError(400, 'Calendar event title cannot be empty', 'VALIDATION_ERROR');
  }

  if (ref.sourceKind === 'mihogar_activity') {
    const id = parsePositiveIntId(current.sourceId)!;
    const homeId = current.homeId!;
    const row = db
      .prepare(`SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND activity_id = ?`)
      .get(homeId, id) as Record<string, unknown>;

    const startDateIso =
      patch.startDateIso !== undefined ? patch.startDateIso.trim() : String(row.start_date_iso);
    if (!isValidIsoDate(startDateIso)) {
      throw new MindspaceError(400, 'startDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const endDateIso =
      patch.endDateIso !== undefined ? patch.endDateIso.trim() : String(row.end_date_iso ?? '');
    if (endDateIso && (!isValidIsoDate(endDateIso) || endDateIso < startDateIso)) {
      throw new MindspaceError(
        400,
        'endDateIso must be valid YYYY-MM-DD >= startDateIso',
        'VALIDATION_ERROR',
      );
    }
    const isAllDay =
      patch.isAllDay !== undefined ? patch.isAllDay : Boolean(row.is_all_day);
    const startTimeText = isAllDay
      ? ''
      : patch.startTimeText !== undefined
        ? patch.startTimeText.trim()
        : String(row.start_time_text ?? '');
    const endTimeText = isAllDay
      ? ''
      : patch.endTimeText !== undefined
        ? patch.endTimeText.trim()
        : String(row.end_time_text ?? '');
    if (!isAllDay) {
      if (startTimeText && !isValidTimeText(startTimeText)) {
        throw new MindspaceError(400, 'startTimeText must be HH:MM', 'VALIDATION_ERROR');
      }
      if (endTimeText && !isValidTimeText(endTimeText, true)) {
        throw new MindspaceError(400, 'endTimeText must be HH:MM', 'VALIDATION_ERROR');
      }
    }

    db.prepare(
      `UPDATE mihogar_calendar_activities
       SET title = ?, start_date_iso = ?, end_date_iso = ?, is_all_day = ?,
           start_time_text = ?, end_time_text = ?, location = ?, notes = ?,
           updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
       WHERE home_id = ? AND activity_id = ?`,
    ).run(
      nextTitle ?? String(row.title),
      startDateIso,
      endDateIso,
      isAllDay ? 1 : 0,
      startTimeText,
      endTimeText,
      patch.location !== undefined ? patch.location.trim() : String(row.location ?? ''),
      patch.notes !== undefined ? patch.notes : String(row.notes ?? ''),
      nowMs,
      homeId,
      id,
    );
  } else if (ref.sourceKind === 'mihogar_task') {
    const id = parsePositiveIntId(current.sourceId)!;
    const homeId = current.homeId!;
    const row = db
      .prepare(`SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND task_id = ?`)
      .get(homeId, id) as Record<string, unknown>;

    const dueDateIso =
      (patch.dueDateIso ?? patch.startDateIso) !== undefined
        ? (patch.dueDateIso ?? patch.startDateIso)!.trim()
        : String(row.due_date_iso);
    if (!isValidIsoDate(dueDateIso)) {
      throw new MindspaceError(400, 'dueDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const dueTimeText =
      patch.isAllDay === true
        ? ''
        : patch.startTimeText !== undefined
          ? patch.startTimeText.trim()
          : String(row.due_time_text ?? '');
    if (dueTimeText && !isValidTimeText(dueTimeText)) {
      throw new MindspaceError(400, 'dueTimeText must be HH:MM', 'VALIDATION_ERROR');
    }
    const isCompleted =
      patch.completed !== undefined ? patch.completed : Boolean(row.is_completed);
    const completedAtMs = isCompleted
      ? (row.completed_at_ms !== null && row.completed_at_ms !== undefined
          ? Number(row.completed_at_ms)
          : nowMs)
      : null;

    db.prepare(
      `UPDATE mihogar_calendar_tasks
       SET title = ?, due_date_iso = ?, due_time_text = ?, notes = ?,
           is_completed = ?, completed_at_ms = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
       WHERE home_id = ? AND task_id = ?`,
    ).run(
      nextTitle ?? String(row.title),
      dueDateIso,
      dueTimeText,
      patch.notes !== undefined ? patch.notes : String(row.notes ?? ''),
      isCompleted ? 1 : 0,
      completedAtMs,
      nowMs,
      homeId,
      id,
    );
  } else if (ref.sourceKind === 'mihogar_chore') {
    const id = parsePositiveIntId(current.sourceId)!;
    const homeId = current.homeId!;
    const row = db
      .prepare(`SELECT * FROM mihogar_household_chores WHERE home_id = ? AND chore_id = ?`)
      .get(homeId, id) as Record<string, unknown>;
    const existing = rowToHouseholdChore(row);

    let nextDueDateIso =
      (patch.nextDueDateIso ?? patch.startDateIso) !== undefined
        ? (patch.nextDueDateIso ?? patch.startDateIso)!.trim()
        : existing.nextDueDateIso;
    if (!isValidIsoDate(nextDueDateIso)) {
      throw new MindspaceError(400, 'nextDueDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
    }
    const scheduledTimeText =
      patch.isAllDay === true
        ? ''
        : patch.startTimeText !== undefined
          ? patch.startTimeText.trim()
          : existing.scheduledTimeText;
    if (scheduledTimeText && !isValidTimeText(scheduledTimeText)) {
      throw new MindspaceError(400, 'scheduledTimeText must be HH:MM', 'VALIDATION_ERROR');
    }

    let lastDoneByUserId = existing.lastDoneByUserId;
    let lastDoneByName = existing.lastDoneByName;
    let lastDoneAtMs = existing.lastDoneAtMillis;
    let lastDoneDateText = existing.lastDoneDateText;
    let completionHistoryJson = existing.completionHistoryJson;

    if (patch.completed === true) {
      const completedDateIso =
        patch.completedDateIso?.trim() || new Date().toISOString().slice(0, 10);
      if (!isValidIsoDate(completedDateIso)) {
        throw new MindspaceError(400, 'completedDateIso must be YYYY-MM-DD', 'VALIDATION_ERROR');
      }
      const conn = getConnection(db);
      lastDoneByUserId = conn?.userId || 'user_admin';
      lastDoneByName = conn?.displayName || 'Admin';
      lastDoneAtMs = nowMs;
      lastDoneDateText = completedDateIso;
      if (patch.nextDueDateIso === undefined && patch.startDateIso === undefined) {
        nextDueDateIso = computeNextChoreDueDate(existing, completedDateIso);
      }
      completionHistoryJson = appendChoreCompletionHistory(existing.completionHistoryJson, {
        doneByUserId: lastDoneByUserId,
        doneByName: lastDoneByName,
        doneAtMillis: nowMs,
        doneDateText: completedDateIso,
      });
    } else if (patch.completed === false && existing.scheduleMode === 'ONCE') {
      lastDoneAtMs = null;
      lastDoneDateText = null;
    }

    db.prepare(
      `UPDATE mihogar_household_chores
       SET title = ?, notes = ?, scheduled_time_text = ?, next_due_date_iso = ?,
           last_done_by_user_id = ?, last_done_by_name = ?, last_done_at_ms = ?,
           last_done_date_text = ?, completion_history_json = ?,
           updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
       WHERE home_id = ? AND chore_id = ?`,
    ).run(
      nextTitle ?? existing.title,
      patch.notes !== undefined ? patch.notes : existing.notes,
      scheduledTimeText,
      nextDueDateIso,
      lastDoneByUserId,
      lastDoneByName,
      lastDoneAtMs,
      lastDoneDateText,
      completionHistoryJson,
      nowMs,
      homeId,
      id,
    );
  } else if (ref.sourceKind === 'mihogar_day_off') {
    const id = parsePositiveIntId(current.sourceId)!;
    const homeId = current.homeId!;
    const row = db
      .prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND day_off_id = ?`)
      .get(homeId, id) as Record<string, unknown>;

    const startDateIso =
      patch.startDateIso !== undefined ? patch.startDateIso.trim() : String(row.start_date_iso);
    const endDateIso =
      patch.endDateIso !== undefined ? patch.endDateIso.trim() : String(row.end_date_iso);
    if (!isValidIsoDate(startDateIso) || !isValidIsoDate(endDateIso) || endDateIso < startDateIso) {
      throw new MindspaceError(
        400,
        'startDateIso and endDateIso must be valid YYYY-MM-DD with endDateIso >= startDateIso',
        'VALIDATION_ERROR',
      );
    }
    const isFullDay =
      patch.isAllDay !== undefined ? patch.isAllDay : Boolean(row.is_full_day);
    const startTimeText = isFullDay
      ? ''
      : patch.startTimeText !== undefined
        ? patch.startTimeText.trim()
        : String(row.start_time_text ?? '');
    const endTimeText = isFullDay
      ? ''
      : patch.endTimeText !== undefined
        ? patch.endTimeText.trim()
        : String(row.end_time_text ?? '');

    db.prepare(
      `UPDATE mihogar_calendar_days_off
       SET title = ?, start_date_iso = ?, end_date_iso = ?, is_full_day = ?,
           start_time_text = ?, end_time_text = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
       WHERE home_id = ? AND day_off_id = ?`,
    ).run(
      nextTitle ?? String(row.title),
      startDateIso,
      endDateIso,
      isFullDay ? 1 : 0,
      startTimeText,
      endTimeText,
      nowMs,
      homeId,
      id,
    );
  } else {
    // finance_deadline
    try {
      if (patch.completed === true && current.completed) {
        throw new MindspaceError(409, 'Finance deadline is already marked paid', 'ALREADY_PAID');
      }
      const wantFieldEdit =
        nextTitle !== undefined ||
        patch.dueDateIso !== undefined ||
        patch.startDateIso !== undefined ||
        patch.notes !== undefined;
      if (wantFieldEdit) {
        updateDeadline(db, current.sourceId, {
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          ...((patch.dueDateIso ?? patch.startDateIso) !== undefined
            ? { dueDateIso: (patch.dueDateIso ?? patch.startDateIso)! }
            : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        });
      }
      if (patch.completed === true) {
        let targetAccountId = patch.accountId?.trim() || current.accountId || undefined;
        if (!targetAccountId) {
          const firstAcc = db
            .prepare(`SELECT id FROM finance_accounts ORDER BY updated_at_ms DESC LIMIT 1`)
            .get() as { id: string } | undefined;
          targetAccountId = firstAcc?.id;
        }
        markDoneDeadline(db, current.sourceId, targetAccountId);
      }
    } catch (err) {
      if (err instanceof FinanceDomainError) {
        throw new MindspaceError(err.statusCode, err.message, err.code);
      }
      throw err;
    }
  }

  const updatedEvent = hydrateCalendarEvent(db, {
    sourceKind: current.sourceKind,
    sourceId: current.sourceId,
    homeId: current.homeId,
  });

  let updatedNode = node;
  if (extracted) {
    updatedNode = await service.updateNode(nodeId, {
      label: updatedEvent.title,
      text: formatPortableCalendarMarkdown(updatedEvent),
      color: updatedEvent.colorHex ?? node.color,
      extra: {
        ...(node.extra ?? {}),
        adstraticaKind: 'calendar-event',
        calendarRef: {
          sourceKind: updatedEvent.sourceKind,
          sourceId: updatedEvent.sourceId,
          homeId: updatedEvent.homeId,
        },
        calendarSnapshot: {
          title: updatedEvent.title,
          startDateIso: updatedEvent.startDateIso,
          endDateIso: updatedEvent.endDateIso,
          startTimeText: updatedEvent.startTimeText,
          endTimeText: updatedEvent.endTimeText,
          location: updatedEvent.location,
          badgeLabel: updatedEvent.badgeLabel,
        },
      },
    });
  }

  db.prepare(
    `UPDATE mindspace_calendar_links SET label = ?, updated_at_ms = ?
     WHERE source_kind = ? AND source_id = ?`,
  ).run(updatedEvent.title, nowMs, updatedEvent.sourceKind, updatedEvent.sourceId);

  return {
    node: service.getNode(updatedNode.id) ?? updatedNode,
    calendarEvent: updatedEvent,
  };
}

export function getLinkedMindspaceRefsIndex(db: DatabaseSync): {
  getRefs: (
    sourceKind: CalendarMindspaceSourceKind,
    sourceId: string | number,
    homeId?: string | null,
  ) => LinkedMindspaceRefDto[];
} {
  if (!tableExists(db, 'mindspace_calendar_links') || !tableExists(db, 'mindspace_layers')) {
    return { getRefs: () => [] };
  }

  const rows = db
    .prepare(
      `SELECT l.id AS link_id,
              l.source_kind,
              l.source_id,
              l.home_id,
              l.layer_id,
              l.node_id,
              l.note_rel_path,
              l.link_role,
              l.label AS link_label,
              ml.name AS layer_name,
              mn.id AS actual_node_id,
              mn.label AS node_label,
              mn.text AS node_text,
              mn.file_rel_path AS node_file,
              mn.x AS node_x,
              mn.y AS node_y
       FROM mindspace_calendar_links l
       JOIN mindspace_layers ml ON ml.id = l.layer_id
       LEFT JOIN mindspace_nodes mn ON mn.id = l.node_id
       WHERE l.node_id IS NULL OR mn.id IS NOT NULL
       ORDER BY l.created_at_ms ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  const exactMap = new Map<string, LinkedMindspaceRefDto[]>();
  const looseMap = new Map<string, LinkedMindspaceRefDto[]>();

  for (const r of rows) {
    const rawNodeText = typeof r.node_text === 'string' ? r.node_text : '';
    const firstLine = rawNodeText.split('\n')[0]?.replace(/^#+\s*/, '').trim() ?? '';
    const nodeLabel =
      (typeof r.node_label === 'string' && r.node_label.trim()) ||
      firstLine ||
      (typeof r.node_file === 'string' && r.node_file) ||
      (typeof r.note_rel_path === 'string' && r.note_rel_path) ||
      (typeof r.link_label === 'string' && r.link_label) ||
      String(r.layer_name);

    const dto: LinkedMindspaceRefDto = {
      linkId: String(r.link_id),
      linkRole: r.link_role === 'card' ? 'card' : 'reference',
      layerId: String(r.layer_id),
      layerName: String(r.layer_name),
      nodeId: r.actual_node_id ? String(r.actual_node_id) : null,
      nodeLabel,
      noteRelPath:
        (typeof r.note_rel_path === 'string' && r.note_rel_path) ||
        (typeof r.node_file === 'string' && r.node_file) ||
        null,
      x: r.node_x !== null && r.node_x !== undefined ? Number(r.node_x) : null,
      y: r.node_y !== null && r.node_y !== undefined ? Number(r.node_y) : null,
    };

    const sk = String(r.source_kind);
    const sid = String(r.source_id);
    const hid = r.home_id ? String(r.home_id) : '';
    const exactKey = `${sk}:${hid}:${sid}`;
    const looseKey = `${sk}::${sid}`;

    const ex = exactMap.get(exactKey) ?? [];
    ex.push(dto);
    exactMap.set(exactKey, ex);

    const ls = looseMap.get(looseKey) ?? [];
    ls.push(dto);
    looseMap.set(looseKey, ls);
  }

  return {
    getRefs: (sourceKind, sourceId, homeId) => {
      const sid = String(sourceId);
      if (homeId) {
        const hit = exactMap.get(`${sourceKind}:${homeId}:${sid}`);
        if (hit && hit.length > 0) return hit;
      }
      return looseMap.get(`${sourceKind}::${sid}`) ?? [];
    },
  };
}

export function listUnifiedCalendarEvents(
  db: DatabaseSync,
  opts?: { homeId?: string; q?: string },
): UnifiedCalendarEventDto[] {
  const homeId = resolveActiveHomeId(db, opts?.homeId);
  const conn = getConnection(db);
  const viewerUserId = conn?.userId ?? null;
  const refsIdx = getLinkedMindspaceRefsIndex(db);
  const query = opts?.q?.trim().toLowerCase() ?? '';
  const items: UnifiedCalendarEventDto[] = [];

  if (tableExists(db, 'mihogar_calendar_activities')) {
    const acts = db
      .prepare(
        `SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND is_deleted = 0 ORDER BY start_date_iso DESC, activity_id ASC`,
      )
      .all(homeId) as Array<Record<string, unknown>>;
    for (const r of acts) {
      if (
        viewerUserId &&
        String(r.visibility_scope) === 'SELF' &&
        String(r.owner_user_id) !== viewerUserId
      ) {
        continue;
      }
      const sid = String(r.activity_id);
      items.push({
        id: `mihogar_activity:${sid}`,
        source: 'mihogar_activity',
        sourceKind: 'mihogar_activity',
        sourceId: sid,
        homeId,
        title: String(r.title),
        startDateIso: String(r.start_date_iso),
        endDateIso: String(r.end_date_iso || '') || undefined,
        startTimeText: String(r.start_time_text || '') || undefined,
        endTimeText: String(r.end_time_text || '') || undefined,
        isAllDay: Boolean(r.is_all_day),
        completed: false,
        canComplete: false,
        colorHex: argbIntToCssHex(Number(r.color_hex), '#3b82f6'),
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_activity', sid, homeId),
      });
    }
  }

  if (tableExists(db, 'mihogar_calendar_tasks')) {
    const tasks = db
      .prepare(
        `SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND is_deleted = 0 ORDER BY due_date_iso ASC, task_id ASC`,
      )
      .all(homeId) as Array<Record<string, unknown>>;
    for (const r of tasks) {
      if (
        viewerUserId &&
        String(r.visibility_scope) === 'SELF' &&
        String(r.owner_user_id) !== viewerUserId
      ) {
        continue;
      }
      const sid = String(r.task_id);
      items.push({
        id: `mihogar_task:${sid}`,
        source: 'mihogar_task',
        sourceKind: 'mihogar_task',
        sourceId: sid,
        homeId,
        title: String(r.title),
        startDateIso: String(r.due_date_iso),
        startTimeText: String(r.due_time_text || '') || undefined,
        isAllDay: !String(r.due_time_text || '').trim(),
        completed: Boolean(r.is_completed),
        canComplete: true,
        colorHex: Boolean(r.is_completed) ? '#10b981' : '#6366f1',
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_task', sid, homeId),
      });
    }
  }

  if (tableExists(db, 'mihogar_household_chores')) {
    const chores = db
      .prepare(
        `SELECT * FROM mihogar_household_chores WHERE home_id = ? AND is_deleted = 0 ORDER BY next_due_date_iso ASC, chore_id ASC`,
      )
      .all(homeId) as Array<Record<string, unknown>>;
    for (const r of chores) {
      if (
        viewerUserId &&
        String(r.visibility_scope) === 'SELF' &&
        String(r.created_by_user_id) !== viewerUserId &&
        String(r.assigned_user_id ?? '') !== viewerUserId
      ) {
        continue;
      }
      const sid = String(r.chore_id);
      items.push({
        id: `mihogar_chore:${sid}`,
        source: 'mihogar_chore',
        sourceKind: 'mihogar_chore',
        sourceId: sid,
        homeId,
        title: String(r.title),
        startDateIso: String(r.next_due_date_iso),
        startTimeText: String(r.scheduled_time_text || '') || undefined,
        isAllDay: !String(r.scheduled_time_text || '').trim(),
        completed: String(r.schedule_mode) === 'ONCE' && Boolean(r.last_done_at_ms),
        canComplete: true,
        colorHex: '#14b8a6',
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_chore', sid, homeId),
      });
    }
  }

  if (tableExists(db, 'mihogar_calendar_days_off')) {
    const offs = db
      .prepare(
        `SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND is_deleted = 0 ORDER BY start_date_iso DESC, day_off_id ASC`,
      )
      .all(homeId) as Array<Record<string, unknown>>;
    for (const r of offs) {
      if (
        viewerUserId &&
        String(r.visibility_scope) === 'SELF' &&
        String(r.owner_user_id) !== viewerUserId
      ) {
        continue;
      }
      const sid = String(r.day_off_id);
      items.push({
        id: `mihogar_day_off:${sid}`,
        source: 'mihogar_day_off',
        sourceKind: 'mihogar_day_off',
        sourceId: sid,
        homeId,
        title: String(r.title),
        startDateIso: String(r.start_date_iso),
        endDateIso: String(r.end_date_iso || '') || undefined,
        startTimeText: String(r.start_time_text || '') || undefined,
        endTimeText: String(r.end_time_text || '') || undefined,
        isAllDay: Boolean(r.is_full_day),
        completed: false,
        canComplete: false,
        colorHex: argbIntToCssHex(Number(r.color_hex), '#f59e0b'),
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_day_off', sid, homeId),
      });
    }
  }

  if (tableExists(db, 'finance_deadlines')) {
    const dls = db
      .prepare(
        `SELECT id, title, amount_clp, currency, due_date_iso, is_paid, account_id
         FROM finance_deadlines ORDER BY due_date_iso ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    for (const r of dls) {
      const sid = String(r.id);
      const isPaid = Boolean(r.is_paid);
      items.push({
        id: `finance_deadline:${sid}`,
        source: 'finance_deadline',
        sourceKind: 'finance_deadline',
        sourceId: sid,
        homeId: null,
        title: String(r.title),
        startDateIso: String(r.due_date_iso),
        isAllDay: true,
        completed: isPaid,
        canComplete: !isPaid,
        colorHex: isPaid ? '#10b981' : '#ef4444',
        metadata: {
          amountClp: Number(r.amount_clp),
          currency: String(r.currency || 'CLP'),
          accountId: String(r.account_id || ''),
        },
        linkedMindspaceRefs: refsIdx.getRefs('finance_deadline', sid, null),
      });
    }
  }

  if (!query) return items;
  return items.filter(
    (it) =>
      it.title.toLowerCase().includes(query) ||
      it.startDateIso.includes(query) ||
      it.source.toLowerCase().includes(query),
  );
}
