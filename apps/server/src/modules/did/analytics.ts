import type {
  DidAlter,
  DidAnalyticsResponse,
  DidCoFrontPairStat,
  DidFrontAnalyticsEntry,
  DidFrontSwitch,
  DidSubsystem,
  DidSubsystemAnalyticsEntry,
} from '@adstratica/shared';

interface Interval {
  start: number;
  end: number;
}

interface ClippedSlice {
  start: number;
  end: number;
  memberIds: string[];
}

export function parseAnalyticsBoundMs(
  raw: string | undefined,
  bound: 'start' | 'end',
): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const suffix = bound === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    return Date.parse(`${trimmed}${suffix}`);
  }

  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    return Number.isFinite(num) ? Math.trunc(num) : Number.NaN;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [{ start: sorted[0]!.start, end: sorted[0]!.end }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (cur.start <= last.end) {
      if (cur.end > last.end) {
        last.end = cur.end;
      }
    } else {
      merged.push({ start: cur.start, end: cur.end });
    }
  }
  return merged;
}

function sumMergedDuration(intervals: Interval[]): number {
  let total = 0;
  for (const iv of mergeIntervals(intervals)) {
    total += Math.max(0, iv.end - iv.start);
  }
  return total;
}

function roundTwo(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function computeDidAnalytics(params: {
  alters: DidAlter[];
  subsystems: DidSubsystem[];
  switches: DidFrontSwitch[];
  fromMs?: number | null;
  toMs?: number | null;
  nowMs?: number;
}): DidAnalyticsResponse {
  const nowMs = params.nowMs ?? Date.now();
  const windowStartMs = params.fromMs ?? 0;
  const windowEndMs = params.toMs ?? nowMs;

  if (windowEndMs < windowStartMs) {
    throw new Error('Analytics end time cannot be earlier than start time');
  }

  const alterMap = new Map<string, DidAlter>(params.alters.map((a) => [a.id, a]));
  const memberIntervals = new Map<string, Interval[]>();
  const memberSwitchCount = new Map<string, number>();
  const slices: ClippedSlice[] = [];

  for (const sw of params.switches) {
    const rawStart = sw.startTimeMs;
    const rawEnd = sw.endTimeMs ?? nowMs;
    const clampedStart = Math.max(rawStart, windowStartMs);
    const clampedEnd = Math.min(rawEnd, windowEndMs);
    if (clampedEnd <= clampedStart) continue;

    const uniqueMembers = Array.from(new Set(sw.memberIds));
    const hasCustomFronts = (sw.customFrontIds?.length ?? 0) > 0;
    if (uniqueMembers.length === 0 && !hasCustomFronts) continue;

    slices.push({
      start: clampedStart,
      end: clampedEnd,
      memberIds: uniqueMembers,
    });

    for (const memberId of uniqueMembers) {
      const list = memberIntervals.get(memberId);
      if (list) {
        list.push({ start: clampedStart, end: clampedEnd });
      } else {
        memberIntervals.set(memberId, [{ start: clampedStart, end: clampedEnd }]);
      }
      memberSwitchCount.set(memberId, (memberSwitchCount.get(memberId) ?? 0) + 1);
    }
  }

  // Sweep-line for wall-clock totalFrontedMs, coFrontOverlapMs, and pairwise co-front stats
  let totalFrontedMs = 0;
  let coFrontOverlapMs = 0;
  const pairDurations = new Map<string, number>();

  if (slices.length > 0) {
    const boundaries = Array.from(
      new Set(slices.flatMap((s) => [s.start, s.end])),
    ).sort((a, b) => a - b);

    for (let i = 0; i < boundaries.length - 1; i++) {
      const segStart = boundaries[i]!;
      const segEnd = boundaries[i + 1]!;
      const dt = segEnd - segStart;
      if (dt <= 0) continue;

      let hasAnySwitch = false;
      const activeMembersSet = new Set<string>();

      for (const s of slices) {
        if (s.start <= segStart && s.end >= segEnd) {
          hasAnySwitch = true;
          for (const mId of s.memberIds) {
            activeMembersSet.add(mId);
          }
        }
      }

      if (!hasAnySwitch) continue;
      totalFrontedMs += dt;

      if (activeMembersSet.size >= 2) {
        coFrontOverlapMs += dt;
        const activeList = Array.from(activeMembersSet).sort();
        for (let a = 0; a < activeList.length; a++) {
          for (let b = a + 1; b < activeList.length; b++) {
            const key = `${activeList[a]}::${activeList[b]}`;
            pairDurations.set(key, (pairDurations.get(key) ?? 0) + dt);
          }
        }
      }
    }
  }

  const durationByMember = new Map<string, number>();
  for (const [memberId, intervals] of memberIntervals.entries()) {
    durationByMember.set(memberId, sumMergedDuration(intervals));
  }

  // Include all non-archived alters plus any alter (archived or referenced) with duration > 0
  const candidateIds = new Set<string>();
  for (const alter of params.alters) {
    if (!alter.isArchived || (durationByMember.get(alter.id) ?? 0) > 0) {
      candidateIds.add(alter.id);
    }
  }
  for (const memberId of durationByMember.keys()) {
    candidateIds.add(memberId);
  }

  let sumMemberDurations = 0;
  for (const memberId of candidateIds) {
    sumMemberDurations += durationByMember.get(memberId) ?? 0;
  }

  const entries: DidFrontAnalyticsEntry[] = Array.from(candidateIds)
    .map((memberId) => {
      const alter = alterMap.get(memberId);
      const totalDurationMs = durationByMember.get(memberId) ?? 0;
      const switchCount = memberSwitchCount.get(memberId) ?? 0;
      const percentage =
        sumMemberDurations > 0 ? roundTwo((totalDurationMs / sumMemberDurations) * 100) : 0;
      return {
        memberId,
        memberName: alter?.name ?? memberId,
        color: alter?.color ?? '#6366f1',
        totalDurationMs,
        switchCount,
        percentage,
      };
    })
    .sort((a, b) => b.totalDurationMs - a.totalDurationMs || a.memberName.localeCompare(b.memberName));

  const subsystemsAnalytics: DidSubsystemAnalyticsEntry[] = params.subsystems
    .map((sub) => {
      const memberIds = new Set<string>(sub.memberIds ?? []);
      for (const alter of params.alters) {
        if (alter.subsystemId === sub.id || alter.subsystemIds?.includes(sub.id)) {
          memberIds.add(alter.id);
        }
      }
      const subIntervals: Interval[] = [];
      for (const mId of memberIds) {
        const ivs = memberIntervals.get(mId);
        if (ivs) subIntervals.push(...ivs);
      }
      const totalDurationMs = sumMergedDuration(subIntervals);
      const percentage =
        totalFrontedMs > 0 ? roundTwo((totalDurationMs / totalFrontedMs) * 100) : 0;
      return {
        subsystemId: sub.id,
        subsystemName: sub.name,
        color: sub.color,
        totalDurationMs,
        memberCount: memberIds.size,
        percentage,
      };
    })
    .sort(
      (a, b) =>
        b.totalDurationMs - a.totalDurationMs || a.subsystemName.localeCompare(b.subsystemName),
    );

  const coFrontPairs: DidCoFrontPairStat[] = Array.from(pairDurations.entries())
    .map(([key, durationMs]) => {
      const [idA, idB] = key.split('::') as [string, string];
      const nameA = alterMap.get(idA)?.name ?? idA;
      const nameB = alterMap.get(idB)?.name ?? idB;
      return {
        memberIds: [idA, idB] as [string, string],
        memberNames: [nameA, nameB] as [string, string],
        durationMs,
        percentageOfFronted:
          totalFrontedMs > 0 ? roundTwo((durationMs / totalFrontedMs) * 100) : 0,
      };
    })
    .sort((a, b) => b.durationMs - a.durationMs);

  return {
    fromMs: windowStartMs,
    toMs: windowEndMs,
    totalFrontedMs,
    coFrontOverlapMs,
    entries,
    subsystems: subsystemsAnalytics,
    coFrontPairs,
  };
}
