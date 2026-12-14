import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { HouseholdChoreDto } from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { CalendarView, msToIsoDate, msToTimeLabel } from '../CalendarView';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

describe('Unified Calendar + Overlays UI (F6)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_calendar_ui_test_token');
  });

  it('renders calendar-grid, activities, tasks, chore completion history, and Finance/DID overlay toggles', async () => {
    const today = todayIso();
    const swStart = Date.parse(`${today}T10:00:00.000Z`);

    let choresState: HouseholdChoreDto[] = [
      {
        choreId: 301,
        homeId: 'depto_principal',
        title: 'Regar Plantas UI',
        notes: '',
        scheduleMode: 'EVERY_N_DAYS',
        repeatEveryDays: 3,
        daysOfWeekCsv: '',
        scheduledTimeText: '',
        nextDueDateIso: today,
        assignedUserId: null,
        assignedUserName: null,
        visibilityScope: 'EVERYONE',
        createdByUserId: 'user_admin',
        lastDoneByUserId: null,
        lastDoneByName: null,
        lastDoneAtMillis: null,
        lastDoneDateText: null,
        completionHistoryJson: '[]',
        isDeleted: false,
        updatedAtMillis: 1000,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/calendar/activities')) {
        return jsonResponse({
          activities: [
            {
              activityId: 1,
              homeId: 'depto_principal',
              ownerUserId: 'user_admin',
              ownerName: 'Admin',
              title: 'Pega Gendarmería',
              activityType: 'WORK',
              visibilityScope: 'EVERYONE',
              colorHex: 4281908984,
              location: 'HQ',
              notes: '',
              isRecurringWeekly: true,
              startDateIso: '2026-01-01',
              endDateIso: '',
              isAllDay: false,
              startTimeText: '09:00',
              endTimeText: '18:00',
              blocksJson: JSON.stringify([
                { dayOfWeek: 1, blockLabel: 'Turno', startTime: '09:00', endTime: '18:00', location: 'HQ' },
                { dayOfWeek: 2, blockLabel: 'Turno', startTime: '09:00', endTime: '18:00', location: 'HQ' },
                { dayOfWeek: 3, blockLabel: 'Turno', startTime: '09:00', endTime: '18:00', location: 'HQ' },
                { dayOfWeek: 4, blockLabel: 'Turno', startTime: '09:00', endTime: '18:00', location: 'HQ' },
                { dayOfWeek: 5, blockLabel: 'Turno', startTime: '09:00', endTime: '18:00', location: 'HQ' },
              ]),
              lunchBreaksJson: JSON.stringify([
                { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' },
                { dayOfWeek: 2, startTime: '13:00', endTime: '14:00' },
                { dayOfWeek: 3, startTime: '13:00', endTime: '14:00' },
                { dayOfWeek: 4, startTime: '13:00', endTime: '14:00' },
                { dayOfWeek: 5, startTime: '13:00', endTime: '14:00' },
              ]),
              googleCalendarId: null,
              googleEventId: null,
              isDeleted: false,
              updatedAtMillis: 1000,
            },
          ],
        });
      }
      if (url.includes('/api/v1/calendar/days-off')) {
        return jsonResponse({ daysOff: [] });
      }
      if (url.includes('/api/v1/calendar/tasks')) {
        return jsonResponse({
          tasks: [
            {
              taskId: 201,
              homeId: 'depto_principal',
              ownerUserId: 'user_admin',
              ownerName: 'Admin',
              title: 'Revisar Medidor',
              notes: '',
              dueDateIso: today,
              dueTimeText: '',
              priority: 'HIGH',
              visibilityScope: 'EVERYONE',
              isCompleted: false,
              completedAtMillis: null,
              isDeleted: false,
              updatedAtMillis: 1000,
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/calendar/chores/301/complete') && method === 'POST') {
        const updated = {
          ...choresState[0],
          nextDueDateIso: '2026-12-05',
          lastDoneDateText: today,
          completionHistoryJson: JSON.stringify([
            { doneByUserId: 'user_admin', doneByName: 'Admin', doneAtMillis: 5000, doneDateText: today },
          ]),
        };
        choresState = [updated];
        return jsonResponse(updated);
      }
      if (url.includes('/api/v1/calendar/chores')) {
        return jsonResponse({ chores: choresState });
      }
      if (url.includes('/api/v1/calendar/overlays')) {
        return jsonResponse({
          from: '2026-11-01',
          to: '2026-12-15',
          financeDeadlines: [
            {
              id: 'dl-1',
              title: 'Arriendo UI',
              amountClp: 450000,
              currency: 'CLP',
              dueDateIso: today,
              isPaid: true,
              accountId: 'acc-1',
            },
          ],
          didFrontHistory: [
            {
              id: 'sw-1',
              startTimeMs: swStart,
              endTimeMs: swStart + 3600_000,
              memberIds: ['a1'],
              memberNames: ['NovaCal'],
              colors: ['#8B5CF6'],
              customStatus: 'Focused',
            },
          ],
          didSwitches: [
            {
              id: 'sw-1',
              startTimeMs: swStart,
              endTimeMs: swStart + 3600_000,
              memberIds: ['a1'],
              memberNames: ['NovaCal'],
              colors: ['#8B5CF6'],
              customStatus: 'Focused',
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/mihogar/status')) {
        return jsonResponse({ configured: false, connected: false, serverUrl: null, homeId: null, homeName: null, lastSyncAtMs: null, lastError: null });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CalendarView />);

    await screen.findByTestId('calendar-grid');
    const slots = await screen.findAllByText(/Pega Gendarmería/);
    expect(slots.length).toBeGreaterThan(0);

    // Finance & DID overlays visible initially
    expect(screen.getAllByText(/Arriendo UI/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Paid/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/NovaCal/).length).toBeGreaterThan(0);

    // Toggle Finance OFF -> Arriendo UI removed from DOM
    fireEvent.click(screen.getByTestId('calendar-overlay-toggle-finance'));
    expect(screen.queryByText(/Arriendo UI/)).not.toBeInTheDocument();

    // Toggle DID OFF -> NovaCal removed from DOM
    fireEvent.click(screen.getByTestId('calendar-overlay-toggle-did'));
    expect(screen.queryByText(/NovaCal/)).not.toBeInTheDocument();

    // Switch to Chores view, Mark Done, verify nextDueDateIso updates
    fireEvent.click(screen.getByRole('button', { name: 'chores' }));
    await screen.findByText('Regar Plantas UI');
    fireEvent.click(screen.getByRole('button', { name: 'Mark Done' }));

    await waitFor(() => {
      expect(screen.getByText(/2026-12-05/)).toBeInTheDocument();
    });
    expect(screen.getByText('History (1)')).toBeInTheDocument();
  });

  it('renders cleanly when financeDeadlines and didSwitches overlays are empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/calendar/activities')) return jsonResponse({ activities: [] });
        if (url.includes('/api/v1/calendar/days-off')) return jsonResponse({ daysOff: [] });
        if (url.includes('/api/v1/calendar/tasks')) return jsonResponse({ tasks: [] });
        if (url.includes('/api/v1/calendar/chores')) return jsonResponse({ chores: [] });
        if (url.includes('/api/v1/calendar/overlays')) {
          return jsonResponse({
            from: '2026-11-01',
            to: '2026-12-01',
            financeDeadlines: [],
            didFrontHistory: [],
            didSwitches: [],
          });
        }
        return jsonResponse({});
      }),
    );

    render(<CalendarView />);
    await screen.findByTestId('calendar-grid');
    expect(screen.getByText('No finance deadlines in range.')).toBeInTheDocument();
    expect(screen.getByText('No DID switches in range.')).toBeInTheDocument();
  });

  it('formats DID overlay timestamps using local calendar date and time getters', async () => {
    const today = todayIso();
    const [y, m, d] = today.split('-').map(Number);
    // Construct 23:30 local time (in negative UTC offsets like America/Santiago, UTC is already tomorrow)
    const lateLocal = new Date(y, m - 1, d, 23, 30, 0, 0);
    const lateMs = lateLocal.getTime();

    assert.equal(msToIsoDate(lateMs), today);
    assert.equal(msToTimeLabel(lateMs), '23:30');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/calendar/activities')) return jsonResponse({ activities: [] });
        if (url.includes('/api/v1/calendar/days-off')) return jsonResponse({ daysOff: [] });
        if (url.includes('/api/v1/calendar/tasks')) return jsonResponse({ tasks: [] });
        if (url.includes('/api/v1/calendar/chores')) return jsonResponse({ chores: [] });
        if (url.includes('/api/v1/calendar/overlays')) {
          return jsonResponse({
            from: today,
            to: today,
            financeDeadlines: [],
            didFrontHistory: [
              {
                id: 'sw-late',
                startTimeMs: lateMs,
                endTimeMs: lateMs + 15 * 60_000,
                memberIds: ['a-late'],
                memberNames: ['MidnightAlter'],
                colors: ['#8B5CF6'],
                customStatus: 'Late',
              },
            ],
            didSwitches: [
              {
                id: 'sw-late',
                startTimeMs: lateMs,
                endTimeMs: lateMs + 15 * 60_000,
                memberIds: ['a-late'],
                memberNames: ['MidnightAlter'],
                colors: ['#8B5CF6'],
                customStatus: 'Late',
              },
            ],
          });
        }
        return jsonResponse({});
      }),
    );

    render(<CalendarView />);
    await screen.findByTestId('calendar-grid');
    const items = await screen.findAllByText('MidnightAlter');
    expect(items.length).toBeGreaterThanOrEqual(2); // appears in Week grid day cell AND summary panel
    expect(screen.getAllByText(/23:30/).length).toBeGreaterThanOrEqual(2);
  });
});
