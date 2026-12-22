import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  PolyculeExportBundle,
  RelDidSyncResult,
  RelEdge,
  RelEntity,
  RelExportBundleAdstratica,
  RelGraphSnapshot,
  RelGroup,
  RelImportReport,
  RelSystemMember,
} from '@adstratica/shared';
import { buildServer } from '../../../apps/server/dist/index.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m8-rel-'));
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
      password: 'Relationships!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };
  return { tmp, ctx, authHeaders };
}

test('Phase 8 (M8): 401 auth guard on relationships endpoints', async () => {
  const { tmp, ctx } = await setupAuthedServer();
  try {
    const endpoints: Array<{ method: 'GET' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/v1/relationships/graph' },
      { method: 'POST', url: '/api/v1/relationships/entities' },
      { method: 'POST', url: '/api/v1/relationships/self/sync-did' },
      { method: 'GET', url: '/api/v1/relationships/export' },
    ];
    for (const ep of endpoints) {
      const res = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(res.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 8 (M8): System entities auto-provision enclosed Mind Space layers & validate affinity rules', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // 1. Create a plural system entity -> MUST auto-provision an enclosed Mind Space layer
    const createSysRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: authHeaders,
      payload: {
        kind: 'system',
        name: 'Orion System',
        affinityLevel: 1,
        pronouns: 'they/we',
        description: 'Close partner system',
      },
    });
    assert.equal(createSysRes.statusCode, 201);
    const orion = createSysRes.json() as RelEntity;
    assert.equal(orion.kind, 'system');
    assert.equal(orion.affinityLevel, 1);
    assert.ok(orion.enclosedLayerId, 'Expected enclosedLayerId to be auto-provisioned for system');

    // Verify the enclosed layer exists in Mind Space and can be fetched via /api/v1/mindspace/layers/:id
    const layerRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${orion.enclosedLayerId}`,
      headers: authHeaders,
    });
    assert.equal(layerRes.statusCode, 200);
    const layerBundle = layerRes.json() as { layer: { id: string; name: string; folderPath: string } };
    assert.equal(layerBundle.layer.id, orion.enclosedLayerId);
    assert.match(layerBundle.layer.name, /Orion System/);

    // 2. Create a person entity -> enclosedLayerId is null, requesting mindspace returns 400
    const createPersonRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: authHeaders,
      payload: {
        kind: 'person',
        name: 'Nova',
        affinityLevel: -1,
        pronouns: 'she/her',
      },
    });
    assert.equal(createPersonRes.statusCode, 201);
    const nova = createPersonRes.json() as RelEntity;
    assert.equal(nova.enclosedLayerId, null);

    const personMsRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/relationships/entities/${nova.id}/mindspace`,
      headers: authHeaders,
      payload: {},
    });
    assert.equal(personMsRes.statusCode, 400);

    // 3. Reject affinityLevel 0 on a non-self entity
    const badZeroRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: authHeaders,
      payload: {
        kind: 'person',
        name: 'Bad Zero',
        affinityLevel: 0,
      },
    });
    assert.equal(badZeroRes.statusCode, 400);

    // 4. Converting a person to a system auto-provisions its enclosed Mind Space layer
    const convertRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/entities/${nova.id}`,
      headers: authHeaders,
      payload: { kind: 'system' },
    });
    assert.equal(convertRes.statusCode, 200);
    const converted = convertRes.json() as RelEntity;
    assert.equal(converted.kind, 'system');
    assert.ok(converted.enclosedLayerId, 'Converting person to system should provision Mind Space layer');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 8 (M8): Level 0 Self System syncs alters from DID module without losing custom member notes', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // 1. Create two alters in the DID module
    const a1Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/alters',
      headers: authHeaders,
      payload: {
        name: 'Astra',
        pronouns: 'they/them',
        role: 'Host',
        color: '#38bdf8',
      },
    });
    assert.equal(a1Res.statusCode, 201);
    const a1 = a1Res.json() as { id: string };

    const a2Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/did/alters',
      headers: authHeaders,
      payload: {
        name: 'Vesper',
        pronouns: 'she/her',
        role: 'Protector',
        color: '#f472b6',
      },
    });
    assert.equal(a2Res.statusCode, 201);

    // 2. Sync Self System from DID
    const sync1Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/self/sync-did',
      headers: authHeaders,
      payload: {},
    });
    assert.equal(sync1Res.statusCode, 200);
    const sync1 = sync1Res.json() as RelDidSyncResult;
    assert.equal(sync1.selfEntity.isSelf, true);
    assert.equal(sync1.selfEntity.kind, 'system');
    assert.equal(sync1.selfEntity.affinityLevel, 0);
    assert.ok(sync1.selfEntity.enclosedLayerId);
    assert.equal(sync1.createdCount, 2);
    assert.equal(sync1.updatedCount, 0);
    assert.equal(sync1.members.length, 2);

    const astraRel = sync1.members.find((m) => m.didMemberId === a1.id)!;
    assert.ok(astraRel);

    // Add custom notes to Astra in Relationships
    const patchMemRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/relationships/members/${astraRel.id}`,
      headers: authHeaders,
      payload: { notes: 'Likes stargazing dates' },
    });
    assert.equal(patchMemRes.statusCode, 200);

    // Update Astra's pronouns in DID module, then re-sync
    await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/did/alters/${a1.id}`,
      headers: authHeaders,
      payload: { pronouns: 'they/she', role: 'Co-Host' },
    });

    const sync2Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/self/sync-did',
      headers: authHeaders,
      payload: {},
    });
    assert.equal(sync2Res.statusCode, 200);
    const sync2 = sync2Res.json() as RelDidSyncResult;
    assert.equal(sync2.createdCount, 0);
    assert.equal(sync2.updatedCount, 2);

    const updatedAstra = sync2.members.find((m) => m.id === astraRel.id)!;
    assert.equal(updatedAstra.pronouns, 'they/she');
    assert.equal(updatedAstra.role, 'Co-Host');
    assert.equal(updatedAstra.notes, 'Likes stargazing dates');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 8 (M8): Per-member polycule edges, optionally-labeled groups, and polycul.es JSON import/export', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // Ensure self + create partner system + members
    const graphInit = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph?ensureSelf=1',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    const selfSys = graphInit.entities.find((e) => e.isSelf)!;
    assert.ok(selfSys);

    const selfMember = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/members',
        headers: authHeaders,
        payload: { systemEntityId: selfSys.id, name: 'Kael', pronouns: 'he/they' },
      })
    ).json() as RelSystemMember;

    const partnerSys = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/entities',
        headers: authHeaders,
        payload: { kind: 'system', name: 'Nebula System', affinityLevel: 1 },
      })
    ).json() as RelEntity;

    const partnerMember = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/members',
        headers: authHeaders,
        payload: { systemEntityId: partnerSys.id, name: 'Sora', pronouns: 'she/they' },
      })
    ).json() as RelSystemMember;

    // Create per-member polycule edge with directed affinities, tags, status
    const edgeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/edges',
      headers: authHeaders,
      payload: {
        sourceEntityId: selfSys.id,
        sourceMemberId: selfMember.id,
        targetEntityId: partnerSys.id,
        targetMemberId: partnerMember.id,
        relationshipType: 'qpr',
        label: 'Queerplatonic',
        status: 'committed',
        tags: ['polycule', 'long-term'],
        sourceToTargetAffinity: 1,
        targetToSourceAffinity: 1,
      },
    });
    assert.equal(edgeRes.statusCode, 201);
    const edge = edgeRes.json() as RelEdge;
    assert.equal(edge.sourceMemberId, selfMember.id);
    assert.equal(edge.targetMemberId, partnerMember.id);
    assert.equal(edge.relationshipType, 'qpr');
    assert.deepEqual(edge.tags, ['polycule', 'long-term']);

    // Create BOTH a labeled group and an UNLABELED group (label: null)
    const labeledGroup = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/groups',
        headers: authHeaders,
        payload: { label: 'Inner Circle', color: '#10b981' },
      })
    ).json() as RelGroup;
    assert.equal(labeledGroup.label, 'Inner Circle');

    const unlabeledGroup = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/groups',
        headers: authHeaders,
        payload: { label: null, color: '#f59e0b' },
      })
    ).json() as RelGroup;
    assert.equal(unlabeledGroup.label, null);

    // Add both entity-level and member-level memberships (and verify idempotency)
    const m1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/memberships',
      headers: authHeaders,
      payload: { groupId: labeledGroup.id, entityId: partnerSys.id },
    });
    assert.equal(m1.statusCode, 201);
    const m1Dup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/memberships',
      headers: authHeaders,
      payload: { groupId: labeledGroup.id, entityId: partnerSys.id },
    });
    assert.equal(m1Dup.statusCode, 201);
    assert.equal(m1Dup.json().id, m1.json().id);

    const m2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/memberships',
      headers: authHeaders,
      payload: {
        groupId: unlabeledGroup.id,
        entityId: partnerSys.id,
        memberId: partnerMember.id,
      },
    });
    assert.equal(m2.statusCode, 201);

    // Export both formats
    const polyExport = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/export?format=polycules',
        headers: authHeaders,
      })
    ).json() as PolyculeExportBundle;
    assert.equal(polyExport.format, 'polycules-v1');
    assert.ok(polyExport.nodes.some((n) => n.id === partnerMember.id && n.parent === partnerSys.id));
    assert.ok(polyExport.links.some((l) => l.source === selfMember.id && l.target === partnerMember.id));

    const adstraticaExport = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/export?format=adstratica',
        headers: authHeaders,
      })
    ).json() as RelExportBundleAdstratica;
    assert.equal(adstraticaExport.format, 'adstratica-relationships-v1');
    assert.equal(adstraticaExport.groups.length, 2);

    // Import polycul.es / deniz-blue/polycules format with replace=1 and verify round-trip
    const importRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/import?replace=1',
      headers: authHeaders,
      payload: polyExport,
    });
    assert.equal(importRes.statusCode, 200);
    const report = importRes.json() as RelImportReport;
    assert.equal(report.format, 'polycules');
    assert.equal(report.entitiesImported, 2);
    assert.equal(report.membersImported, 2);
    assert.equal(report.edgesImported, 1);

    const afterImport = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    const importedNebula = afterImport.entities.find((e) => e.name === 'Nebula System')!;
    assert.equal(importedNebula.kind, 'system');
    assert.ok(importedNebula.enclosedLayerId, 'Imported system should auto-provision Mind Space layer');
    assert.equal(afterImport.edges[0]!.sourceMemberId, selfMember.id);
    assert.equal(afterImport.edges[0]!.targetMemberId, partnerMember.id);

    // Update a group from labeled to unlabeled (null) and update an edge
    const editGroupRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/groups/${labeledGroup.id}`,
      headers: authHeaders,
      payload: { label: null, color: '#a855f7' },
    });
    assert.equal(editGroupRes.statusCode, 200);
    const editedGroup = editGroupRes.json() as RelGroup;
    assert.equal(editedGroup.label, null);
    assert.equal(editedGroup.color, '#a855f7');

    const editEdgeRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/edges/${afterImport.edges[0]!.id}`,
      headers: authHeaders,
      payload: {
        relationshipType: 'nesting',
        label: 'Nesting QPR',
        tags: ['polycule', 'nesting'],
        sourceToTargetAffinity: 1,
        targetToSourceAffinity: 2,
      },
    });
    assert.equal(editEdgeRes.statusCode, 200);
    const editedEdge = editEdgeRes.json() as RelEdge;
    assert.equal(editedEdge.relationshipType, 'nesting');
    assert.equal(editedEdge.targetToSourceAffinity, 2);

    // Classic D3 polycul.es JSON import using numeric node indices in links[]
    const d3PolyculesPayload = {
      nodes: [
        { name: 'Alice' },
        { name: 'Bob' },
        { name: 'Constellation', kind: 'system', members: [{ id: 'm_c1', name: 'Caelum', affinityLevel: 1 }] },
      ],
      links: [
        { source: 0, target: 1, meaning: 'partner' },
        { source: { id: 'm_c1' }, target: 0, meaning: 'comet' },
      ],
    };
    const d3ImportRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/import?replace=1',
      headers: authHeaders,
      payload: d3PolyculesPayload,
    });
    assert.equal(d3ImportRes.statusCode, 200);
    const d3Report = d3ImportRes.json() as RelImportReport;
    assert.equal(d3Report.format, 'polycules');
    assert.equal(d3Report.entitiesImported, 3);
    assert.equal(d3Report.membersImported, 1);
    assert.equal(d3Report.edgesImported, 2);

    // Converting a system to a person clears enclosedLayerId; promoting new self clears old level 0
    const d3Graph = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    const constellation = d3Graph.entities.find((e) => e.name === 'Constellation')!;
    assert.ok(constellation.enclosedLayerId);

    const self1Res = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/entities/${constellation.id}`,
      headers: authHeaders,
      payload: { isSelf: true },
    });
    assert.equal(self1Res.statusCode, 200);
    assert.equal((self1Res.json() as RelEntity).affinityLevel, 0);

    const alice = d3Graph.entities.find((e) => e.name === 'Alice')!;
    const self2Res = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/entities/${alice.id}`,
      headers: authHeaders,
      payload: { isSelf: true },
    });
    assert.equal(self2Res.statusCode, 200);
    const demotedConstellation = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/relationships/entities/${constellation.id}`,
        headers: authHeaders,
      })
    ).json() as RelEntity;
    assert.equal(demotedConstellation.isSelf, false);
    assert.equal(demotedConstellation.affinityLevel, null);

    const toPersonRes = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/relationships/entities/${constellation.id}`,
      headers: authHeaders,
      payload: { kind: 'person' },
    });
    assert.equal(toPersonRes.statusCode, 200);
    assert.equal((toPersonRes.json() as RelEntity).enclosedLayerId, null);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 8 (M8): import?replace=1 with invalid or failing JSON returns 400 and preserves existing graph', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // Seed an existing graph with self system, partner system, member, edge, group, and membership
    const initGraph = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph?ensureSelf=1',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    const selfSys = initGraph.entities.find((e) => e.isSelf)!;

    const partnerSys = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/entities',
        headers: authHeaders,
        payload: { kind: 'system', name: 'Aurora System', affinityLevel: 1 },
      })
    ).json() as RelEntity;

    const member = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/members',
        headers: authHeaders,
        payload: { systemEntityId: partnerSys.id, name: 'Lyra', pronouns: 'she/they' },
      })
    ).json() as RelSystemMember;

    const edgeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/edges',
      headers: authHeaders,
      payload: {
        sourceEntityId: selfSys.id,
        targetEntityId: partnerSys.id,
        targetMemberId: member.id,
        relationshipType: 'partner',
        label: 'Anchor',
      },
    });
    assert.equal(edgeRes.statusCode, 201);

    const group = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/groups',
        headers: authHeaders,
        payload: { label: 'Constellation', color: '#10b981' },
      })
    ).json() as RelGroup;

    const memShipRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/memberships',
      headers: authHeaders,
      payload: { groupId: group.id, entityId: partnerSys.id, memberId: member.id },
    });
    assert.equal(memShipRes.statusCode, 201);

    const beforeSnapshot = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    assert.equal(beforeSnapshot.entities.length, 2);
    assert.equal(beforeSnapshot.members.length, 1);
    assert.equal(beforeSnapshot.edges.length, 1);
    assert.equal(beforeSnapshot.groups.length, 1);
    assert.equal(beforeSnapshot.memberships.length, 1);

    // 1. Malformed/unrecognized payloads with replace=1 must return 400 and preserve everything
    const invalidPayloads: unknown[] = [
      { invalid: true },
      {},
      [],
      null,
      'not-an-object',
      { format: 'adstratica-relationships-v1' },
      { format: 'adstratica-relationships-v1', entities: 'bad' },
      { entities: [], edges: 'bad' },
      { nodes: 'bad' },
      { nodes: [], links: 'bad' },
      { elements: {} },
    ];

    for (const payload of invalidPayloads) {
      const badRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/relationships/import?replace=1',
        headers: { ...authHeaders, 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      });
      assert.equal(badRes.statusCode, 400, `Expected 400 for payload: ${JSON.stringify(payload)}`);

      const afterBadSnapshot = (
        await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/relationships/graph',
          headers: authHeaders,
        })
      ).json() as RelGraphSnapshot;
      assert.deepEqual(afterBadSnapshot, beforeSnapshot);
    }

    // 2. Mid-import validation/DB error during replace=1 must atomically roll back with zero data loss
    const midFailPayload = {
      format: 'adstratica-relationships-v1',
      entities: [
        { id: 'ent_person_1', kind: 'person', name: 'Solo Person' },
      ],
      members: [
        { id: 'mem_invalid_1', systemEntityId: 'ent_person_1', name: 'Cannot Belong To Person' },
      ],
    };
    const midFailRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/import?replace=1',
      headers: authHeaders,
      payload: midFailPayload,
    });
    assert.equal(midFailRes.statusCode, 400);

    const afterMidFailSnapshot = (
      await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/relationships/graph',
        headers: authHeaders,
      })
    ).json() as RelGraphSnapshot;
    assert.deepEqual(afterMidFailSnapshot, beforeSnapshot);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
