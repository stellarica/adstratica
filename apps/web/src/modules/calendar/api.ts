import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarOverlaysResponse,
  CalendarScheduleResponse,
  CalendarTaskDto,
  HouseholdChoreDto,
  MihogarSyncResultDto,
  MihogarSyncStatus,
  UnifiedCalendarEventDto,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';

export const calendarApi = {
  getOverlays: (from: string, to: string) =>
    apiFetch<CalendarOverlaysResponse>(
      `/api/v1/calendar/overlays?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),

  getSchedule: (from: string, to: string, homeId?: string) =>
    apiFetch<CalendarScheduleResponse>(
      `/api/v1/calendar/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${
        homeId ? `&homeId=${encodeURIComponent(homeId)}` : ''
      }`,
    ),

  listActivities: async (homeId?: string): Promise<CalendarActivityDto[]> => {
    const res = await apiFetch<{ activities: CalendarActivityDto[] }>(
      `/api/v1/calendar/activities${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    );
    return res.activities ?? [];
  },

  createActivity: (payload: Partial<CalendarActivityDto> & { title: string; startDateIso: string }) =>
    apiFetch<CalendarActivityDto>('/api/v1/calendar/activities', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateActivity: (activityId: number, payload: Partial<CalendarActivityDto>) =>
    apiFetch<CalendarActivityDto>(`/api/v1/calendar/activities/${activityId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteActivity: (activityId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/v1/calendar/activities/${activityId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
      { method: 'DELETE' },
    ),

  listDaysOff: async (homeId?: string): Promise<CalendarDayOffDto[]> => {
    const res = await apiFetch<{ daysOff: CalendarDayOffDto[] }>(
      `/api/v1/calendar/days-off${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    );
    return res.daysOff ?? [];
  },

  createDayOff: (payload: Partial<CalendarDayOffDto> & { title: string; startDateIso: string }) =>
    apiFetch<CalendarDayOffDto>('/api/v1/calendar/days-off', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDayOff: (dayOffId: number, payload: Partial<CalendarDayOffDto>) =>
    apiFetch<CalendarDayOffDto>(`/api/v1/calendar/days-off/${dayOffId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteDayOff: (dayOffId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/v1/calendar/days-off/${dayOffId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
      { method: 'DELETE' },
    ),

  listTasks: async (homeId?: string): Promise<CalendarTaskDto[]> => {
    const res = await apiFetch<{ tasks: CalendarTaskDto[] }>(
      `/api/v1/calendar/tasks${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    );
    return res.tasks ?? [];
  },

  createTask: (payload: Partial<CalendarTaskDto> & { title: string; dueDateIso: string }) =>
    apiFetch<CalendarTaskDto>('/api/v1/calendar/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTask: (taskId: number, payload: Partial<CalendarTaskDto>) =>
    apiFetch<CalendarTaskDto>(`/api/v1/calendar/tasks/${taskId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  completeTask: (taskId: number, isCompleted = true, homeId?: string) =>
    apiFetch<CalendarTaskDto>(`/api/v1/calendar/tasks/${taskId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ isCompleted, ...(homeId ? { homeId } : {}) }),
    }),

  deleteTask: (taskId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/v1/calendar/tasks/${taskId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
      { method: 'DELETE' },
    ),

  listChores: async (homeId?: string): Promise<HouseholdChoreDto[]> => {
    const res = await apiFetch<{ chores: HouseholdChoreDto[] }>(
      `/api/v1/calendar/chores${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    );
    return res.chores ?? [];
  },

  createChore: (payload: Partial<HouseholdChoreDto> & { title: string; nextDueDateIso: string }) =>
    apiFetch<HouseholdChoreDto>('/api/v1/calendar/chores', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateChore: (choreId: number, payload: Partial<HouseholdChoreDto>) =>
    apiFetch<HouseholdChoreDto>(`/api/v1/calendar/chores/${choreId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  completeChore: (choreId: number, completedDateIso: string, homeId?: string) =>
    apiFetch<HouseholdChoreDto>(`/api/v1/calendar/chores/${choreId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ completedDateIso, ...(homeId ? { homeId } : {}) }),
    }),

  deleteChore: (choreId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/v1/calendar/chores/${choreId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
      { method: 'DELETE' },
    ),

  getMihogarStatus: () => apiFetch<MihogarSyncStatus>('/api/v1/mihogar/status'),

  syncMihogar: (homeId?: string) =>
    apiFetch<MihogarSyncResultDto>('/api/v1/mihogar/sync', {
      method: 'POST',
      body: JSON.stringify({ ...(homeId ? { homeId } : {}), mode: 'two-way' }),
    }),

  listUnifiedEvents: async (q?: string, homeId?: string): Promise<UnifiedCalendarEventDto[]> => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (homeId) params.set('homeId', homeId);
    const qs = params.toString();
    const res = await apiFetch<{ events: UnifiedCalendarEventDto[] }>(
      `/api/v1/calendar/events${qs ? `?${qs}` : ''}`,
    );
    return res.events ?? [];
  },
};
