export interface FinanceDeadlineOverlayDto {
  id: string;
  title: string;
  amountClp: number;
  currency: string;
  dueDateIso: string;
  isPaid: boolean;
  accountId: string;
}

export interface DidFrontOverlayDto {
  id: string;
  startTimeMs: number;
  endTimeMs: number | null;
  memberIds: string[];
  memberNames: string[];
  colors: string[];
  customStatus: string | null;
}

export interface CalendarOverlaysResponse {
  from: string;
  to: string;
  financeDeadlines: FinanceDeadlineOverlayDto[];
  didFrontHistory: DidFrontOverlayDto[];
  didSwitches?: DidFrontOverlayDto[];
}

export type UnifiedCalendarEventSource =
  | 'mihogar_activity'
  | 'mihogar_dayoff'
  | 'mihogar_task'
  | 'mihogar_chore'
  | 'finance_deadline'
  | 'did_switch';

export interface UnifiedCalendarEventDto {
  id: string;
  source: UnifiedCalendarEventSource;
  title: string;
  startDateIso: string;
  endDateIso?: string;
  startTimeText?: string;
  endTimeText?: string;
  isAllDay: boolean;
  colorHex?: string;
  metadata?: Record<string, unknown>;
}

export interface ScheduleBlockSlot {
  dayOfWeek: number;
  blockLabel: string;
  startTime: string;
  endTime: string;
  location: string;
}

export interface DayLunchBreak {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface PurchaseRequestItem {
  name: string;
  quantity: number;
}

export interface ChoreCompletionEntry {
  doneByUserId: string;
  doneByName: string;
  doneAtMillis: number;
  doneDateText: string;
}

export interface CalendarScheduleSlotDto {
  activityId: number;
  title: string;
  activityType: string;
  ownerUserId: string;
  startTime: string;
  endTime: string;
  blockLabel?: string;
  location: string;
  colorHex: number;
  isLunchCut?: boolean;
  isAllDay?: boolean;
}

export interface CalendarScheduleResponse {
  from: string;
  to: string;
  days: Record<string, CalendarScheduleSlotDto[]>;
  suspendedByDay?: Record<string, string[]>;
}
