import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarOverlaysResponse,
  HouseholdChoreDto,
} from '@adstratica/shared';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  dayOffAppliesToActivity as serverDayOffAppliesToActivity,
  resolveCalendarSchedule as serverResolveCalendarSchedule,
} from '../../../apps/server/dist/modules/mihogar/scheduleEngine.js';
import {
  appendChoreCompletionHistory,
  argbToCssHex,
  computeNextChoreDueDate,
  dayOffAppliesToActivity as webDayOffAppliesToActivity,
  doesChoreOccurOnDate,
  resolveCalendarSchedule,
} from '../../../apps/web/src/modules/calendar/scheduleEngine.ts';

function makeTempConfig() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-cal-test-'));
  const webDistDir = path.join(base, 'web-dist');
  fs.mkdirSync(webDistDir, { recursive: true });
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<!doctype html><html></html>', 'utf8');
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    webDistDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

test('resolveCalendarSchedule: open-ended weekly recurrence, blocksJson, lunch breaks, cross-midnight, and owner-matched days off', () => {
  const workAct: CalendarActivityDto = {
    activityId: 1,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Pega Gendarmería',
    activityType: 'WORK',
    visibilityScope: 'EVERYONE',
    colorHex: 0xff38bdf8,
    location: 'HQ',
    notes: '',
    isRecurringWeekly: true,
    startDateIso: '2026-11-01',
    endDateIso: '', // open-ended across year boundary
    isAllDay: false,
    startTimeText: '09:00',
    endTimeText: '18:00',
    blocksJson: JSON.stringify([
      { dayOfWeek: 1, blockLabel: 'Turno Lun', startTime: '09:00', endTime: '18:00', location: 'HQ' },
      { dayOfWeek: 3, blockLabel: 'Turno Mie', startTime: '09:00', endTime: '18:00', location: 'HQ' },
    ]),
    lunchBreaksJson: JSON.stringify([
      { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' },
      { dayOfWeek: 3, startTime: '13:00', endTime: '14:00' },
    ]),
    googleCalendarId: null,
    googleEventId: null,
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const crossMidnight: CalendarActivityDto = {
    activityId: 2,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Folding Month IX',
    activityType: 'EVENT',
    visibilityScope: 'EVERYONE',
    colorHex: 0xff8b5cf6,
    location: '',
    notes: '',
    isRecurringWeekly: false,
    startDateIso: '2026-10-31',
    endDateIso: '2026-12-06',
    isAllDay: false,
    startTimeText: '21:00',
    endTimeText: '20:59',
    blocksJson: '[]',
    lunchBreaksJson: '[]',
    googleCalendarId: null,
    googleEventId: null,
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const otherUserDayOff: CalendarDayOffDto = {
    dayOffId: 10,
    homeId: 'depto_principal',
    ownerUserId: 'user_other',
    ownerName: 'Other',
    title: 'Other User Off',
    startDateIso: '2026-11-23',
    endDateIso: '2026-11-23',
    isFullDay: true,
    startTimeText: '',
    endTimeText: '',
    targetActivityType: 'ALL',
    targetActivityId: null,
    colorHex: 0xfff59e0b,
    visibilityScope: 'EVERYONE',
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const partialDayOffWed: CalendarDayOffDto = {
    dayOffId: 11,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Trámite Mediodía',
    startDateIso: '2026-11-25', // Wednesday
    endDateIso: '2026-11-25',
    isFullDay: false,
    startTimeText: '13:30',
    endTimeText: '16:00',
    targetActivityType: 'WORK',
    targetActivityId: null,
    colorHex: 0xfff59e0b,
    visibilityScope: 'EVERYONE',
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  // Monday 2026-11-23 -> Other user's day off must NOT suspend user_admin's WORK!
  const novSched = resolveCalendarSchedule(
    [workAct, crossMidnight],
    [otherUserDayOff, partialDayOffWed],
    '2026-11-23',
    '2026-11-25',
    'user_admin',
  );
  const monSlots = novSched.days['2026-11-23'];
  assert.ok(monSlots.some((s) => s.title === 'Pega Gendarmería' && s.startTime === '09:00' && s.endTime === '13:00'));
  assert.ok(monSlots.some((s) => s.isLunchCut && s.startTime === '13:00' && s.endTime === '14:00'));
  assert.ok(monSlots.some((s) => s.title === 'Pega Gendarmería' && s.startTime === '14:00' && s.endTime === '18:00'));
  // Cross-midnight event present without negative span
  const folding = monSlots.find((s) => s.title === 'Folding Month IX');
  assert.ok(folding && folding.endTime > folding.startTime);

  // Wednesday 2026-11-25 -> Partial day off 13:30-16:00 truncates afternoon work & lunch (lunch 13:00-13:30, work 09:00-13:00 and 16:00-18:00)
  const wedSlots = novSched.days['2026-11-25'];
  const wedWork = wedSlots.filter((s) => s.activityId === 1 && !s.isLunchCut);
  assert.deepEqual(
    wedWork.map((s) => [s.startTime, s.endTime]),
    [
      ['09:00', '13:00'],
      ['16:00', '18:00'],
    ],
  );
  const wedLunch = wedSlots.filter((s) => s.isLunchCut);
  assert.deepEqual(
    wedLunch.map((s) => [s.startTime, s.endTime]),
    [['13:00', '13:30']],
  );

  // Open-ended weekly recurrence works across year boundary in Jan 2027 (2027-01-04 is Monday)
  const janSched = resolveCalendarSchedule([workAct], [], '2027-01-04', '2027-01-04');
  assert.ok(janSched.days['2027-01-04'].some((s) => s.title === 'Pega Gendarmería'));
});

test('chore nextDueDateIso recalculation (EVERY_N_DAYS, WEEKLY_DAYS, ONCE) and 20-entry history cap', () => {
  const everyN: HouseholdChoreDto = {
    choreId: 1,
    homeId: 'depto_principal',
    title: 'Regar Plantas',
    notes: '',
    scheduleMode: 'EVERY_N_DAYS',
    repeatEveryDays: 3,
    daysOfWeekCsv: '',
    scheduledTimeText: '',
    nextDueDateIso: '2026-11-29',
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
  };
  assert.equal(computeNextChoreDueDate(everyN, '2026-11-29'), '2026-12-02');
  assert.equal(doesChoreOccurOnDate(everyN, '2026-12-02'), true);

  const weekly: HouseholdChoreDto = {
    ...everyN,
    scheduleMode: 'WEEKLY_DAYS',
    daysOfWeekCsv: '1,4', // Mon, Thu
    nextDueDateIso: '2026-11-30', // Monday
  };
  assert.equal(computeNextChoreDueDate(weekly, '2026-11-30'), '2026-12-03'); // Thursday

  const once: HouseholdChoreDto = { ...everyN, scheduleMode: 'ONCE' };
  assert.equal(computeNextChoreDueDate(once, '2026-11-29'), '2026-11-29');

  let hist = '[]';
  for (let i = 1; i <= 25; i++) {
    hist = appendChoreCompletionHistory(hist, {
      doneByUserId: 'u1',
      doneByName: `Entry ${i}`,
      doneAtMillis: i * 1000,
      doneDateText: '2026-11-29',
    });
  }
  const parsed = JSON.parse(hist) as Array<{ doneByName: string }>;
  assert.equal(parsed.length, 20);
  assert.equal(parsed[0].doneByName, 'Entry 25');
});

test('Calendar HTTP routes: defensive overlays (didFrontHistory + didSwitches) and validation errors', async () => {
  const dirs = makeTempConfig();
  const { app, db } = await buildServer({
    dbPath: ':memory:',
    vaultDir: dirs.vaultDir,
    ttrpgDir: dirs.ttrpgDir,
    webDistDir: dirs.webDistDir,
    host: '127.0.0.1',
    port: 0,
  });

  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'prime', displayName: 'Prime', password: 'Password123!' },
    });
    assert.equal(setup.statusCode, 201);
    const { token } = setup.json() as { token: string };
    const auth = { authorization: `Bearer ${token}` };

    // 1. Overlays with empty finance_deadlines & did_switches (tables not even created yet) -> 200 empty arrays
    const emptyOv = await app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-11-01&to=2026-12-05',
      headers: auth,
    });
    assert.equal(emptyOv.statusCode, 200);
    const emptyBody = emptyOv.json() as CalendarOverlaysResponse;
    assert.deepEqual(emptyBody.financeDeadlines, []);
    assert.deepEqual(emptyBody.didFrontHistory, []);
    assert.deepEqual(emptyBody.didSwitches, []);

    // 2. Reversed range -> 400
    const badRange = await app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-12-10&to=2026-12-01',
      headers: auth,
    });
    assert.equal(badRange.statusCode, 400);

    // 3. Malformed blocksJson / invalid time -> 400
    const badBlocks = await app.inject({
      method: 'POST',
      url: '/api/v1/calendar/activities',
      headers: auth,
      payload: { title: 'Bad', startDateIso: '2026-12-01', blocksJson: '{not-json' },
    });
    assert.equal(badBlocks.statusCode, 400);

    const badTime = await app.inject({
      method: 'POST',
      url: '/api/v1/calendar/activities',
      headers: auth,
      payload: { title: 'BadTime', startDateIso: '2026-12-01', startTimeText: '25:99' },
    });
    assert.equal(badTime.statusCode, 400);

    // 4. Populate M3/M4 tables directly to verify defensive overlay query returns both didFrontHistory & didSwitches
    const nowMs = Date.now();
    db.prepare(
      `INSERT INTO finance_deadlines (id, title, amount, currency, amount_clp, due_date_iso, is_paid, account_id, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('dl1', 'Rent', 450000, 'CLP', 450000, '2026-11-30', 0, 'acc1', nowMs);
    db.prepare(
      `INSERT INTO did_alters (id, name, color, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?)`,
    ).run('a1', 'NovaCal', '#8B5CF6', nowMs, nowMs);
    const swStart = Date.parse('2026-11-28T10:00:00.000Z');
    db.prepare(
      `INSERT INTO did_switches (id, start_time_ms, end_time_ms, member_ids_json, custom_status, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('sw1', swStart, swStart + 3600_000, JSON.stringify(['a1']), 'Focused', nowMs, nowMs);

    const popOv = await app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-11-01&to=2026-12-05',
      headers: auth,
    });
    assert.equal(popOv.statusCode, 200);
    const popBody = popOv.json() as CalendarOverlaysResponse;
    assert.equal(popBody.financeDeadlines.length, 1);
    assert.equal(popBody.financeDeadlines[0].title, 'Rent');
    assert.equal(popBody.didFrontHistory.length, 1);
    assert.equal(popBody.didSwitches?.length, 1);
    assert.deepEqual(popBody.didSwitches?.[0].memberNames, ['NovaCal']);
    assert.deepEqual(popBody.didSwitches?.[0].colors, ['#8B5CF6']);

    // 5. Open-ended active DID switch (end_time_ms = NULL) clamps to current time: visible today, absent in 2098
    db.prepare(
      `INSERT INTO did_switches (id, start_time_ms, end_time_ms, member_ids_json, custom_status, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('sw-open', nowMs - 60_000, null, JSON.stringify(['a1']), 'ActiveNow', nowMs, nowMs);

    const todayIso = new Date(nowMs).toISOString().slice(0, 10);
    const todayOv = await app.inject({
      method: 'GET',
      url: `/api/v1/calendar/overlays?from=${todayIso}&to=${todayIso}`,
      headers: auth,
    });
    assert.equal(todayOv.statusCode, 200);
    const todayBody = todayOv.json() as CalendarOverlaysResponse;
    assert.ok(todayBody.didFrontHistory.some((d) => d.id === 'sw-open'));

    const futureOv = await app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2098-01-01&to=2098-01-31',
      headers: auth,
    });
    assert.equal(futureOv.statusCode, 200);
    const futureBody = futureOv.json() as CalendarOverlaysResponse;
    assert.equal(futureBody.didFrontHistory.length, 0);
  } finally {
    await app.close();
    dirs.cleanup();
  }
});

test('server & web scheduleEngine parity: no orphan lunch breaks on cancelled blocks, blank ownerUserId parity, and argbToCssHex(null)', () => {
  assert.equal(argbToCssHex(null), '#38bdf8');
  assert.equal(argbToCssHex(undefined), '#38bdf8');
  assert.equal(argbToCssHex(0), '#000000');

  const workAct: CalendarActivityDto = {
    activityId: 10,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Work',
    activityType: 'WORK',
    visibilityScope: 'EVERYONE',
    colorHex: 0xff38bdf8,
    location: 'Office',
    notes: '',
    isRecurringWeekly: true,
    startDateIso: '2026-11-01',
    endDateIso: '',
    isAllDay: false,
    startTimeText: '09:00',
    endTimeText: '12:00',
    blocksJson: JSON.stringify([
      { dayOfWeek: 1, blockLabel: 'Morning', startTime: '09:00', endTime: '12:00', location: 'Office' },
    ]),
    lunchBreaksJson: JSON.stringify([{ dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }]),
    googleCalendarId: null,
    googleEventId: null,
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const fullMorningOff: CalendarDayOffDto = {
    dayOffId: 20,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Morning Off',
    startDateIso: '2026-11-23', // Monday
    endDateIso: '2026-11-23',
    isFullDay: false,
    startTimeText: '09:00',
    endTimeText: '12:00',
    targetActivityType: 'WORK',
    targetActivityId: null,
    colorHex: 0xfff59e0b,
    visibilityScope: 'EVERYONE',
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const webRes = resolveCalendarSchedule([workAct], [fullMorningOff], '2026-11-23', '2026-11-23', 'user_admin');
  const srvRes = serverResolveCalendarSchedule([workAct], [fullMorningOff], '2026-11-23', '2026-11-23', 'user_admin');
  assert.deepEqual(webRes.days['2026-11-23'], []);
  assert.deepEqual(srvRes.days['2026-11-23'], []);
  assert.deepEqual(webRes.suspendedByDay?.['2026-11-23'], ['Work']);
  assert.deepEqual(srvRes.suspendedByDay?.['2026-11-23'], ['Work']);

  // Blank ownerUserId day-off parity between server and web
  const blankOwnerOff: CalendarDayOffDto = {
    ...fullMorningOff,
    dayOffId: 21,
    ownerUserId: '',
  };
  const otherOwnerOff: CalendarDayOffDto = {
    ...fullMorningOff,
    dayOffId: 22,
    ownerUserId: 'user_other',
  };
  assert.equal(webDayOffAppliesToActivity(blankOwnerOff, workAct), true);
  assert.equal(serverDayOffAppliesToActivity(blankOwnerOff, workAct), true);
  assert.equal(webDayOffAppliesToActivity(otherOwnerOff, workAct), false);
  assert.equal(serverDayOffAppliesToActivity(otherOwnerOff, workAct), false);

  const webBlank = resolveCalendarSchedule([workAct], [blankOwnerOff], '2026-11-23', '2026-11-23', 'user_admin');
  const srvBlank = serverResolveCalendarSchedule([workAct], [blankOwnerOff], '2026-11-23', '2026-11-23', 'user_admin');
  assert.deepEqual(webBlank.days['2026-11-23'], srvBlank.days['2026-11-23']);
  assert.deepEqual(webBlank.days['2026-11-23'], []);

  // Partial day-off covering afternoon + lunch (12:00-18:00) on 09:00-18:00 CLASS with 13:00-14:00 lunch
  // keeps 09:00-12:00 CLASS and suppresses the uncovered 13:00-14:00 lunch break
  const classAct: CalendarActivityDto = {
    ...workAct,
    activityId: 11,
    title: 'Class',
    activityType: 'CLASS',
    startTimeText: '09:00',
    endTimeText: '18:00',
    blocksJson: JSON.stringify([
      { dayOfWeek: 1, blockLabel: 'Full', startTime: '09:00', endTime: '18:00', location: 'Room' },
    ]),
  };
  const afternoonOff: CalendarDayOffDto = {
    ...fullMorningOff,
    dayOffId: 23,
    startTimeText: '12:00',
    endTimeText: '18:00',
    targetActivityType: 'CLASS',
  };
  const webClass = resolveCalendarSchedule([classAct], [afternoonOff], '2026-11-23', '2026-11-23', 'user_admin');
  const srvClass = serverResolveCalendarSchedule([classAct], [afternoonOff], '2026-11-23', '2026-11-23', 'user_admin');
  assert.deepEqual(webClass.days['2026-11-23'], srvClass.days['2026-11-23']);
  assert.equal(webClass.days['2026-11-23'].length, 1);
  assert.equal(webClass.days['2026-11-23'][0].startTime, '09:00');
  assert.equal(webClass.days['2026-11-23'][0].endTime, '12:00');
  assert.equal(Boolean(webClass.days['2026-11-23'][0].isLunchCut), false);
});

test('POST /calendar/chores/:id/complete and /tasks/:id/complete reject invalid payload types with 400 VALIDATION_ERROR (ADV-07)', async () => {
  const dirs = makeTempConfig();
  const { app } = await buildServer({
    dbPath: ':memory:',
    vaultDir: dirs.vaultDir,
    ttrpgDir: dirs.ttrpgDir,
    webDistDir: dirs.webDistDir,
    enableWatcher: false,
  });

  try {
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'owner',
        displayName: 'Owner',
        password: 'StrongPassword!2026',
      },
    });
    assert.equal(setupRes.statusCode, 201);
    const auth = { authorization: `Bearer ${setupRes.json().token as string}` };

    const choreRes = await app.inject({
      method: 'POST',
      url: '/api/v1/calendar/chores',
      headers: auth,
      payload: {
        title: 'Sweep Hall',
        scheduleMode: 'EVERY_N_DAYS',
        repeatEveryDays: 3,
        nextDueDateIso: '2026-12-07',
      },
    });
    assert.equal(choreRes.statusCode, 201);
    const choreId = choreRes.json().choreId as number;

    const badChore = await app.inject({
      method: 'POST',
      url: `/api/v1/calendar/chores/${choreId}/complete`,
      headers: auth,
      payload: { completedDateIso: 123 },
    });
    assert.equal(badChore.statusCode, 400);
    assert.equal(badChore.json().code, 'VALIDATION_ERROR');

    const taskRes = await app.inject({
      method: 'POST',
      url: '/api/v1/calendar/tasks',
      headers: auth,
      payload: {
        title: 'Pay Water',
        dueDateIso: '2026-12-08',
      },
    });
    assert.equal(taskRes.statusCode, 201);
    const taskId = taskRes.json().taskId as number;

    const badTask = await app.inject({
      method: 'POST',
      url: `/api/v1/calendar/tasks/${taskId}/complete`,
      headers: auth,
      payload: { isCompleted: 'yes' },
    });
    assert.equal(badTask.statusCode, 400);
    assert.equal(badTask.json().code, 'VALIDATION_ERROR');
  } finally {
    await app.close();
    dirs.cleanup();
  }
});
