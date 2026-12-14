import type {
  FinanceDeadline,
  FinanceForecastPoint,
  FinanceForecastResponse,
  FinanceRecurringRule,
} from '@adstratica/shared';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function todayIsoUtc(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function currentMonthIsoUtc(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export function parseIsoDateParts(dateIso: string): { year: number; month: number; day: number } | null {
  const m = ISO_DATE_RE.exec(dateIso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function isValidIsoDate(dateIso: string): boolean {
  return parseIsoDateParts(dateIso) !== null;
}

export function formatIsoDateParts(year: number, month: number, day: number): string {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function daysInMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysIso(dateIso: string, days: number): string {
  const parts = parseIsoDateParts(dateIso);
  if (!parts) {
    throw new Error(`Invalid ISO date: ${dateIso}`);
  }
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return formatIsoDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function advanceRecurringDateIso(
  dateIso: string,
  intervalUnit: 'daily' | 'weekly' | 'monthly' | 'yearly',
  intervalCount: number,
  anchorDay?: number,
): string {
  const count = Math.max(1, Math.trunc(intervalCount));
  const parts = parseIsoDateParts(dateIso);
  if (!parts) {
    throw new Error(`Invalid ISO date: ${dateIso}`);
  }

  if (intervalUnit === 'daily') {
    return addDaysIso(dateIso, count);
  }
  if (intervalUnit === 'weekly') {
    return addDaysIso(dateIso, count * 7);
  }
  if (intervalUnit === 'monthly') {
    const totalMonths = parts.year * 12 + (parts.month - 1) + count;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    const maxDay = daysInMonthUtc(targetYear, targetMonth);
    const desiredDay = anchorDay ?? parts.day;
    return formatIsoDateParts(targetYear, targetMonth, Math.min(desiredDay, maxDay));
  }
  // yearly
  const targetYear = parts.year + count;
  const maxDay = daysInMonthUtc(targetYear, parts.month);
  const desiredDay = anchorDay ?? parts.day;
  return formatIsoDateParts(targetYear, parts.month, Math.min(desiredDay, maxDay));
}

function formatSimpleClp(amount: number): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

export interface ForecastInput {
  startingBalanceClp: number;
  startDateIso?: string;
  days: number;
  recurringRules: FinanceRecurringRule[];
  unpaidDeadlines: FinanceDeadline[];
  includedAccountIds?: Set<string>;
}

export function computeFinanceForecast(input: ForecastInput): FinanceForecastResponse {
  const startDateIso = input.startDateIso ?? todayIsoUtc();
  const startParts = parseIsoDateParts(startDateIso);
  if (!startParts) {
    throw new Error(`Invalid ISO date: ${startDateIso}`);
  }
  const days = Math.max(1, Math.min(365, Math.trunc(input.days)));
  const endDateIso = addDaysIso(startDateIso, days);

  interface RuleCursor {
    rule: FinanceRecurringRule;
    cursorIso: string;
    anchorDay: number;
  }

  const ruleCursors: RuleCursor[] = [];
  for (const rule of input.recurringRules) {
    if (!rule.isActive) continue;
    if (input.includedAccountIds && !input.includedAccountIds.has(rule.accountId)) {
      continue;
    }
    const parts = parseIsoDateParts(rule.nextRunDateIso);
    if (!parts) continue;
    let cursorIso = rule.nextRunDateIso;
    const anchorDay = rule.anchorDay ?? parts.day;
    const count = Math.max(1, Math.trunc(rule.intervalCount));

    if (cursorIso < startDateIso) {
      if (rule.intervalUnit === 'daily' || rule.intervalUnit === 'weekly') {
        const stepDays = rule.intervalUnit === 'daily' ? count : count * 7;
        const startMs = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
        const cursorMs = Date.UTC(parts.year, parts.month - 1, parts.day);
        const diffDays = Math.floor((startMs - cursorMs) / 86400000);
        if (diffDays > 0) {
          const steps = Math.ceil(diffDays / stepDays);
          cursorIso = addDaysIso(cursorIso, steps * stepDays);
        }
      } else if (rule.intervalUnit === 'monthly') {
        const monthsDiff = (startParts.year - parts.year) * 12 + (startParts.month - parts.month);
        if (monthsDiff > count) {
          const steps = Math.floor(monthsDiff / count) - 1;
          const totalMonths = parts.year * 12 + (parts.month - 1) + steps * count;
          const targetYear = Math.floor(totalMonths / 12);
          const targetMonth = (totalMonths % 12) + 1;
          const maxDay = daysInMonthUtc(targetYear, targetMonth);
          cursorIso = formatIsoDateParts(targetYear, targetMonth, Math.min(anchorDay, maxDay));
        }
      } else {
        const yearsDiff = startParts.year - parts.year;
        if (yearsDiff > count) {
          const steps = Math.floor(yearsDiff / count) - 1;
          const targetYear = parts.year + steps * count;
          const maxDay = daysInMonthUtc(targetYear, parts.month);
          cursorIso = formatIsoDateParts(targetYear, parts.month, Math.min(anchorDay, maxDay));
        }
      }
      while (cursorIso < startDateIso) {
        cursorIso = advanceRecurringDateIso(cursorIso, rule.intervalUnit, count, anchorDay);
      }
    }

    if (cursorIso >= startDateIso && cursorIso <= endDateIso) {
      ruleCursors.push({ rule, cursorIso, anchorDay });
    }
  }

  const deadlinesByDate = new Map<string, FinanceDeadline[]>();
  for (const dl of input.unpaidDeadlines) {
    if (dl.isPaid) continue;
    if (
      input.includedAccountIds &&
      dl.accountId &&
      !input.includedAccountIds.has(dl.accountId)
    ) {
      continue;
    }
    if (dl.dueDateIso < startDateIso || dl.dueDateIso > endDateIso) continue;
    const list = deadlinesByDate.get(dl.dueDateIso) ?? [];
    list.push(dl);
    deadlinesByDate.set(dl.dueDateIso, list);
  }

  let runningBalanceClp = Math.round(input.startingBalanceClp);
  const points: FinanceForecastPoint[] = [];

  for (let d = 0; d <= days; d += 1) {
    const dateIso = addDaysIso(startDateIso, d);
    let deltaClp = 0;
    const events: string[] = [];

    for (const rc of ruleCursors) {
      let guard = 0;
      while (rc.cursorIso === dateIso && guard < 32) {
        const signed = rc.rule.type === 'income' ? rc.rule.amountClp : -rc.rule.amountClp;
        deltaClp += signed;
        const signStr = signed >= 0 ? '+' : '-';
        events.push(`Recurring: ${rc.rule.title} (${signStr}${formatSimpleClp(Math.abs(signed))})`);
        rc.cursorIso = advanceRecurringDateIso(
          rc.cursorIso,
          rc.rule.intervalUnit,
          rc.rule.intervalCount,
          rc.anchorDay,
        );
        guard += 1;
      }
    }

    const dayDeadlines = deadlinesByDate.get(dateIso);
    if (dayDeadlines) {
      for (const dl of dayDeadlines) {
        const amountClp = Math.round(dl.amountClp);
        deltaClp -= amountClp;
        events.push(`Deadline: ${dl.title} (-${formatSimpleClp(amountClp)})`);
      }
    }

    runningBalanceClp += deltaClp;
    points.push({
      dateIso,
      projectedTotalClp: runningBalanceClp,
      projectedBalanceClp: runningBalanceClp,
      deltaClp,
      events,
    });
  }

  const startingBalanceClp = Math.round(input.startingBalanceClp);
  return {
    startingBalanceClp,
    startBalanceClp: startingBalanceClp,
    currentTotalClp: startingBalanceClp,
    days,
    points,
    timeline: points,
  };
}
