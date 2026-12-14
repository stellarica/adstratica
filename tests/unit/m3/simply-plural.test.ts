import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m3-sp-'));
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
  return { ctx, tmp, authHeader: { authorization: `Bearer ${token}` } };
}

function buildArrayBundle() {
  return {
    members: [
      {
        id: 'sp_m_luna',
        name: 'Luna',
        displayName: 'Luna (Host)',
        pronouns: 'she/they',
        color: '#8B5CF6',
        birthday: '1998-04-12',
        desc: 'Primary organizer',
        customFields: { sp_cf_role: 'Host' },
        buckets: ['sp_grp_core'],
      },
      {
        id: 'sp_m_sol',
        name: 'Sol',
        pronouns: 'he/him',
        color: 'F59E0B',
        buckets: ['sp_grp_core'],
      },
    ],
    customFields: [{ id: 'sp_cf_role', name: 'System Role', type: 0, order: 1 }],
    groups: [
      {
        id: 'sp_grp_core',
        name: 'Core Fronters',
        desc: 'Daily subsystem',
        color: '#8B5CF6',
        members: ['sp_m_luna', 'sp_m_sol'],
      },
    ],
    customFronts: [
      { id: 'sp_cf_blurry', name: 'Blurry', color: '#94A3B8', desc: 'Blended' },
    ],
    frontHistory: [
      {
        id: 'sp_fh_1',
        member: 'sp_m_luna',
        custom: false,
        live: false,
        startTime: 1764374400000,
        endTime: 1764381600000,
        customStatus: 'Focused',
      },
      {
        id: 'sp_fh_2',
        member: 'sp_cf_blurry',
        custom: true,
        live: false,
        startTime: 1764381600, // epoch seconds!
        endTime: 1764385200,
      },
    ],
    notes: [
      {
        id: 'sp_note_1',
        member: 'sp_m_luna',
        title: 'Morning Check-in',
        note: 'Steady check-in token SpImportVaultToken42.',
        date: 1764375000000,
      },
    ],
    polls: [
      {
        id: 'sp_poll_1',
        name: 'Study Music?',
        desc: 'Choose audio',
        options: ['Lo-fi', 'Ambient'],
        votes: [{ uid: 'sp_m_luna', vote: 'Lo-fi' }],
      },
    ],
  };
}

function buildLegacyMapBundle() {
  return {
    members: {
      sp_legacy_1: {
        uid: 'sp_legacy_1',
        name: 'Iris',
        pronouns: 'she/her',
        color: '#EC4899',
        description: 'Map member 1',
        groups: ['sp_legacy_grp'],
      },
      sp_legacy_2: {
        uid: 'sp_legacy_2',
        name: 'Orion',
        pronouns: 'he/they',
        color: '#6366F1',
        groups: ['sp_legacy_grp'],
      },
    },
    customFields: [{ id: 'cf_1', fieldName: 'Comfort Item', fieldTypeCode: 0, order: 0 }],
    buckets: [
      {
        id: 'sp_legacy_grp',
        name: 'Legacy Subsystem',
        description: 'Mapped from buckets',
        color: '#EC4899',
        members: ['sp_legacy_1', 'sp_legacy_2'],
      },
    ],
    switches: [
      {
        id: 'sw_legacy_1',
        memberIds: ['sp_legacy_1', 'sp_legacy_2'],
        startTime: '2026-11-28T10:00:00Z',
        endTime: '2026-11-28T12:30:00Z',
        customStatus: 'Co-fronting',
      },
    ],
  };
}

