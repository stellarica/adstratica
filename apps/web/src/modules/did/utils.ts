import type {
  DidAlter,
  DidPoll,
  DidPollVote,
} from '@adstratica/shared';

export function safePercentage(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  const raw = Math.round((part / total) * 10000) / 100;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, raw));
}

export function formatPercentageLabel(percentage: number): string {
  if (!Number.isFinite(percentage) || percentage <= 0) {
    return '0.0%';
  }
  return `${percentage.toFixed(1)}%`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m';
  }
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
  }
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function formatTimestampLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) {
    return 'Live';
  }
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

export function filterAlters(
  alters: DidAlter[],
  options: {
    subsystemId?: string;
    search?: string;
    includeArchived?: boolean;
  },
): DidAlter[] {
  const needle = (options.search ?? '').trim().toLowerCase();
  const subId = (options.subsystemId ?? '').trim();
  const includeArchived = options.includeArchived ?? false;

  return alters.filter((alter) => {
    if (!includeArchived && alter.isArchived) return false;
    if (subId) {
      const inSub =
        alter.subsystemId === subId ||
        (Array.isArray(alter.subsystemIds) && alter.subsystemIds.includes(subId));
      if (!inSub) return false;
    }
    if (needle) {
      const haystacks = [
        alter.name,
        alter.displayName ?? '',
        alter.pronouns ?? '',
        alter.role ?? '',
        alter.description ?? '',
      ];
      if (!haystacks.some((h) => h.toLowerCase().includes(needle))) {
        return false;
      }
    }
    return true;
  });
}

export interface PollTallyResult {
  totalVotes: number;
  countsByOption: Record<string, number>;
  percentagesByOption: Record<string, number>;
  votersByOption: Record<string, DidPollVote[]>;
}

export function tallyPollVotes(poll: DidPoll): PollTallyResult {
  const countsByOption: Record<string, number> = {};
  const votersByOption: Record<string, DidPollVote[]> = {};

  for (const opt of poll.options) {
    countsByOption[opt.id] = 0;
    votersByOption[opt.id] = [];
  }

  let totalVotes = 0;
  for (const vote of poll.votes) {
    if (vote.optionId in countsByOption) {
      countsByOption[vote.optionId] = (countsByOption[vote.optionId] ?? 0) + 1;
      votersByOption[vote.optionId]?.push(vote);
      totalVotes += 1;
    }
  }

  const percentagesByOption: Record<string, number> = {};
  for (const opt of poll.options) {
    percentagesByOption[opt.id] = safePercentage(countsByOption[opt.id] ?? 0, totalVotes);
  }

  return {
    totalVotes,
    countsByOption,
    percentagesByOption,
    votersByOption,
  };
}

export function dateRangeToQueryParams(fromDate: string, toDate: string): {
  from?: string;
  to?: string;
} {
  const from = fromDate.trim();
  const to = toDate.trim();
  return {
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export function parseCustomFieldsText(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

export function formatCustomFieldsText(metadata: Record<string, unknown> | undefined): string {
  if (!metadata) return '';
  return Object.entries(metadata)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join('\n');
}
