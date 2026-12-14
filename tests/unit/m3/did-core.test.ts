import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import { formatJournalRelPath } from '../../../apps/server/dist/modules/did/repository.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m3-core-'));
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function setupAuthedServer() {
  const tmp = makeTempDirs();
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
      displayName: 'System Owner',
      password: 'StrongPassword!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const { token } = setupRes.json() as { token: string };
  const authHeader = { authorization: `Bearer ${token}` };

  return { ctx, tmp, authHeader };
}

test('M3 DID Core: auth guard, alters & subsystems CRUD, partial updates, and co-front interval preservation', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    // 1. Protected routes reject unauthenticated requests with 401
    for (const ep of [
      { method: 'GET' as const, url: '/api/v1/did/alters' },
      { method: 'POST' as const, url: '/api/v1/did/front' },
      { method: 'GET' as const, url: '/api/v1/did/analytics' },
      { method: 'POST' as const, url: '/api/v1/did/import/simply-plural' },
    ]) {
      const unauth = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(unauth.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }

    // 2. Subsystem CRUD
    const subRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/subsystems',
      headers: authHeader,
      payload: { name: 'Core Fronters', color: '#10B981', description: 'Daily team' },
    });
    assert.equal(subRes.statusCode, 201);
    const sub = subRes.json();
    assert.equal(sub.name, 'Core Fronters');

    // 3. Alter CRUD + partial update preserving omitted fields
    const a1Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/alters',
      headers: authHeader,
      payload: {
        name: 'Astra',
        pronouns: 'they/them',
        role: 'Host',
        color: '#38BDF8',
        description: 'Initial bio',
        subsystemId: sub.id,
        metadata: { comfort: 'Tea' },
      },
    });
    assert.equal(a1Res.statusCode, 201);
    const astra = a1Res.json();
    assert.equal(astra.subsystemId, sub.id);

    const a2Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/alters',
      headers: authHeader,
      payload: { name: 'Vesper', pronouns: 'she/her', color: '#F472B6' },
    });
    assert.equal(a2Res.statusCode, 201);
    const vesper = a2Res.json();

    const updRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/did/alters/${astra.id}`,
      headers: authHeader,
      payload: { description: 'Updated Astra bio' },
    });
    assert.equal(updRes.statusCode, 200);
    const updatedAstra = updRes.json();
    assert.equal(updatedAstra.description, 'Updated Astra bio');
    assert.equal(updatedAstra.pronouns, 'they/them');
    assert.equal(updatedAstra.color, '#38BDF8');
    assert.deepEqual(updatedAstra.metadata, { comfort: 'Tea' });

    // Subsystem filter returns only Astra
    const filteredRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/did/alters?subsystemId=${encodeURIComponent(sub.id)}`,
      headers: authHeader,
    });
    assert.equal(filteredRes.statusCode, 200);
    assert.deepEqual(
      filteredRes.json().alters.map((a: { id: string }) => a.id),
      [astra.id],
    );

    // 4. Live co-fronting: [Astra, Vesper] then remove Astra -> only Astra closes, Vesper stays open
    const front1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front',
      headers: authHeader,
      payload: { memberIds: [astra.id, vesper.id], customStatus: 'Blurry' },
    });
    assert.equal(front1.statusCode, 200);
    assert.deepEqual(front1.json().activeMemberIds.sort(), [astra.id, vesper.id].sort());
    assert.equal(front1.json().customStatus, 'Blurry');

    const vesperInitialSwitch = front1
      .json()
      .activeSwitches.find((s: { memberIds: string[] }) => s.memberIds.includes(vesper.id));
    assert.ok(vesperInitialSwitch);

    const front2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front',
      headers: authHeader,
      payload: { memberIds: [vesper.id], customStatus: 'Blurry' },
    });
    assert.equal(front2.statusCode, 200);
    assert.deepEqual(front2.json().activeMemberIds, [vesper.id]);

    const histRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/history',
      headers: authHeader,
    });
    assert.equal(histRes.statusCode, 200);
    const switches = histRes.json().switches as Array<{
      id: string;
      memberIds: string[];
      endTimeMs: number | null;
    }>;

    const astraClosed = switches.filter(
      (s) => s.memberIds.includes(astra.id) && s.endTimeMs !== null,
    );
    const vesperOpen = switches.filter(
      (s) => s.memberIds.includes(vesper.id) && s.endTimeMs === null,
    );
    assert.equal(astraClosed.length, 1);
    assert.equal(vesperOpen.length, 1);
    assert.equal(vesperOpen[0]!.id, vesperInitialSwitch.id);

    // 5. Calendar overlay contract check (did_alters + did_switches -> GET /api/v1/calendar/overlays)
    const ovRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2020-01-01&to=2030-12-31',
      headers: authHeader,
    });
    assert.equal(ovRes.statusCode, 200);
    const overlay = ovRes.json();
    assert.ok(overlay.didFrontHistory.length >= 2);
    const vesperOverlay = overlay.didFrontHistory.find((d: { memberNames: string[] }) =>
      d.memberNames.includes('Vesper'),
    );
    assert.ok(vesperOverlay);
    assert.equal(vesperOverlay.customStatus, 'Blurry');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M3 DID Analytics, Switch Validation, Journals + Vault FTS5, and Polls', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    const a1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/alters',
        headers: authHeader,
        payload: { name: 'Kai', color: '#14B8A6' },
      })
    ).json();
    const a2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/alters',
        headers: authHeader,
        payload: { name: 'Nyx', color: '#A855F7' },
      })
    ).json();

    // 1. Invalid switch validation (end < start, empty members, unknown member)
    const now = Date.now();
    const badInterval = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/switches',
      headers: authHeader,
      payload: { memberIds: [a1.id], startTimeMs: now, endTimeMs: now - 5000 },
    });
    assert.equal(badInterval.statusCode, 400);

    const missingAlter = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/switches',
      headers: authHeader,
      payload: { memberIds: ['missing_999'], startTimeMs: now - 5000, endTimeMs: now },
    });
    assert.equal(missingAlter.statusCode, 400);

    // 2. Analytics math: 60m + 30m in 2028 window + co-front overlap
    const t0 = Date.parse('2028-01-01T00:00:00.000Z');
    const t1 = t0 + 60 * 60_000;
    const t2 = t1 + 30 * 60_000;

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/switches',
      headers: authHeader,
      payload: { memberIds: [a1.id], startTimeMs: t0, endTimeMs: t1 },
    });
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/switches',
      headers: authHeader,
      payload: { memberIds: [a2.id], startTimeMs: t1, endTimeMs: t2 },
    });

    const stats2028 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/analytics?from=2028-01-01&to=2028-01-02',
      headers: authHeader,
    });
    assert.equal(stats2028.statusCode, 200);
    const body2028 = stats2028.json();
    const kaiStat = body2028.entries.find((e: { memberId: string }) => e.memberId === a1.id);
    const nyxStat = body2028.entries.find((e: { memberId: string }) => e.memberId === a2.id);
    assert.equal(kaiStat.percentage, 66.67);
    assert.equal(nyxStat.percentage, 33.33);
    assert.equal(body2028.totalFrontedMs, 90 * 60_000);
    assert.equal(body2028.coFrontOverlapMs, 0);

    // Open active switch clamps to now and does not leak into future 2099 window
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/switches',
      headers: authHeader,
      payload: { memberIds: [a1.id], startTimeMs: Date.now() - 300_000, endTimeMs: null },
    });

    const emptyFuture = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/analytics?from=2099-01-01&to=2099-01-07',
      headers: authHeader,
    });
    assert.equal(emptyFuture.statusCode, 200);
    assert.equal(emptyFuture.payload.includes('NaN'), false);
    for (const entry of emptyFuture.json().entries) {
      assert.equal(entry.percentage, 0);
      assert.equal(entry.totalDurationMs, 0);
    }

    const badRange = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/analytics?from=2028-01-10&to=2028-01-01',
      headers: authHeader,
    });
    assert.equal(badRange.statusCode, 400);

    // 3. Journals auto-populate active fronters and sync to Vault FTS5
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front',
      headers: authHeader,
      payload: { memberIds: [a1.id, a2.id] },
    });

    const journalRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/journals',
      headers: authHeader,
      payload: {
        title: 'Grounding Log',
        content: 'Using [[Grounding Anchor]]. UniqueSearchTokenM3.',
        tags: ['checkin'],
      },
    });
    assert.equal(journalRes.statusCode, 201);
    const journal = journalRes.json();
    assert.deepEqual(journal.authorMemberIds.sort(), [a1.id, a2.id].sort());

    const syncRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/vault/sync',
      headers: authHeader,
    });
    assert.equal(syncRes.statusCode, 200);

    const searchRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/vault/search?q=UniqueSearchTokenM3',
      headers: authHeader,
    });
    assert.equal(searchRes.statusCode, 200);
    assert.ok(searchRes.json().results.length >= 1);

    // Deleting journal removes it from Vault FTS5
    const delJ = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/did/journals/${journal.id}`,
      headers: authHeader,
    });
    assert.equal(delJ.statusCode, 200);
    const searchAfterDel = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/vault/search?q=UniqueSearchTokenM3',
      headers: authHeader,
    });
    assert.equal(searchAfterDel.json().results.length, 0);

    // 4. Polls: string[] options + vote by label + single-choice vote replacement + close enforcement
    const pollRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/polls',
      headers: authHeader,
      payload: {
        question: 'Dinner?',
        options: ['Pasta', 'Soup'],
        allowMultiple: false,
      },
    });
    assert.equal(pollRes.statusCode, 201);
    const poll = pollRes.json();

    const vote1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/did/polls/${poll.id}/vote`,
      headers: authHeader,
      payload: { memberId: a1.id, option: 'Pasta' },
    });
    assert.equal(vote1.statusCode, 200);
    assert.equal(vote1.json().votes.length, 1);

    // Same member changing vote on single-choice replaces old vote
    const vote1Change = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/did/polls/${poll.id}/vote`,
      headers: authHeader,
      payload: { memberId: a1.id, optionId: poll.options[1].id },
    });
    assert.equal(vote1Change.statusCode, 200);
    assert.equal(vote1Change.json().votes.length, 1);
    assert.equal(vote1Change.json().votes[0].optionId, poll.options[1].id);

    // Close poll -> voting rejected with 400
    await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/did/polls/${poll.id}`,
      headers: authHeader,
      payload: { isClosed: true },
    });
    const closedVote = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/did/polls/${poll.id}/vote`,
      headers: authHeader,
      payload: { memberId: a2.id, option: 'Pasta' },
    });
    assert.equal(closedVote.statusCode, 400);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M3 DID Regression: active fronter/custom-front deletion unblocks Co-Front Bar, updateSubsystem clears primary subsystem, duplicate poll option IDs return 400, and journal vault paths do not collide', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    // 1. formatJournalRelPath does not collide on sanitized IDs
    assert.notEqual(formatJournalRelPath('_foo'), formatJournalRelPath('foo'));
    assert.notEqual(formatJournalRelPath('!!!'), formatJournalRelPath('???'));

    // 2. Seed 3 alters and 1 custom front
    const a1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/alters',
        headers: authHeader,
        payload: { name: 'Alpha', color: '#38BDF8' },
      })
    ).json();
    const a2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/alters',
        headers: authHeader,
        payload: { name: 'Beta', color: '#F472B6' },
      })
    ).json();
    const a3 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/alters',
        headers: authHeader,
        payload: { name: 'Gamma', color: '#10B981' },
      })
    ).json();
    const cf = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/custom-fronts',
        headers: authHeader,
        payload: { name: 'Blurry', color: '#94A3B8' },
      })
    ).json();

    // 3. Put [a1, a2] + custom front [cf] into front, then delete a1 and cf
    const setRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front',
      headers: authHeader,
      payload: { memberIds: [a1.id, a2.id], customFrontIds: [cf.id], customStatus: 'Co-con' },
    });
    assert.equal(setRes.statusCode, 200);

    const delAlterRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/did/alters/${a1.id}`,
      headers: authHeader,
    });
    assert.equal(delAlterRes.statusCode, 200);

    const delCfRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/did/custom-fronts/${cf.id}`,
      headers: authHeader,
    });
    assert.equal(delCfRes.statusCode, 200);

    // GET /front must no longer contain deleted alter/customFront
    const frontAfterDel = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/front', headers: authHeader })
    ).json();
    assert.deepEqual(frontAfterDel.activeMemberIds, [a2.id]);
    assert.deepEqual(frontAfterDel.customFrontIds, []);

    // Subsequent /front/add and /front/remove must return 200 (never 400)
    const addRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front/add',
      headers: authHeader,
      payload: { memberId: a3.id },
    });
    assert.equal(addRes.statusCode, 200);
    assert.deepEqual(addRes.json().activeMemberIds.sort(), [a2.id, a3.id].sort());

    const removeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front/remove',
      headers: authHeader,
      payload: { memberId: a2.id },
    });
    assert.equal(removeRes.statusCode, 200);
    assert.deepEqual(removeRes.json().activeMemberIds, [a3.id]);

    // Deleting the sole remaining active alter closes its active switch cleanly
    const delA3 = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/did/alters/${a3.id}`,
      headers: authHeader,
    });
    assert.equal(delA3.statusCode, 200);
    const emptyFront = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/front', headers: authHeader })
    ).json();
    assert.deepEqual(emptyFront.activeMemberIds, []);
    assert.equal(emptyFront.activeSwitches.length, 0);

    // 4. updateSubsystem({ memberIds: [] }) clears both did_subsystem_members and did_alters.subsystem_id
    const sub = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/subsystems',
        headers: authHeader,
        payload: { name: 'SubX', memberIds: [a2.id] },
      })
    ).json();
    assert.deepEqual(sub.memberIds, [a2.id]);

    const updSubRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/did/subsystems/${sub.id}`,
      headers: authHeader,
      payload: { memberIds: [] },
    });
    assert.equal(updSubRes.statusCode, 200);
    assert.deepEqual(updSubRes.json().memberIds, []);

    const alterAfterSubClear = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/did/alters/${a2.id}`,
        headers: authHeader,
      })
    ).json();
    assert.equal(alterAfterSubClear.subsystemId, null);
    assert.deepEqual(alterAfterSubClear.subsystemIds, []);

    // 5. Duplicate poll option IDs return 400 (never 500)
    const dupPollRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/polls',
      headers: authHeader,
      payload: {
        question: 'Duplicate IDs?',
        options: [
          { id: 'same_opt_id', label: 'Option A' },
          { id: 'same_opt_id', label: 'Option B' },
        ],
      },
    });
    assert.equal(dupPollRes.statusCode, 400);
    assert.equal(dupPollRes.json().code, 'VALIDATION_ERROR');

    // 6. ADV-08: Open-ended active switch (end_time_ms IS NULL) does NOT leak into strictly future date windows
    const frontNowRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/front',
      headers: authHeader,
      payload: { memberIds: [a2.id], customStatus: 'ActiveNow' },
    });
    assert.equal(frontNowRes.statusCode, 200);

    const todayIso = new Date().toISOString().slice(0, 10);
    const todaySwitches = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/did/switches?from=${todayIso}&to=${todayIso}`,
      headers: authHeader,
    });
    assert.equal(todaySwitches.statusCode, 200);
    assert.ok(todaySwitches.json().switches.length >= 1);

    const futureSwitches = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/switches?from=2098-01-01&to=2098-01-31',
      headers: authHeader,
    });
    assert.equal(futureSwitches.statusCode, 200);
    assert.deepEqual(futureSwitches.json().switches, []);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
