import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarScheduleResponse,
  CalendarScheduleSlotDto,
  ChoreCompletionEntry,
  DayLunchBreak,
  HouseholdChoreDto,
  ScheduleBlockSlot,
} from '@adstratica/shared';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

export function todayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimeText(value: string, allow24 = false): boolean {
  const m = TIME_RE.exec(value.trim());
  if (!m) return false;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (allow24 && hh === 24 && mm === 0) return true;
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;
}

export function parseTimeMinutes(value: string, allow24 = false): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const m = TIME_RE.exec(trimmed);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (allow24 && hh === 24 && mm === 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutes(totalMin: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(totalMin)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function addDaysIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** ISO weekday: 1 = Monday .. 7 = Sunday */
export function isoDayOfWeek(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function enumerateDatesInclusive(
  fromIso: string,
  toIso: string,
  maxDays = 400,
): string[] {
  if (!isValidIsoDate(fromIso) || !isValidIsoDate(toIso) || fromIso > toIso) {
    return [];
  }
  const dates: string[] = [];
  let cur = fromIso;
  while (cur <= toIso && dates.length < maxDays) {
    dates.push(cur);
    cur = addDaysIso(cur, 1);
  }
  return dates;
}

export function buildWeekDates(anchorDateIso: string): string[] {
  const base = isValidIsoDate(anchorDateIso) ? anchorDateIso : todayIsoLocal();
  const dow = isoDayOfWeek(base);
  const monday = addDaysIso(base, -(dow - 1));
  return Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
}

export function buildMonthGrid(anchorDateIso: string): string[] {
  const base = isValidIsoDate(anchorDateIso) ? anchorDateIso : todayIsoLocal();
  const firstOfMonth = `${base.slice(0, 7)}-01`;
  const startDow = isoDayOfWeek(firstOfMonth);
  const gridStart = addDaysIso(firstOfMonth, -(startDow - 1));
  return Array.from({ length: 42 }, (_, i) => addDaysIso(gridStart, i));
}

export function argbToCssHex(colorHex: number | null | undefined): string {
  const valid =
    colorHex !== null &&
    colorHex !== undefined &&
    typeof colorHex !== 'boolean' &&
    String(colorHex).trim() !== '' &&
    Number.isFinite(Number(colorHex));
  const num = valid ? Number(colorHex) >>> 0 : 0xff38bdf8;
  return `#${(num & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function parseBlocksJson(raw: string): ScheduleBlockSlot[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('blocksJson must be a JSON array');
  }
  return parsed.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('blocksJson entry must be an object');
    }
    const obj = item as Record<string, unknown>;
    const dayOfWeek = Number(obj.dayOfWeek);
    const startTime = String(obj.startTime ?? '');
    const endTime = String(obj.endTime ?? '');
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 1 || dayOfWeek > 7) {
      throw new Error('blocksJson dayOfWeek must be 1..7');
    }
    if (!isValidTimeText(startTime) || !isValidTimeText(endTime, true)) {
      throw new Error('blocksJson startTime/endTime must be valid HH:mm');
    }
    return {
      dayOfWeek,
      blockLabel: String(obj.blockLabel ?? ''),
      startTime,
      endTime,
      location: String(obj.location ?? ''),
    };
  });
}

export function parseLunchBreaksJson(raw: string): DayLunchBreak[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('lunchBreaksJson must be a JSON array');
  }
  return parsed.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('lunchBreaksJson entry must be an object');
    }
    const obj = item as Record<string, unknown>;
    const dayOfWeek = Number(obj.dayOfWeek);
    const startTime = String(obj.startTime ?? '');
    const endTime = String(obj.endTime ?? '');
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 1 || dayOfWeek > 7) {
      throw new Error('lunchBreaksJson dayOfWeek must be 1..7');
    }
    if (!isValidTimeText(startTime) || !isValidTimeText(endTime, true)) {
      throw new Error('lunchBreaksJson startTime/endTime must be valid HH:mm');
    }
    return { dayOfWeek, startTime, endTime };
  });
}

export function subtractInterval(
  start: number,
  end: number,
  cutStart: number,
  cutEnd: number,
): Array<[number, number]> {
  if (end <= start) return [];
  if (cutEnd <= start || cutStart >= end) {
    return [[start, end]];
  }
  const out: Array<[number, number]> = [];
  if (cutStart > start) {
    out.push([start, Math.min(end, cutStart)]);
  }
  if (cutEnd < end) {
    out.push([Math.max(start, cutEnd), end]);
  }
  return out;
}

export function subtractAllIntervals(
  intervals: Array<[number, number]>,
  cuts: Array<[number, number]>,
): Array<[number, number]> {
  let current = intervals.filter(([s, e]) => e > s);
  for (const [cs, ce] of cuts) {
    if (ce <= cs) continue;
    const next: Array<[number, number]> = [];
    for (const [s, e] of current) {
      next.push(...subtractInterval(s, e, cs, ce));
    }
    current = next;
  }
  return current;
}

export function dayOffAppliesToActivity(
  off: CalendarDayOffDto,
  act: CalendarActivityDto,
): boolean {
  if (off.isDeleted) return false;
  const offOwner = (off.ownerUserId ?? '').trim();
  const actOwner = (act.ownerUserId ?? '').trim();
  if (offOwner && actOwner && offOwner !== actOwner) {
    return false;
  }
  switch (off.targetActivityType) {
    case 'ALL':
      return true;
    case 'WORK':
    case 'CLASS':
    case 'EVENT':
      return act.activityType === off.targetActivityType;
    case 'SPECIFIC':
      return off.targetActivityId !== null && off.targetActivityId === act.activityId;
    default:
      return false;
  }
}

export function resolveCalendarSchedule(
  activities: CalendarActivityDto[],
  daysOff: CalendarDayOffDto[],
  fromIso: string,
  toIso: string,
  viewerUserId?: string,
): CalendarScheduleResponse {
  const dates = enumerateDatesInclusive(fromIso, toIso);
  const days: Record<string, CalendarScheduleSlotDto[]> = {};
  const suspendedByDay: Record<string, string[]> = {};

  const visibleActivities = activities.filter(
    (a) =>
      !a.isDeleted &&
      (a.visibilityScope !== 'SELF' || !viewerUserId || a.ownerUserId === viewerUserId),
  );
  const visibleDaysOff = daysOff.filter(
    (d) =>
      !d.isDeleted &&
      (d.visibilityScope !== 'SELF' || !viewerUserId || d.ownerUserId === viewerUserId),
  );

  for (const dateIso of dates) {
    const slots: CalendarScheduleSlotDto[] = [];
    const suspended: string[] = [];
    const dow = isoDayOfWeek(dateIso);

    for (const act of visibleActivities) {
      const effectiveEnd = act.endDateIso || act.startDateIso;
      const occurs = act.isRecurringWeekly
        ? Boolean(act.startDateIso) &&
          dateIso >= act.startDateIso &&
          (act.endDateIso === '' || dateIso <= act.endDateIso)
        : Boolean(act.startDateIso) &&
          dateIso >= act.startDateIso &&
          dateIso <= effectiveEnd;

      if (!occurs) continue;

      const matchingDaysOff = visibleDaysOff.filter(
        (off) =>
          dateIso >= off.startDateIso &&
          dateIso <= (off.endDateIso || off.startDateIso) &&
          dayOffAppliesToActivity(off, act),
      );

      if (matchingDaysOff.some((off) => off.isFullDay)) {
        suspended.push(act.title);
        continue;
      }

      const partialCuts: Array<[number, number]> = [];
      for (const off of matchingDaysOff) {
        if (off.isFullDay) continue;
        const cs = parseTimeMinutes(off.startTimeText) ?? 0;
        const ce = parseTimeMinutes(off.endTimeText, true) ?? 1440;
        if (ce > cs) {
          partialCuts.push([cs, ce]);
        }
      }

      interface RawBlock {
        interval: [number, number];
        blockLabel?: string;
        location: string;
        isAllDay?: boolean;
      }
      const rawBlocks: RawBlock[] = [];

      let parsedBlocks: ScheduleBlockSlot[] = [];
      try {
        parsedBlocks = parseBlocksJson(act.blocksJson || '[]');
      } catch {
        parsedBlocks = [];
      }

      if (act.isRecurringWeekly) {
        const dayBlocks = parsedBlocks.filter((b) => b.dayOfWeek === dow);
        if (dayBlocks.length > 0) {
          for (const b of dayBlocks) {
            const s = parseTimeMinutes(b.startTime) ?? 480;
            const e = parseTimeMinutes(b.endTime, true) ?? 1020;
            if (e > s) {
              rawBlocks.push({
                interval: [s, e],
                blockLabel: b.blockLabel || undefined,
                location: b.location || act.location,
              });
            }
          }
        } else if (parsedBlocks.length === 0) {
          if (act.isAllDay) {
            rawBlocks.push({ interval: [0, 1440], location: act.location, isAllDay: true });
          } else {
            const s = parseTimeMinutes(act.startTimeText) ?? 480;
            const e = parseTimeMinutes(act.endTimeText, true) ?? 1020;
            if (e > s) {
              rawBlocks.push({ interval: [s, e], location: act.location });
            }
          }
        }
      } else if (act.isAllDay) {
        rawBlocks.push({ interval: [0, 1440], location: act.location, isAllDay: true });
      } else {
        const s = parseTimeMinutes(act.startTimeText) ?? 0;
        const e = parseTimeMinutes(act.endTimeText, true) ?? 1440;
        if (e > s) {
          rawBlocks.push({ interval: [s, e], location: act.location });
        } else {
          // Cross-midnight multi-day span safety
          if (act.startDateIso === effectiveEnd || dateIso === act.startDateIso) {
            rawBlocks.push({ interval: [s, 1440], location: act.location });
          } else if (dateIso === effectiveEnd) {
            rawBlocks.push({ interval: [0, Math.max(1, e)], location: act.location });
          } else {
            rawBlocks.push({ interval: [0, 1440], location: act.location });
          }
        }
      }

      let lunchRaw: Array<[number, number]> = [];
      if (act.activityType === 'WORK' || act.activityType === 'CLASS') {
        try {
          const breaks = parseLunchBreaksJson(act.lunchBreaksJson || '[]').filter(
            (b) => b.dayOfWeek === dow,
          );
          lunchRaw = breaks
            .map(
              (b) =>
                [parseTimeMinutes(b.startTime) ?? 0, parseTimeMinutes(b.endTime, true) ?? 0] as [
                  number,
                  number,
                ],
            )
            .filter(([s, e]) => e > s);
        } catch {
          lunchRaw = [];
        }
      }

      let actHadSurvivingSlot = false;
      const emittedLunchKeys = new Set<string>();
      for (const blk of rawBlocks) {
        let remaining =
          blk.isAllDay && partialCuts.length === 0
            ? [blk.interval]
            : subtractAllIntervals([blk.interval], partialCuts);

        if (remaining.length === 0) {
          continue;
        }
        actHadSurvivingSlot = true;

        const blockLunchParts: Array<[number, number]> = [];
        if (!blk.isAllDay && lunchRaw.length > 0) {
          for (const [ls, le] of lunchRaw) {
            const overlapsSlot = remaining.some(([rs, re]) => ls < re && le > rs);
            if (overlapsSlot) {
              const lunchParts = subtractAllIntervals([[ls, le]], partialCuts);
              for (const [lps, lpe] of lunchParts) {
                const key = `${lps}:${lpe}`;
                if (!emittedLunchKeys.has(key)) {
                  emittedLunchKeys.add(key);
                  blockLunchParts.push([lps, lpe]);
                }
              }
              remaining = subtractAllIntervals(remaining, [[ls, le]]);
            }
          }
        }

        for (const [rs, re] of remaining) {
          slots.push({
            activityId: act.activityId,
            title: act.title,
            activityType: act.activityType,
            ownerUserId: act.ownerUserId,
            startTime: formatMinutes(rs),
            endTime: formatMinutes(re),
            blockLabel: blk.blockLabel,
            location: blk.location,
            colorHex: act.colorHex,
            isAllDay: blk.isAllDay,
          });
        }

        for (const [ls, le] of blockLunchParts) {
          slots.push({
            activityId: act.activityId,
            title: `${act.title} — Lunch`,
            activityType: act.activityType,
            ownerUserId: act.ownerUserId,
            startTime: formatMinutes(ls),
            endTime: formatMinutes(le),
            blockLabel: 'Lunch',
            location: act.location,
            colorHex: 0xff10b981,
            isLunchCut: true,
          });
        }
      }

      if (rawBlocks.length > 0 && !actHadSurvivingSlot) {
        suspended.push(act.title);
      }
    }

    slots.sort(
      (a, b) => a.startTime.localeCompare(b.startTime) || a.title.localeCompare(b.title),
    );
    days[dateIso] = slots;
    if (suspended.length > 0) {
      suspendedByDay[dateIso] = suspended;
    }
  }

  return { from: fromIso, to: toIso, days, suspendedByDay };
}

export function computeNextChoreDueDate(
  chore: Pick<
    HouseholdChoreDto,
    'scheduleMode' | 'repeatEveryDays' | 'daysOfWeekCsv' | 'nextDueDateIso'
  >,
  completedDateIso: string,
): string {
  if (chore.scheduleMode === 'EVERY_N_DAYS') {
    const step = Math.max(1, Number(chore.repeatEveryDays) || 1);
    return addDaysIso(completedDateIso, step);
  }
  if (chore.scheduleMode === 'WEEKLY_DAYS') {
    const allowedDays = new Set(
      chore.daysOfWeekCsv
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7),
    );
    const anchor =
      chore.nextDueDateIso && chore.nextDueDateIso > completedDateIso
        ? chore.nextDueDateIso
        : completedDateIso;
    if (allowedDays.size > 0) {
      for (let offset = 1; offset <= 14; offset++) {
        const candidate = addDaysIso(anchor, offset);
        if (allowedDays.has(isoDayOfWeek(candidate))) {
          return candidate;
        }
      }
    }
    return addDaysIso(anchor, 7);
  }
  return completedDateIso;
}

export function appendChoreCompletionHistory(
  historyJson: string,
  entry: ChoreCompletionEntry,
  maxEntries = 20,
): string {
  let existing: ChoreCompletionEntry[] = [];
  try {
    const parsed = JSON.parse(historyJson || '[]') as unknown;
    if (Array.isArray(parsed)) {
      existing = parsed as ChoreCompletionEntry[];
    }
  } catch {
    existing = [];
  }
  return JSON.stringify([entry, ...existing].slice(0, maxEntries));
}

export function parseChoreCompletionHistory(historyJson: string): ChoreCompletionEntry[] {
  try {
    const parsed = JSON.parse(historyJson || '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as ChoreCompletionEntry[]) : [];
  } catch {
    return [];
  }
}

export function doesChoreOccurOnDate(
  chore: HouseholdChoreDto,
  targetDateIso: string,
): boolean {
  if (chore.isDeleted || !isValidIsoDate(targetDateIso) || !isValidIsoDate(chore.nextDueDateIso)) {
    return false;
  }
  if (targetDateIso === chore.nextDueDateIso) return true;
  if (targetDateIso < chore.nextDueDateIso) return false;
  if (chore.scheduleMode === 'ONCE') return false;
  if (chore.scheduleMode === 'EVERY_N_DAYS') {
    const step = Math.max(1, Number(chore.repeatEveryDays) || 1);
    const tMs = Date.parse(`${targetDateIso}T00:00:00Z`);
    const nMs = Date.parse(`${chore.nextDueDateIso}T00:00:00Z`);
    const diffDays = Math.round((tMs - nMs) / 86_400_000);
    return diffDays >= 0 && diffDays % step === 0;
  }
  if (chore.scheduleMode === 'WEEKLY_DAYS') {
    const allowedDays = new Set(
      chore.daysOfWeekCsv
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7),
    );
    return allowedDays.has(isoDayOfWeek(targetDateIso));
  }
  return false;
}