test('M3 Simply Plural: imports array and map variants, normalizes timestamps, stays idempotent, and exports round-trip', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    const arrRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: buildArrayBundle(),
    });
    assert.equal(arrRes.statusCode, 200);
    const report1 = arrRes.json();
    assert.equal(report1.ok, true);
    assert.equal(report1.importedMembers, 2);
    assert.equal(report1.importedGroups, 1);
    assert.equal(report1.importedCustomFronts, 1);
    assert.equal(report1.importedSwitches, 2);
    assert.equal(report1.importedJournals, 1);
    assert.equal(report1.importedPolls, 1);

    // Imported note is searchable via Vault FTS5
    const searchRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/vault/search?q=SpImportVaultToken42',
      headers: authHeader,
    });
    assert.equal(searchRes.statusCode, 200);
    assert.ok(searchRes.json().results.length >= 1);

    // Legacy ID-map + buckets + ISO timestamps variant
    const mapRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: buildLegacyMapBundle(),
    });
    assert.equal(mapRes.statusCode, 200);
    assert.equal(mapRes.json().importedMembers, 2);
    assert.equal(mapRes.json().importedGroups, 1);

    const altersBefore = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters', headers: authHeader })
    ).json().alters;
    const switchesBefore = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/history', headers: authHeader })
    ).json().switches;

    // Epoch-seconds switch sp_fh_2 should be converted to ms (> 1e12)
    const fh2 = switchesBefore.find((s: { id: string }) => s.id === 'sp_fh_2');
    assert.ok(fh2);
    assert.equal(fh2.startTimeMs, 1764381600 * 1000);
    assert.deepEqual(fh2.customFrontIds, ['sp_cf_blurry']);

    // Idempotent re-import of identical bundle creates zero duplicates
    const reimportRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: buildArrayBundle(),
    });
    assert.equal(reimportRes.statusCode, 200);

    const altersAfter = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters', headers: authHeader })
    ).json().alters;
    const switchesAfter = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/history', headers: authHeader })
    ).json().switches;
    assert.equal(altersAfter.length, altersBefore.length);
    assert.equal(switchesAfter.length, switchesBefore.length);

    // Export canonical bundle
    const exportRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/export/simply-plural',
      headers: authHeader,
    });
    assert.equal(exportRes.statusCode, 200);
    const exported = exportRes.json();
    assert.equal(exported.members.length, 4);
    assert.equal(exported.groups.length, 2);
    assert.ok(exported.customFields.length >= 2);
    assert.ok(exported.customFronts.length >= 1);
    assert.ok(exported.switches.length >= 3);
    assert.ok(exported.frontHistory.length >= 3);
    assert.ok(exported.notes.length >= 1);
    assert.ok(exported.polls.length >= 1);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M3 Simply Plural: malformed payloads return 400 and never mutate existing data', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/alters',
      headers: authHeader,
      payload: { name: 'SeedAlter', color: '#38BDF8' },
    });

    const beforeCount = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters', headers: authHeader })
    ).json().alters.length;

    // Raw invalid JSON
    const rawInvalid = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: { ...authHeader, 'content-type': 'application/json' },
      payload: 'not valid json',
    });
    assert.equal(rawInvalid.statusCode, 400);

    // Empty object, array, wrong-typed sections, invalid timestamps
    for (const badPayload of [
      {},
      [],
      { members: 'bad-string' },
      { groups: 42 },
      {
        members: [{ id: 'bad_m', name: 'Bad' }],
        frontHistory: [
          {
            id: 'bad_sw',
            member: 'bad_m',
            startTime: 2000,
            endTime: 1000,
          },
        ],
      },
    ]) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/did/import/simply-plural',
        headers: authHeader,
        payload: badPayload,
      });
      assert.equal(res.statusCode, 400, `Expected 400 for ${JSON.stringify(badPayload)}`);
    }

    const afterCount = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters', headers: authHeader })
    ).json().alters.length;
    assert.equal(afterCount, beforeCount);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M3 Simply Plural Regression: partial re-imports preserve poll votes & subsystem members, canonical round-trip deduplicates switches & preserves privacy, and single-choice poll votes keep latest', async () => {
  const { ctx, tmp, authHeader } = await setupAuthedServer();
  try {
    // 1. Seed via full bundle + create alter with public privacy + subsystem + poll + vote
    const initialRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: {
        members: [
          { id: 'm_a', name: 'Astra', privacy: 'public', buckets: ['g_1'] },
          { id: 'm_b', name: 'Vesper', privacy: 'trusted', buckets: ['g_1'] },
        ],
        groups: [{ id: 'g_1', name: 'Core', members: ['m_a', 'm_b'] }],
        frontHistory: [
          { id: 'sw_1', member: 'm_a', startTime: 1764374400000, endTime: 1764378000000 },
          { id: 'sw_2', member: 'm_b', startTime: 1764378000000, endTime: 1764381600000 },
        ],
        polls: [
          {
            id: 'poll_single',
            question: 'Tea or Coffee?',
            allowMultiple: false,
            options: [
              { id: 'opt_tea', label: 'Tea' },
              { id: 'opt_coffee', label: 'Coffee' },
            ],
            votes: [
              { memberId: 'm_a', optionId: 'opt_tea', votedAtMs: 1000 },
              { memberId: 'm_a', optionId: 'opt_coffee', votedAtMs: 2000 },
              { memberId: 'm_b', optionId: 'opt_tea', votedAtMs: 1500 },
            ],
          },
        ],
      },
    });
    assert.equal(initialRes.statusCode, 200);

    // Single-choice poll import must keep only the latest vote for m_a (opt_coffee)
    const pollBefore = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/polls/poll_single', headers: authHeader })
    ).json();
    assert.equal(pollBefore.votes.length, 2);
    const maVote = pollBefore.votes.find((v: { memberId: string }) => v.memberId === 'm_a');
    assert.equal(maVote.optionId, 'opt_coffee');

    // 2. Partial re-import of members (no polls, no buckets) must preserve poll votes, privacy, and subsystem membership
    const partialMemberRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: {
        members: [{ id: 'm_a', name: 'Astra Updated', desc: 'Updated bio' }],
      },
    });
    assert.equal(partialMemberRes.statusCode, 200);

    const pollAfterMember = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/polls/poll_single', headers: authHeader })
    ).json();
    assert.equal(pollAfterMember.votes.length, 2);

    const astraAfterPartial = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters/m_a', headers: authHeader })
    ).json();
    assert.equal(astraAfterPartial.name, 'Astra Updated');
    assert.equal(astraAfterPartial.privacy, 'public');
    assert.deepEqual(astraAfterPartial.subsystemIds, ['g_1']);

    // 3. Partial re-import of groups without `members` property must preserve existing did_subsystem_members
    const partialGroupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: {
        groups: [{ id: 'g_1', name: 'Core Renamed' }],
      },
    });
    assert.equal(partialGroupRes.statusCode, 200);

    const groupAfterPartial = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/subsystems/g_1', headers: authHeader })
    ).json();
    assert.equal(groupAfterPartial.name, 'Core Renamed');
    assert.deepEqual(groupAfterPartial.memberIds.sort(), ['m_a', 'm_b'].sort());

    // 4. Partial re-import of poll metadata without votes must preserve existing poll votes
    const partialPollRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: {
        polls: [
          {
            id: 'poll_single',
            question: 'Tea or Coffee (Updated)?',
            allowMultiple: false,
            options: [
              { id: 'opt_tea', label: 'Tea' },
              { id: 'opt_coffee', label: 'Coffee' },
            ],
          },
        ],
      },
    });
    assert.equal(partialPollRes.statusCode, 200);
    const pollAfterMeta = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/polls/poll_single', headers: authHeader })
    ).json();
    assert.equal(pollAfterMeta.question, 'Tea or Coffee (Updated)?');
    assert.equal(pollAfterMeta.votes.length, 2);

    // 5. Canonical export -> re-import round-trip must NOT double-count switches and must preserve privacy
    const exportRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/did/export/simply-plural',
      headers: authHeader,
    });
    assert.equal(exportRes.statusCode, 200);
    const exported = exportRes.json();
    assert.equal(exported.switches.length, 2);
    assert.equal(exported.frontHistory.length, 2);

    const roundTripRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/import/simply-plural',
      headers: authHeader,
      payload: exported,
    });
    assert.equal(roundTripRes.statusCode, 200);
    assert.equal(roundTripRes.json().importedSwitches, exported.switches.length);

    const astraAfterRoundTrip = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/did/alters/m_a', headers: authHeader })
    ).json();
    assert.equal(astraAfterRoundTrip.privacy, 'public');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
