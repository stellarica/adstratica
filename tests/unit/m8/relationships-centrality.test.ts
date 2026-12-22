import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDualPolarityRings,
  buildVisibleNetworkGraph,
  computeGraphCentrality,
  type RelEdge,
  type RelEntity,
  type RelSystemMember,
} from '../../../packages/shared/dist/index.js';

function assertClose(actual: number, expected: number, eps = 1e-6, label = '') {
  assert.ok(
    Number.isFinite(actual),
    `${label}: expected finite number, got ${String(actual)}`,
  );
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label}: expected ${expected} ± ${eps}, got ${actual}`,
  );
}

test('Centrality: Star graph S_5 exact degree, Brandes betweenness, harmonic/WF closeness, and eigenvector', () => {
  // Center c connected to leaves l1, l2, l3, l4 (n = 5)
  const res = computeGraphCentrality({
    nodes: ['c', 'l1', 'l2', 'l3', 'l4'],
    edges: [
      { source: 'c', target: 'l1' },
      { source: 'c', target: 'l2' },
      { source: 'c', target: 'l3' },
      { source: 'c', target: 'l4' },
    ],
  });

  assert.equal(res.nodeCount, 5);
  assert.equal(res.edgeCount, 4);
  assert.equal(res.connectedComponents, 1);
  assert.equal(res.eigenvectorConverged, true);

  // Center c:
  // Degree = 4/4 = 1.0
  // Betweenness = C(4,2) / C(4,2) = 6/6 = 1.0
  // Harmonic Closeness = (1+1+1+1)/4 = 1.0
  // Wasserman-Faust Closeness = (4/4)*(4/4) = 1.0
  // Eigenvector (principal eigenvalue lambda=2): c = 1/sqrt(2), each leaf = 1/(2*sqrt(2))
  const c = res.byNodeId['c']!;
  assertClose(c.degree, 1.0, 1e-9, 'S5 center degree');
  assertClose(c.betweenness, 1.0, 1e-9, 'S5 center betweenness');
  assertClose(c.closeness, 1.0, 1e-9, 'S5 center harmonic closeness');
  assertClose(c.wassermanFaustCloseness, 1.0, 1e-9, 'S5 center WF closeness');
  assertClose(c.eigenvector, 1 / Math.SQRT2, 1e-6, 'S5 center eigenvector');

  for (const leafId of ['l1', 'l2', 'l3', 'l4']) {
    const l = res.byNodeId[leafId]!;
    // Degree = 1/4 = 0.25
    // Betweenness = 0
    // Harmonic Closeness = (1 + 1/2 + 1/2 + 1/2) / 4 = 2.5 / 4 = 0.625
    // WF Closeness = (4/4) * (4 / (1 + 2 + 2 + 2)) = 4/7
    assertClose(l.degree, 0.25, 1e-9, `S5 ${leafId} degree`);
    assertClose(l.betweenness, 0, 1e-9, `S5 ${leafId} betweenness`);
    assertClose(l.closeness, 0.625, 1e-9, `S5 ${leafId} harmonic closeness`);
    assertClose(l.wassermanFaustCloseness, 4 / 7, 1e-9, `S5 ${leafId} WF closeness`);
    assertClose(l.eigenvector, 1 / (2 * Math.SQRT2), 1e-6, `S5 ${leafId} eigenvector`);
  }
});

test('Centrality: Path graph P_5 exact values against analytical solutions', () => {
  // 0 - 1 - 2 - 3 - 4 (n = 5)
  const res = computeGraphCentrality({
    nodes: ['n0', 'n1', 'n2', 'n3', 'n4'],
    edges: [
      { source: 'n0', target: 'n1' },
      { source: 'n1', target: 'n2' },
      { source: 'n2', target: 'n3' },
      { source: 'n3', target: 'n4' },
    ],
  });

  assert.equal(res.eigenvectorConverged, true);

  // Degree: [0.25, 0.5, 0.5, 0.5, 0.25]
  assertClose(res.byNodeId['n0']!.degree, 0.25, 1e-9, 'P5 n0 deg');
  assertClose(res.byNodeId['n1']!.degree, 0.5, 1e-9, 'P5 n1 deg');
  assertClose(res.byNodeId['n2']!.degree, 0.5, 1e-9, 'P5 n2 deg');
  assertClose(res.byNodeId['n3']!.degree, 0.5, 1e-9, 'P5 n3 deg');
  assertClose(res.byNodeId['n4']!.degree, 0.25, 1e-9, 'P5 n4 deg');

  // Brandes Betweenness (denom = C(4,2) = 6): [0, 3/6, 4/6, 3/6, 0]
  assertClose(res.byNodeId['n0']!.betweenness, 0, 1e-9, 'P5 n0 betw');
  assertClose(res.byNodeId['n1']!.betweenness, 0.5, 1e-9, 'P5 n1 betw');
  assertClose(res.byNodeId['n2']!.betweenness, 2 / 3, 1e-9, 'P5 n2 betw');
  assertClose(res.byNodeId['n3']!.betweenness, 0.5, 1e-9, 'P5 n3 betw');
  assertClose(res.byNodeId['n4']!.betweenness, 0, 1e-9, 'P5 n4 betw');

  // Harmonic Closeness:
  // n0, n4: (1 + 1/2 + 1/3 + 1/4) / 4 = 25/48
  // n1, n3: (1 + 1 + 1/2 + 1/3) / 4 = 17/24
  // n2:     (1/2 + 1 + 1 + 1/2) / 4 = 3/4
  assertClose(res.byNodeId['n0']!.closeness, 25 / 48, 1e-9, 'P5 n0 harmonic');
  assertClose(res.byNodeId['n1']!.closeness, 17 / 24, 1e-9, 'P5 n1 harmonic');
  assertClose(res.byNodeId['n2']!.closeness, 0.75, 1e-9, 'P5 n2 harmonic');
  assertClose(res.byNodeId['n3']!.closeness, 17 / 24, 1e-9, 'P5 n3 harmonic');
  assertClose(res.byNodeId['n4']!.closeness, 25 / 48, 1e-9, 'P5 n4 harmonic');

  // Exact eigenvector of P_5: x_k = sin(pi*k / 6) normalized => [1/(2*sqrt(3)), 1/2, 1/sqrt(3), 1/2, 1/(2*sqrt(3))]
  assertClose(res.byNodeId['n0']!.eigenvector, 1 / (2 * Math.sqrt(3)), 1e-6, 'P5 n0 eigen');
  assertClose(res.byNodeId['n1']!.eigenvector, 0.5, 1e-6, 'P5 n1 eigen');
  assertClose(res.byNodeId['n2']!.eigenvector, 1 / Math.sqrt(3), 1e-6, 'P5 n2 eigen');
  assertClose(res.byNodeId['n3']!.eigenvector, 0.5, 1e-6, 'P5 n3 eigen');
  assertClose(res.byNodeId['n4']!.eigenvector, 1 / (2 * Math.sqrt(3)), 1e-6, 'P5 n4 eigen');
});

test('Centrality: Cycle graphs C_4 (even/bipartite with multiple shortest paths) and C_5', () => {
  const c4 = computeGraphCentrality({
    nodes: ['a', 'b', 'c', 'd'],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
      { source: 'c', target: 'd' },
      { source: 'd', target: 'a' },
    ],
  });
  assert.equal(c4.eigenvectorConverged, true);
  for (const id of ['a', 'b', 'c', 'd']) {
    const m = c4.byNodeId[id]!;
    // Degree: 2/3
    // Betweenness: 0.5 / C(3,2) = 0.5 / 3 = 1/6
    // Harmonic closeness: (1 + 1 + 1/2) / 3 = 5/6
    // Eigenvector (2-regular): 1/sqrt(4) = 0.5
    assertClose(m.degree, 2 / 3, 1e-9, `C4 ${id} deg`);
    assertClose(m.betweenness, 1 / 6, 1e-9, `C4 ${id} betw`);
    assertClose(m.closeness, 5 / 6, 1e-9, `C4 ${id} harmonic`);
    assertClose(m.eigenvector, 0.5, 1e-6, `C4 ${id} eigen`);
  }

  const c5 = computeGraphCentrality({
    nodes: ['0', '1', '2', '3', '4'],
    edges: [
      { source: '0', target: '1' },
      { source: '1', target: '2' },
      { source: '2', target: '3' },
      { source: '3', target: '4' },
      { source: '4', target: '0' },
    ],
  });
  assert.equal(c5.eigenvectorConverged, true);
  for (const id of ['0', '1', '2', '3', '4']) {
    const m = c5.byNodeId[id]!;
    // Degree: 2/4 = 0.5
    // Betweenness: 1 / 6
    // Harmonic closeness: (1 + 1 + 1/2 + 1/2) / 4 = 0.75
    // Eigenvector: 1/sqrt(5)
    assertClose(m.degree, 0.5, 1e-9, `C5 ${id} deg`);
    assertClose(m.betweenness, 1 / 6, 1e-9, `C5 ${id} betw`);
    assertClose(m.closeness, 0.75, 1e-9, `C5 ${id} harmonic`);
    assertClose(m.eigenvector, 1 / Math.sqrt(5), 1e-6, `C5 ${id} eigen`);
  }
});

test('Centrality: Disconnected graph + isolated indifferent nodes produce zero NaN/Infinity and exact values', () => {
  // Component 1: Triangle (a-b-c-a, spectral radius = 2)
  // Component 2: Single edge (d-e, spectral radius = 1)
  // Component 3 & 4: Isolated indifferent nodes (indiff1, indiff2)
  // Total n = 7
  const res = computeGraphCentrality({
    nodes: ['a', 'b', 'c', 'd', 'e', 'indiff1', 'indiff2'],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
      { source: 'c', target: 'a' },
      { source: 'd', target: 'e' },
    ],
  });

  assert.equal(res.nodeCount, 7);
  assert.equal(res.edgeCount, 4);
  assert.equal(res.connectedComponents, 4);
  assert.equal(res.eigenvectorConverged, true);

  for (const id of ['a', 'b', 'c']) {
    const m = res.byNodeId[id]!;
    assertClose(m.degree, 2 / 6, 1e-9, `disc ${id} deg`);
    assertClose(m.betweenness, 0, 1e-9, `disc ${id} betw`);
    // Reachable: 2 neighbors at distance 1, 4 unreachable => harmonic = 2/6 = 1/3
    assertClose(m.closeness, 2 / 6, 1e-9, `disc ${id} harmonic`);
    // WF closeness: (2/6) * (2/2) = 1/3
    assertClose(m.wassermanFaustCloseness, 1 / 3, 1e-9, `disc ${id} WF`);
    // Dominant component K3 has lambda=2 > 1 => each triangle node = 1/sqrt(3)
    assertClose(m.eigenvector, 1 / Math.sqrt(3), 1e-6, `disc ${id} eigen`);
  }

  for (const id of ['d', 'e']) {
    const m = res.byNodeId[id]!;
    assertClose(m.degree, 1 / 6, 1e-9, `disc ${id} deg`);
    assertClose(m.betweenness, 0, 1e-9, `disc ${id} betw`);
    assertClose(m.closeness, 1 / 6, 1e-9, `disc ${id} harmonic`);
    assertClose(m.wassermanFaustCloseness, 1 / 6, 1e-9, `disc ${id} WF`);
    assertClose(m.eigenvector, 0, 1e-6, `disc ${id} eigen (subdominant component)`);
  }

  for (const id of ['indiff1', 'indiff2']) {
    const m = res.byNodeId[id]!;
    assert.equal(m.rawDegree, 0);
    assertClose(m.degree, 0, 1e-12, `indiff ${id} deg`);
    assertClose(m.betweenness, 0, 1e-12, `indiff ${id} betw`);
    assertClose(m.closeness, 0, 1e-12, `indiff ${id} harmonic`);
    assertClose(m.wassermanFaustCloseness, 0, 1e-12, `indiff ${id} WF`);
    assertClose(m.eigenvector, 0, 1e-12, `indiff ${id} eigen`);
  }
});

test('Centrality & Perspective: Multi-system polycule graph (expanded members + indifference hiding + dual-polarity rings)', () => {
  const now = Date.now();
  const entities: RelEntity[] = [
    {
      id: 'sys_self',
      kind: 'system',
      name: 'Self System',
      affinityLevel: 0,
      pronouns: 'we/us',
      description: null,
      notes: null,
      color: '#6366f1',
      avatarUrl: null,
      isSelf: true,
      didSyncEnabled: true,
      enclosedLayerId: 'layer_self',
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    {
      id: 'sys_star',
      kind: 'system',
      name: 'Star System',
      affinityLevel: 1,
      pronouns: 'they/them',
      description: null,
      notes: null,
      color: '#ec4899',
      avatarUrl: null,
      isSelf: false,
      didSyncEnabled: false,
      enclosedLayerId: 'layer_star',
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    {
      id: 'per_rival',
      kind: 'person',
      name: 'Rival',
      affinityLevel: -1,
      pronouns: 'he/him',
      description: null,
      notes: null,
      color: '#f43f5e',
      avatarUrl: null,
      isSelf: false,
      didSyncEnabled: false,
      enclosedLayerId: null,
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    {
      id: 'per_meta',
      kind: 'person',
      name: 'Metamour',
      affinityLevel: null, // Indifferent to Self!
      pronouns: 'she/her',
      description: null,
      notes: null,
      color: '#64748b',
      avatarUrl: null,
      isSelf: false,
      didSyncEnabled: false,
      enclosedLayerId: null,
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
  ];

  const members: RelSystemMember[] = [
    {
      id: 'm_a1',
      systemEntityId: 'sys_self',
      name: 'Astra',
      affinityLevel: 0,
      pronouns: null,
      role: 'Host',
      description: null,
      notes: null,
      color: '#38bdf8',
      avatarUrl: null,
      didMemberId: 'did_1',
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    {
      id: 'm_a2',
      systemEntityId: 'sys_self',
      name: 'Vesper',
      affinityLevel: 0,
      pronouns: null,
      role: 'Protector',
      description: null,
      notes: null,
      color: '#818cf8',
      avatarUrl: null,
      didMemberId: 'did_2',
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    {
      id: 'm_b1',
      systemEntityId: 'sys_star',
      name: 'Lyra',
      affinityLevel: 1,
      pronouns: null,
      role: null,
      description: null,
      notes: null,
      color: '#f472b6',
      avatarUrl: null,
      didMemberId: null,
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
  ];

  const edges: RelEdge[] = [
    // Per-member polycule bond: Astra (Self) <-> Lyra (Star)
    {
      id: 'e_astra_lyra',
      sourceEntityId: 'sys_self',
      sourceMemberId: 'm_a1',
      targetEntityId: 'sys_star',
      targetMemberId: 'm_b1',
      relationshipType: 'partner',
      label: 'Partner',
      status: 'active',
      tags: ['polycule'],
      notes: null,
      directed: false,
      sourceToTargetAffinity: 1,
      targetToSourceAffinity: 1,
      color: null,
      weight: 1,
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
    // Lyra (Star) <-> Metamour (who is indifferent to Self, but +1 to Star!)
    {
      id: 'e_lyra_meta',
      sourceEntityId: 'sys_star',
      sourceMemberId: 'm_b1',
      targetEntityId: 'per_meta',
      targetMemberId: null,
      relationshipType: 'nesting',
      label: 'Nesting',
      status: 'active',
      tags: [],
      notes: null,
      directed: false,
      sourceToTargetAffinity: 1,
      targetToSourceAffinity: 1,
      color: null,
      weight: 1,
      metadata: {},
      createdAtMs: now,
      updatedAtMs: now,
    },
  ];

  // 1. Dual-polarity rings check: +1 (Star System) and -1 (Rival) MUST share ring 1; Metamour on outer ring 2
  const rings = buildDualPolarityRings(entities);
  assert.equal(rings.selfEntities.length, 1);
  assert.equal(rings.selfEntities[0]!.id, 'sys_self');
  assert.equal(rings.maxAffinityRing, 1);
  assert.equal(rings.indifferentRingIndex, 2);
  const ring1 = rings.rings.find((r) => r.ringIndex === 1)!;
  assert.deepEqual(
    ring1.entities.map((e) => e.id).sort(),
    ['per_rival', 'sys_star'],
  );
  const outerRing = rings.rings.find((r) => r.isIndifferentRing)!;
  assert.equal(outerRing.ringIndex, 2);
  assert.deepEqual(outerRing.entities.map((e) => e.id), ['per_meta']);

  // 2. Social Network from Self perspective with both systems expanded, hideIndifferent=false
  const netVisible = buildVisibleNetworkGraph({
    entities,
    members,
    edges,
    memberships: [],
    perspectiveEntityId: 'sys_self',
    hideIndifferent: false,
    onlyGroupId: null,
    expandedSystemIds: new Set(['sys_self', 'sys_star']),
  });

  // Metamour is indifferent to Self => NO direct edge between Self and Metamour
  assert.ok(netVisible.indifferentEntityIds.has('per_meta'));
  assert.equal(
    netVisible.visibleEdges.some(
      (e) =>
        (e.sourceEntityId === 'sys_self' && e.targetEntityId === 'per_meta') ||
        (e.targetEntityId === 'sys_self' && e.sourceEntityId === 'per_meta'),
    ),
    false,
  );
  // Lyra bridges Astra and Metamour in the expanded member graph!
  const cent = computeGraphCentrality(netVisible.centralityInput);
  assert.ok(cent.byNodeId['m_b1']!.betweenness > 0, 'Lyra should have positive Brandes betweenness');
  assert.equal(cent.byNodeId['m_a1']!.rawDegree, 1);
  assert.equal(cent.byNodeId['m_b1']!.rawDegree, 2);

  // 3. Toggle hideIndifferent=true => Metamour disappears completely from visible graph & centrality
  const netHidden = buildVisibleNetworkGraph({
    entities,
    members,
    edges,
    memberships: [],
    perspectiveEntityId: 'sys_self',
    hideIndifferent: true,
    onlyGroupId: null,
    expandedSystemIds: new Set(['sys_self', 'sys_star']),
  });
  assert.equal(netHidden.visibleEntities.some((e) => e.id === 'per_meta'), false);
  const centHidden = computeGraphCentrality(netHidden.centralityInput);
  assert.equal(centHidden.byNodeId['per_meta'], undefined);
  assertClose(centHidden.byNodeId['m_b1']!.betweenness, 0, 1e-9, 'Lyra betweenness after hiding metamour');

  // 4. Switch perspective to Star System => Metamour is +1 (NOT indifferent!), Rival is indifferent!
  const starPerspective = buildVisibleNetworkGraph({
    entities,
    members,
    edges,
    memberships: [],
    perspectiveEntityId: 'sys_star',
    hideIndifferent: true,
    onlyGroupId: null,
    expandedSystemIds: new Set(['sys_self', 'sys_star']),
  });
  assert.equal(starPerspective.affinityByEntityId['per_meta'], 1);
  assert.equal(starPerspective.affinityByEntityId['per_rival'], null);
  assert.equal(starPerspective.visibleEntities.some((e) => e.id === 'per_meta'), true);
  assert.equal(starPerspective.visibleEntities.some((e) => e.id === 'per_rival'), false);
});

test('Centrality: Edge cases (empty, single node, edgeless, duplicate edges, self-loops)', () => {
  const empty = computeGraphCentrality({ nodes: [], edges: [] });
  assert.equal(empty.nodeCount, 0);
  assert.equal(empty.edgeCount, 0);
  assert.equal(empty.connectedComponents, 0);

  const single = computeGraphCentrality({
    nodes: ['solo'],
    edges: [{ source: 'solo', target: 'solo' }],
  });
  assert.equal(single.nodeCount, 1);
  assert.equal(single.edgeCount, 0);
  assertClose(single.byNodeId['solo']!.degree, 0, 1e-12);
  assertClose(single.byNodeId['solo']!.betweenness, 0, 1e-12);
  assertClose(single.byNodeId['solo']!.closeness, 0, 1e-12);
  assertClose(single.byNodeId['solo']!.eigenvector, 0, 1e-12);

  const dup = computeGraphCentrality({
    nodes: ['x', 'y', 'x'],
    edges: [
      { source: 'x', target: 'y' },
      { source: 'y', target: 'x' },
      { source: 'x', target: 'x' },
      { source: 'x', target: 'missing' },
    ],
  });
  assert.equal(dup.nodeCount, 2);
  assert.equal(dup.edgeCount, 1);
  assertClose(dup.byNodeId['x']!.degree, 1.0, 1e-9);
  assertClose(dup.byNodeId['x']!.closeness, 1.0, 1e-9);
  assertClose(dup.byNodeId['x']!.eigenvector, 1 / Math.SQRT2, 1e-6);
});
