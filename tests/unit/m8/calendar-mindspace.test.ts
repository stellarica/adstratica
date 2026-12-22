import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { HomeSyncRequest, HomeSyncResponse } from '@adstratica/shared';
import { buildServer } from '../../../apps/server/dist/index.js';
import { buildMindspaceExportHtml } from '../../../apps/server/dist/modules/mindspace/pdfExport.js';
import { MindspaceService } from '../../../apps/server/dist/modules/mindspace/service.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m8-cal-ms-'));
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function setupAuthedServer() {
  const tmp = makeTempEnv();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });
  const setupRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      username: 'owner',
      displayName: 'Owner',
      password: 'CalendarMindspace!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };
  return { tmp, ctx, token, authHeaders };
}

test('Phase 3 (M8): 401 auth guard on calendar <-> mindspace endpoints', async () => {
  const { tmp, ctx } = await setupAuthedServer();
  try {
    const protectedEndpoints: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; url: string }> = [
      { method: 'POST', url: '/api/v1/mindspace/layers/fake/calendar-nodes' },
      { method: 'PATCH', url: '/api/v1/mindspace/calendar-nodes/fake' },
      { method: 'GET', url: '/api/v1/mindspace/calendar-links' },
      { method: 'POST', url: '/api/v1/mindspace/calendar-links' },
      { method: 'DELETE', url: '/api/v1/mindspace/calendar-links/fake' },
      { method: 'GET', url: '/api/v1/calendar/events' },
    ];
    for (const ep of protectedEndpoints) {
      const res = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(res.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 3 (M8): existing & inline calendar event placement, JSON Canvas 1.0 compliance, and linkedMindspaceRefs hydration', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // 1. Create root & child Mind Space layers + an existing study object node
    const rootLayerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Semester Study Map', folder: 'Studies' },
    });
    assert.equal(rootLayerRes.statusCode, 201);
    const rootLayer = rootLayerRes.json().layer as { id: string; canvasRelPath: string };

    const studyNodeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeaders,
      payload: {
        layerId: rootLayer.id,
        text: '# Linear Algebra Notes\n\nEigenvalues & diagonalization review.',
        x: 100,
        y: 120,
        displayMode: 'inline',
      },
    });
    assert.equal(studyNodeRes.statusCode, 201);
    const studyNode = studyNodeRes.json().node as { id: string };

    // 2. Create an existing MiHogar task
    const taskRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/calendar/tasks',
      headers: authHeaders,
      payload: {
        title: 'Submit Problem Set 4',
        dueDateIso: '2026-12-18',
        dueTimeText: '23:59',
        priority: 'HIGH',
        notes: 'Upload PDF to portal',
      },
    });
    assert.equal(taskRes.statusCode, 201);
    const createdTask = taskRes.json() as { taskId: number; homeId: string };

    // 3. Place existing task onto Mind Space layer and auto-connect edge to studyNode
    const placeTaskRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${rootLayer.id}/calendar-nodes`,
      headers: authHeaders,
      payload: {
        sourceKind: 'mihogar_task',
        sourceId: String(createdTask.taskId),
        homeId: createdTask.homeId,
        x: 480,
        y: 120,
        linkedNodeIds: [studyNode.id],
      },
    });
    assert.equal(placeTaskRes.statusCode, 201);
    const placedTaskBody = placeTaskRes.json();
    assert.equal(placedTaskBody.node.type, 'text');
    assert.equal(placedTaskBody.node.extra.adstraticaKind, 'calendar-event');
    assert.equal(placedTaskBody.node.extra.calendarRef.sourceKind, 'mihogar_task');
    assert.equal(placedTaskBody.node.extra.calendarRef.sourceId, String(createdTask.taskId));
    assert.equal(placedTaskBody.calendarEvent.title, 'Submit Problem Set 4');
    assert.equal(placedTaskBody.calendarEvent.completed, false);
    assert.equal(placedTaskBody.edges.length, 1);

    // 4. Verify JSON Canvas 1.0 disk compliance (type: 'text', extra preserved, transient fields omitted)
    const canvasFilePath = path.join(tmp.vaultDir, rootLayer.canvasRelPath);
    assert.equal(fs.existsSync(canvasFilePath), true);
    const rawCanvas = JSON.parse(fs.readFileSync(canvasFilePath, 'utf8')) as {
      nodes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    };
    const diskCalNode = rawCanvas.nodes.find((n) => n.id === placedTaskBody.node.id);
    assert.ok(diskCalNode, 'Expected calendar card node in .canvas file');
    assert.equal(diskCalNode.type, 'text');
    assert.equal(diskCalNode.adstraticaKind, 'calendar-event');
    assert.deepEqual(diskCalNode.calendarRef, {
      sourceKind: 'mihogar_task',
      sourceId: String(createdTask.taskId),
      homeId: createdTask.homeId,
    });
    assert.equal('calendarEvent' in diskCalNode, false);
    assert.equal('linkedCalendarEvents' in diskCalNode, false);
    assert.equal(rawCanvas.edges.length, 1);

    // 5. Create + place a brand-new MiHogar Activity in a single call
    const inlineActRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${rootLayer.id}/calendar-nodes`,
      headers: authHeaders,
      payload: {
        createEvent: {
          sourceKind: 'mihogar_activity',
          title: 'Linear Algebra Final Exam',
          activityType: 'CLASS',
          startDateIso: '2026-12-22',
          startTimeText: '09:00',
          endTimeText: '11:30',
          location: 'Aula Magna',
        },
        x: 480,
        y: 360,
      },
    });
    assert.equal(inlineActRes.statusCode, 201);
    const inlineActBody = inlineActRes.json();
    assert.equal(inlineActBody.calendarEvent.sourceKind, 'mihogar_activity');
    assert.equal(inlineActBody.calendarEvent.title, 'Linear Algebra Final Exam');
    assert.equal(inlineActBody.calendarEvent.syncState, 'PENDING_UPLOAD');

    // 6. Verify Calendar list, detail, and unified /events endpoints expose linkedMindspaceRefs
    const listTasksRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/tasks',
      headers: authHeaders,
    });
    assert.equal(listTasksRes.statusCode, 200);
    const hydratedTask = (listTasksRes.json().tasks as Array<Record<string, unknown>>).find(
      (t) => t.taskId === createdTask.taskId,
    );
    assert.ok(hydratedTask);
    const taskRefs = hydratedTask.linkedMindspaceRefs as Array<Record<string, unknown>>;
    assert.equal(taskRefs.length, 2);
    const cardRef = taskRefs.find((r) => r.linkRole === 'card');
    const objRef = taskRefs.find((r) => r.linkRole === 'reference');
    assert.ok(cardRef);
    assert.equal(cardRef.layerId, rootLayer.id);
    assert.equal(cardRef.layerName, 'Semester Study Map');
    assert.equal(cardRef.nodeId, placedTaskBody.node.id);
    assert.ok(objRef);
    assert.equal(objRef.nodeId, studyNode.id);

    const singleActRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/calendar/activities/${inlineActBody.calendarEvent.sourceId}`,
      headers: authHeaders,
    });
    assert.equal(singleActRes.statusCode, 200);
    assert.equal(singleActRes.json().linkedMindspaceRefs.length, 1);

    const unifiedRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/events?q=Linear%20Algebra',
      headers: authHeaders,
    });
    assert.equal(unifiedRes.statusCode, 200);
    const unifiedEvents = unifiedRes.json().events as Array<Record<string, unknown>>;
    assert.equal(unifiedEvents.length, 1);
    assert.equal((unifiedEvents[0]!.linkedMindspaceRefs as unknown[]).length, 1);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 3 (M8): bidirectional edits & completion from Mind Space propagate to MiHogar sync queue and Finance deadlines', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Execution Board' },
    });
    const layerId = layerRes.json().id as string;

    // Seed Task, Chore, Day Off, Activity, and Finance Account + Deadline
    const task = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/calendar/tasks',
        headers: authHeaders,
        payload: { title: 'Pay Condo Fee Docs', dueDateIso: '2026-12-15', priority: 'NORMAL' },
      })
    ).json() as { taskId: number; homeId: string };

    const chore = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/calendar/chores',
        headers: authHeaders,
        payload: {
          title: 'Clean Espresso Machine',
          scheduleMode: 'EVERY_N_DAYS',
          repeatEveryDays: 5,
          nextDueDateIso: '2026-12-15',
        },
      })
    ).json() as { choreId: number; homeId: string };

    const dayOff = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/calendar/days-off',
        headers: authHeaders,
        payload: {
          title: 'Study Retreat Day',
          startDateIso: '2026-12-24',
          endDateIso: '2026-12-24',
          isFullDay: true,
        },
      })
    ).json() as { dayOffId: number; homeId: string };

    const account = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/finance/accounts',
        headers: authHeaders,
        payload: { name: 'Checking CLP', balanceClp: 300000 },
      })
    ).json().account as { id: string };

    const deadline = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/finance/deadlines',
        headers: authHeaders,
        payload: {
          title: 'Internet Fiber Bill',
          amountClp: 32990,
          dueDateIso: '2026-12-16',
          accountId: account.id,
        },
      })
    ).json().deadline as { id: string };

    // Mark MiHogar tables as SYNCED first to prove Mind Space edits dirty them back to PENDING_UPLOAD
    ctx.db.exec(`
      UPDATE mihogar_calendar_tasks SET sync_state = 'SYNCED';
      UPDATE mihogar_household_chores SET sync_state = 'SYNCED';
      UPDATE mihogar_calendar_days_off SET sync_state = 'SYNCED';
    `);

    // Place cards on layer
    const taskNodeId = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
        headers: authHeaders,
        payload: { sourceKind: 'mihogar_task', sourceId: task.taskId, homeId: task.homeId },
      })
    ).json().node.id as string;

    const choreNodeId = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
        headers: authHeaders,
        payload: { sourceKind: 'mihogar_chore', sourceId: chore.choreId, homeId: chore.homeId },
      })
    ).json().node.id as string;

    const dayOffNodeId = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
        headers: authHeaders,
        payload: { sourceKind: 'mihogar_day_off', sourceId: dayOff.dayOffId, homeId: dayOff.homeId },
      })
    ).json().node.id as string;

    const deadlineNodeId = (
      await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
        headers: authHeaders,
        payload: { sourceKind: 'finance_deadline', sourceId: deadline.id },
      })
    ).json().node.id as string;

    // Verify Calendar overlays expose linkedMindspaceRefs on financeDeadlines
    const overlaysRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-12-01&to=2026-12-31',
      headers: authHeaders,
    });
    assert.equal(overlaysRes.statusCode, 200);
    const finOverlay = overlaysRes.json().financeDeadlines.find(
      (d: { id: string }) => d.id === deadline.id,
    );
    assert.ok(finOverlay);
    assert.equal(finOverlay.linkedMindspaceRefs.length, 1);

    // 1) Update Task title, date & completion from Mind Space card
    const patchTaskRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${taskNodeId}`,
      headers: authHeaders,
      payload: {
        title: 'Pay Condo Fee Docs (Verified)',
        startDateIso: '2026-12-17',
        completed: true,
      },
    });
    assert.equal(patchTaskRes.statusCode, 200);
    assert.equal(patchTaskRes.json().calendarEvent.completed, true);
    assert.equal(patchTaskRes.json().calendarEvent.syncState, 'PENDING_UPLOAD');

    const dbTask = ctx.db
      .prepare('SELECT title, due_date_iso, is_completed, sync_state FROM mihogar_calendar_tasks WHERE task_id = ?')
      .get(task.taskId) as { title: string; due_date_iso: string; is_completed: number; sync_state: string };
    assert.equal(dbTask.title, 'Pay Condo Fee Docs (Verified)');
    assert.equal(dbTask.due_date_iso, '2026-12-17');
    assert.equal(dbTask.is_completed, 1);
    assert.equal(dbTask.sync_state, 'PENDING_UPLOAD');

    // 2) Complete Chore from Mind Space card -> advances next_due_date_iso & marks PENDING_UPLOAD
    const patchChoreRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${choreNodeId}`,
      headers: authHeaders,
      payload: { completed: true },
    });
    assert.equal(patchChoreRes.statusCode, 200);
    const dbChore = ctx.db
      .prepare('SELECT next_due_date_iso, completion_history_json, sync_state FROM mihogar_household_chores WHERE chore_id = ?')
      .get(chore.choreId) as { next_due_date_iso: string; completion_history_json: string; sync_state: string };
    assert.notEqual(dbChore.next_due_date_iso, '2026-12-15');
    assert.ok(JSON.parse(dbChore.completion_history_json).length >= 1);
    assert.equal(dbChore.sync_state, 'PENDING_UPLOAD');

    // 3) Edit Day Off from Mind Space card -> updates row & marks PENDING_UPLOAD
    const patchDayOffRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${dayOffNodeId}`,
      headers: authHeaders,
      payload: { title: 'Winter Break Eve', startDateIso: '2026-12-23', endDateIso: '2026-12-24' },
    });
    assert.equal(patchDayOffRes.statusCode, 200);
    const dbDayOff = ctx.db
      .prepare('SELECT title, start_date_iso, end_date_iso, sync_state FROM mihogar_calendar_days_off WHERE day_off_id = ?')
      .get(dayOff.dayOffId) as { title: string; start_date_iso: string; end_date_iso: string; sync_state: string };
    assert.equal(dbDayOff.title, 'Winter Break Eve');
    assert.equal(dbDayOff.start_date_iso, '2026-12-23');
    assert.equal(dbDayOff.sync_state, 'PENDING_UPLOAD');

    // 4) Complete Finance Deadline from Mind Space card -> marks paid & deducts account balance atomically
    const patchDeadlineRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${deadlineNodeId}`,
      headers: authHeaders,
      payload: { completed: true },
    });
    assert.equal(patchDeadlineRes.statusCode, 200);
    assert.equal(patchDeadlineRes.json().calendarEvent.completed, true);

    const accAfterRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    const updatedAcc = accAfterRes.json().accounts.find((a: { id: string }) => a.id === account.id);
    assert.equal(updatedAcc.balanceClp, 300000 - 32990);

    // 5) Optional live loopback MiHogar CoreServer upload verification if loopback bind is permitted
    let receivedUpload: HomeSyncRequest | null = null;
    const mockMihogar = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url?.includes('/sync') && req.method === 'POST') {
          receivedUpload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as HomeSyncRequest;
          const reply: HomeSyncResponse = {
            homeId: 'depto_principal',
            homeName: 'Depto Principal',
            serverTimeMillis: Date.now(),
            sectors3D: [],
            locations3D: [],
            inventoryObjects: [],
            priceRecords: [],
            pastReceipts: [],
            purchaseRequests: [],
            calendarActivities: [],
            calendarDaysOff: receivedUpload.calendarDaysOff,
            calendarTasks: receivedUpload.calendarTasks,
            householdChores: receivedUpload.householdChores,
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    const boundPort = await new Promise<number | null>((resolve) => {
      mockMihogar.once('error', () => resolve(null));
      mockMihogar.listen(0, '127.0.0.1', () => {
        const addr = mockMihogar.address();
        resolve(typeof addr === 'object' && addr ? addr.port : null);
      });
    });

    if (boundPort !== null) {
      try {
        ctx.db
          .prepare(
            `INSERT OR REPLACE INTO mihogar_connections (
               id, server_url, username, user_id, display_name, api_token, active_home_id, is_admin, updated_at_ms
             ) VALUES ('default', ?, 'owner', 'u1', 'Owner', 'tok_mock', ?, 1, ?)`,
          )
          .run(`http://127.0.0.1:${boundPort}`, task.homeId, Date.now());

        const syncRes = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/mihogar/sync',
          headers: authHeaders,
          payload: {},
        });
        assert.equal(syncRes.statusCode, 200);
        assert.ok(receivedUpload, 'Expected MiHogar /sync upload request');
        const uploaded = receivedUpload as HomeSyncRequest;
        assert.ok(
          uploaded.calendarTasks.some(
            (t) => t.taskId === task.taskId && t.title === 'Pay Condo Fee Docs (Verified)' && t.isCompleted,
          ),
        );
        assert.ok(uploaded.householdChores.some((c) => c.choreId === chore.choreId));
        assert.ok(
          uploaded.calendarDaysOff.some(
            (d) => d.dayOffId === dayOff.dayOffId && d.title === 'Winter Break Eve',
          ),
        );
      } finally {
        await new Promise<void>((resolve) => mockMihogar.close(() => resolve()));
      }
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 3 (M8): tombstoned/deleted calendar fallback, reference links, cross-layer ghosts, and PDF export HTML', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    const rootRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Top Layer' },
    });
    const rootLayerId = rootRes.json().id as string;

    const subRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Deep Schedule Layer', parentLayerId: rootLayerId },
    });
    const subLayerId = subRes.json().id as string;

    // Create a root portal node pointing to subLayerId with ghostPreview enabled
    const portalRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeaders,
      payload: {
        layerId: rootLayerId,
        text: '# Exam Week Portal\n\nTracks all exam dates.',
        childLayerId: subLayerId,
        showGhostPreview: true,
      },
    });
    const portalNodeId = portalRes.json().id as string;

    // Create an activity & place it inside subLayerId (feeds ghost preview on rootLayerId!)
    const deepPlaceRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${subLayerId}/calendar-nodes`,
      headers: authHeaders,
      payload: {
        createEvent: {
          sourceKind: 'mihogar_activity',
          title: 'Physics Lab Oral Defense',
          activityType: 'CLASS',
          startDateIso: '2026-12-21',
          startTimeText: '15:00',
          endTimeText: '16:00',
        },
      },
    });
    assert.equal(deepPlaceRes.statusCode, 201);
    const deepCalNodeId = deepPlaceRes.json().node.id as string;
    const deepActId = deepPlaceRes.json().calendarEvent.sourceId as string;

    // Also create a cross-layer link between portalNodeId and deepCalNodeId
    const crossLinkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/links',
      headers: authHeaders,
      payload: {
        fromLayerId: rootLayerId,
        fromNodeId: portalNodeId,
        toLayerId: subLayerId,
        toNodeId: deepCalNodeId,
        visibility: 'invisible',
        isShared: true,
        sharedEntity: 'physics-defense',
      },
    });
    assert.equal(crossLinkRes.statusCode, 201);

    // Link the activity directly to portalNodeId via POST /api/v1/mindspace/calendar-links
    const refLinkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/calendar-links',
      headers: authHeaders,
      payload: {
        sourceKind: 'mihogar_activity',
        sourceId: deepActId,
        layerId: rootLayerId,
        nodeId: portalNodeId,
        linkRole: 'reference',
        label: 'Oral Defense Reference',
      },
    });
    assert.equal(refLinkRes.statusCode, 201);
    const refLinkId = refLinkRes.json().id as string;

    // Create a task, place it on rootLayerId, then delete/tombstone the task in Calendar
    const doomedTask = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/calendar/tasks',
        headers: authHeaders,
        payload: { title: 'Cancelled Seminar', dueDateIso: '2026-12-19' },
      })
    ).json() as { taskId: number; homeId: string };

    const doomedCardRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${rootLayerId}/calendar-nodes`,
      headers: authHeaders,
      payload: {
        sourceKind: 'mihogar_task',
        sourceId: doomedTask.taskId,
        homeId: doomedTask.homeId,
      },
    });
    assert.equal(doomedCardRes.statusCode, 201);
    const doomedNodeId = doomedCardRes.json().node.id as string;

    // Delete the task (sets is_deleted = 1 tombstone)
    const delTaskRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/calendar/tasks/${doomedTask.taskId}`,
      headers: authHeaders,
    });
    assert.equal(delTaskRes.statusCode, 200);

    // Hydrate rootLayerId bundle: verify tombstoned card degrades gracefully + ghost previews + linkedCalendarEvents
    const bundleRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${rootLayerId}`,
      headers: authHeaders,
    });
    assert.equal(bundleRes.statusCode, 200);
    const bundle = bundleRes.json();

    const doomedHydrated = bundle.nodes.find((n: { id: string }) => n.id === doomedNodeId);
    assert.ok(doomedHydrated);
    assert.equal(doomedHydrated.calendarEvent.isArchived, true);
    assert.equal(doomedHydrated.calendarEvent.status, 'archived');
    assert.equal(doomedHydrated.calendarEvent.badgeLabel, 'Archived/Deleted Event');
    assert.equal(doomedHydrated.calendarEvent.title, 'Cancelled Seminar');

    // Mutating an archived calendar card returns 409 ARCHIVED_CALENDAR_EVENT
    const patchArchivedRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${doomedNodeId}`,
      headers: authHeaders,
      payload: { completed: true },
    });
    assert.equal(patchArchivedRes.statusCode, 409);
    assert.equal(patchArchivedRes.json().code, 'ARCHIVED_CALENDAR_EVENT');

    // Verify portalNode hydrated linkedCalendarEvents and ghostPreviews from deep calendar card
    const portalHydrated = bundle.nodes.find((n: { id: string }) => n.id === portalNodeId);
    assert.ok(portalHydrated);
    assert.equal(portalHydrated.linkedCalendarEvents.length, 1);
    assert.equal(portalHydrated.linkedCalendarEvents[0].title, 'Physics Lab Oral Defense');

    const ghostTexts = (
      bundle.ghostPreviews as Array<{ title: string; previewText: string }>
    )
      .map((g) => `${g.title} ${g.previewText}`)
      .join('\n');
    assert.ok(
      ghostTexts.includes('Physics Lab Oral Defense'),
      `Expected ghost preview to include deep calendar event title, got: ${ghostTexts}`,
    );

    // Verify PDF export HTML renders both dedicated Calendar Event Cards (including Archived badge) and Linked Calendar Events chips
    const msService = new MindspaceService(ctx.db, ctx.vaultService);
    const exportHtml = await buildMindspaceExportHtml(ctx.db, msService, ctx.vaultService, {
      mode: 'multi-layer',
      layerIds: [rootLayerId, subLayerId],
      includeLinkedFullFiles: true,
    });
    assert.ok(exportHtml.includes('calendar-event-card'));
    assert.ok(exportHtml.includes('Archived/Deleted Event'));
    assert.ok(exportHtml.includes('Cancelled Seminar'));
    assert.ok(exportHtml.includes('Physics Lab Oral Defense'));
    assert.ok(exportHtml.includes('Linked Calendar Events (1)'));
    assert.ok(exportHtml.includes('[CAL]'));

    // Unlink reference via DELETE /api/v1/mindspace/calendar-links/:id
    const unlinkRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mindspace/calendar-links/${refLinkId}`,
      headers: authHeaders,
    });
    assert.equal(unlinkRes.statusCode, 200);

    const afterUnlinkBundle = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/mindspace/layers/${rootLayerId}`,
        headers: authHeaders,
      })
    ).json();
    const portalAfterUnlink = afterUnlinkBundle.nodes.find((n: { id: string }) => n.id === portalNodeId);
    assert.equal(portalAfterUnlink.linkedCalendarEvents ?? undefined, undefined);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 3 (M8): POST /api/v1/mindspace/export/pdf renders Calendar Event Cards into valid PDF binary', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'PDF Schedule Layer' },
    });
    const layerId = layerRes.json().id as string;

    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
      headers: authHeaders,
      payload: {
        createEvent: {
          sourceKind: 'finance_deadline',
          title: 'University Tuition Installment',
          amountClp: 185000,
          dueDateIso: '2026-12-28',
        },
      },
    });

    const pdfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeaders,
      payload: { mode: 'layer', layerId },
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('utf8'), '%PDF-');

    const pdfPath = path.join(tmp.base, 'calendar-export.pdf');
    fs.writeFileSync(pdfPath, pdfRes.rawPayload);
    const extracted = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    assert.ok(extracted.includes('University Tuition Installment'));
    assert.ok(extracted.includes('185.000'));
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 3 (M8): duplicate completion on already-paid finance_deadline card returns 409 ALREADY_PAID without double-deducting', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Finance Layer' },
    });
    assert.equal(layerRes.statusCode, 201);
    const layerId = layerRes.json().id as string;

    const accountRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Main Account', balanceClp: 200000 },
    });
    assert.equal(accountRes.statusCode, 201);
    const account = accountRes.json().account as { id: string };

    const deadlineRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: {
        title: 'Electricity Bill',
        amountClp: 45000,
        dueDateIso: '2026-12-20',
        accountId: account.id,
      },
    });
    assert.equal(deadlineRes.statusCode, 201);
    const deadline = deadlineRes.json().deadline as { id: string };

    const placeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${layerId}/calendar-nodes`,
      headers: authHeaders,
      payload: { sourceKind: 'finance_deadline', sourceId: deadline.id },
    });
    assert.equal(placeRes.statusCode, 201);
    const deadlineNodeId = placeRes.json().node.id as string;

    const firstPatchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${deadlineNodeId}`,
      headers: authHeaders,
      payload: { completed: true },
    });
    assert.equal(firstPatchRes.statusCode, 200);
    assert.equal(firstPatchRes.json().calendarEvent.completed, true);

    const secondPatchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/calendar-nodes/${deadlineNodeId}`,
      headers: authHeaders,
      payload: { completed: true },
    });
    assert.equal(secondPatchRes.statusCode, 409);
    assert.equal(secondPatchRes.json().code, 'ALREADY_PAID');

    const accAfterRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(accAfterRes.statusCode, 200);
    const updatedAcc = accAfterRes.json().accounts.find((a: { id: string }) => a.id === account.id);
    assert.equal(updatedAcc.balanceClp, 200000 - 45000);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
