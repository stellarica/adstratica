import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  PublicSharePayloadDto,
  PublishedShareRecord,
} from '@adstratica/shared';
import {
  ADSTRATICA_DIAGRAM_FENCE,
  createDiagramNodeFromStencil,
  createEmptyDiagramDoc,
} from '../../../packages/shared/dist/index.js';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  computeManimCacheKey,
  ManimDiskCache,
} from '../../../apps/server/dist/modules/mindspace/manim.js';
import { MindspaceService } from '../../../apps/server/dist/modules/mindspace/service.js';
import { placeCalendarNodeOnLayer } from '../../../apps/server/dist/modules/mindspace/calendarBridge.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeTempEnv(prefix = 'adstratica-m8-pub-') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    base,
    dataDir: path.join(base, 'data'),
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function setupOwner(app: Awaited<ReturnType<typeof buildServer>>['app']) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      username: 'owner',
      displayName: 'Owner',
      password: 'correct-horse-battery-staple',
    },
  });
  assert.equal(res.statusCode, 201);
  return (res.json() as { token: string }).token;
}

test('Publishing & Sharing: auth gates, sanitization, zero private leaks, Manim/Diagram/Calendar rendering, and isolated RateLimiter', async (t) => {
  const env = makeTempEnv();
  const prevVenv = process.env.ADSTRATICA_MANIM_VENV;
  // Point Manim venv to a non-existent path so any accidental bwrap/venv call would fail
  process.env.ADSTRATICA_MANIM_VENV = path.join(env.base, 'nonexistent-venv');

  const ctx = await buildServer({
    dataDir: env.dataDir,
    dbPath: path.join(env.dataDir, 'adstratica.db'),
    vaultDir: env.vaultDir,
    ttrpgDir: env.ttrpgDir,
    enableWatcher: false,
  });

  t.after(async () => {
    if (prevVenv === undefined) delete process.env.ADSTRATICA_MANIM_VENV;
    else process.env.ADSTRATICA_MANIM_VENV = prevVenv;
    await ctx.app.close();
    env.cleanup();
  });

  const token = await setupOwner(ctx.app);
  const authHeaders = { authorization: `Bearer ${token}` };

  // 1. Owner publishing routes require auth
  const unauthList = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/publishing/shares',
  });
  assert.equal(unauthList.statusCode, 401);

  const healthRes = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/publishing/health',
    headers: authHeaders,
  });
  assert.equal(healthRes.statusCode, 200);
  assert.equal((healthRes.json() as { ok: boolean }).ok, true);

  // 2. Seed private Finance deadline, Mind Space layers, Calendar Card, IT Diagram, Manim Poster Cache, Z-notes, Cross-layer links
  const ms = new MindspaceService(ctx.db, ctx.vaultService);
  const layerA = await ms.createLayer({ name: 'Public Architecture Layer', folderPath: 'arch' });
  const layerB = await ms.createLayer({ name: 'Published Companion Layer', folderPath: 'comp' });
  const layerPrivate = await ms.createLayer({ name: 'Secret Private Layer', folderPath: 'secret' });

  // Unlinked private vault note that must never leak
  await ctx.vaultService.upsertNote(
    'secrets/private-diary.md',
    '# TOP SECRET DIARY\n\nSECRET_CANARY_UNLINKED_NOTE',
  );

  // Attached vault note on Layer A with XSS + SSRF + fenced diagram + fenced manim
  const fencedDiagramDoc = createEmptyDiagramDoc({ title: 'Fenced Network Topology' });
  const dNode1 = createDiagramNodeFromStencil('api-gateway', 40, 40, 'gw1');
  const dNode2 = createDiagramNodeFromStencil('database', 280, 40, 'db1');
  fencedDiagramDoc.nodes.push(dNode1, dNode2);
  fencedDiagramDoc.connectors.push({
    id: 'conn_1',
    fromNodeId: 'gw1',
    fromPort: 'right',
    toNodeId: 'db1',
    toPort: 'left',
    routing: 'orthogonal',
    endArrow: 'arrow',
    label: 'TLS',
  });

  const fencedManimCode = [
    'from manim import *',
    'class WaveDemo(Scene):',
    '    def construct(self):',
    '        self.wait(0.1)',
  ].join('\n');
  const fencedManimCacheKey = computeManimCacheKey(fencedManimCode, 'WaveDemo', 'ql', 'mp4');
  const fencedManimHash = crypto.createHash('sha256').update(fencedManimCode, 'utf8').digest('hex');

  const nodeManimCode = [
    'from manim import *',
    'class NodeCircle(Scene):',
    '    def construct(self):',
    '        self.wait(0.2)',
  ].join('\n');
  const nodeManimCacheKey = computeManimCacheKey(nodeManimCode, 'NodeCircle', 'ql', 'mp4');
  const nodeManimHash = crypto.createHash('sha256').update(nodeManimCode, 'utf8').digest('hex');

  // Pre-populate ManimDiskCache with valid poster PNGs without calling bwrap
  const cache = new ManimDiskCache(env.dataDir);
  const tmpMediaDir = path.join(env.base, 'fake-media');
  fs.mkdirSync(tmpMediaDir, { recursive: true });
  const fakeMp4 = path.join(tmpMediaDir, 'dummy.mp4');
  const fakePoster = path.join(tmpMediaDir, 'poster.png');
  fs.writeFileSync(fakeMp4, Buffer.from('fake-mp4-bytes'));
  fs.writeFileSync(fakePoster, TINY_PNG);

  cache.put({
    cacheKey: fencedManimCacheKey,
    codeHash: fencedManimHash,
    sceneName: 'WaveDemo',
    quality: 'ql',
    format: 'mp4',
    sourceMediaPath: fakeMp4,
    sourcePosterPath: fakePoster,
  });
  cache.put({
    cacheKey: nodeManimCacheKey,
    codeHash: nodeManimHash,
    sceneName: 'NodeCircle',
    quality: 'ql',
    format: 'mp4',
    sourceMediaPath: fakeMp4,
    sourcePosterPath: fakePoster,
  });

  const attachedMd = [
    '---',
    'title: "FRONTMATTER_CANARY"',
    'type: "Location"',
    '---',
    '',
    '# Public Overview',
    '',
    'Safe **bold** text and $E = mc^2$.',
    '',
    '<script>alert("xss1")</script>',
    '<iframe src="https://evil.example/frame"></iframe>',
    '<img src="http://169.254.169.254/latest/meta-data" onerror="alert(2)">',
    '<img src="file:///etc/passwd" alt="ssrf">',
    '<svg onload="alert(3)"><circle cx="10" cy="10" r="5" onclick="alert(4)"/></svg>',
    '<a href="javascript:alert(5)">Bad Link</a>',
    '<a href="https://adstratica.example/docs">Docs</a>',
    '',
    `\`\`\`${ADSTRATICA_DIAGRAM_FENCE}`,
    JSON.stringify(fencedDiagramDoc, null, 2),
    '\`\`\`',
    '',
    '```manim',
    fencedManimCode,
    '```',
  ].join('\n');

  await ctx.vaultService.upsertNote('arch/public-overview.md', attachedMd);
  const noteNode = await ms.createNode({
    layerId: layerA.id,
    type: 'file',
    file: 'arch/public-overview.md',
    label: 'Overview Note',
    displayMode: 'inline',
    x: 50,
    y: 50,
    width: 420,
    height: 300,
    linkedNoteId: 'secret_linked_node_id',
  });

  // Dedicated IT Diagram node
  const dedicatedDiagDoc = createEmptyDiagramDoc({ title: 'Dedicated Infra Diagram' });
  dedicatedDiagDoc.nodes.push(createDiagramNodeFromStencil('server', 20, 20, 'srv1'));
  const diagramNodeRes = await ms.createDiagramNode(layerA.id, {
    title: 'Dedicated Infra Diagram',
    doc: dedicatedDiagDoc,
    x: 520,
    y: 50,
  });

  // Dedicated Manim node (cached) + Unrendered Manim node (not in cache)
  const manimNode = await ms.createNode({
    layerId: layerA.id,
    type: 'text',
    label: 'Circle Scene',
    text: nodeManimCode,
    displayMode: 'inline',
    x: 50,
    y: 400,
    extra: {
      adstraticaKind: 'manim',
      manimCacheKey: nodeManimCacheKey,
      manimSceneName: 'NodeCircle',
      manimQuality: 'ql',
      manimFormat: 'mp4',
      secretInternalField: 'SHOULD_NOT_LEAK',
    },
  });

  const unrenderedManimNode = await ms.createNode({
    layerId: layerA.id,
    type: 'text',
    label: 'Unrendered Scene',
    text: 'class Unrendered(Scene):\n    def construct(self):\n        pass',
    displayMode: 'inline',
    x: 520,
    y: 400,
    extra: {
      adstraticaKind: 'manim',
      manimSceneName: 'Unrendered',
    },
  });

  // Create a real finance account so accountId is populated in DB and must be stripped publicly
  const acctRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/finance/accounts',
    headers: authHeaders,
    payload: { name: 'Secret Checking 999', type: 'checking', currency: 'CLP', balance: 500000 },
  });
  assert.equal(acctRes.statusCode, 201);
  const secretAccountId = (acctRes.json() as { account: { id: string } }).account.id;

  // Calendar Event card (Finance Deadline with sensitive amountClp & accountId that must be stripped)
  const calPlaced = await placeCalendarNodeOnLayer(ctx.db, ms, layerA.id, {
    createEvent: {
      sourceKind: 'finance_deadline',
      title: 'Cloud Hosting Renewal',
      startDateIso: '2026-12-31',
      amountClp: 199000,
      currency: 'CLP',
      accountId: secretAccountId,
      notes: 'Public calendar summary note',
    },
    x: 960,
    y: 50,
  });

  // Also a MiHogar Task calendar card (with homeId & syncState that must be stripped)
  const mihogarCalPlaced = await placeCalendarNodeOnLayer(ctx.db, ms, layerA.id, {
    createEvent: {
      sourceKind: 'mihogar_task',
      title: 'Verify Backups',
      dueDateIso: '2026-12-28',
      homeId: 'secret_home_777',
    },
    x: 960,
    y: 260,
  });

  // Edge & drawing
  await ms.createEdge({
    layerId: layerA.id,
    fromNode: noteNode.id,
    toNode: diagramNodeRes.node.id,
    label: 'architecture',
  });
  await ms.createDrawing({
    layerId: layerA.id,
    color: '#38BDF8',
    width: 3,
    points: [
      { x: 10, y: 10 },
      { x: 80, y: 80 },
    ],
  });

  // Visible & Hidden Z-notes
  const visibleZ = ms.createZNote({
    layerId: layerA.id,
    targetType: 'node',
    targetId: noteNode.id,
    text: 'Public addendum <script>alert("z")</script>',
    isVisible: true,
    zIndex: 12,
  });
  ms.createZNote({
    layerId: layerA.id,
    targetType: 'node',
    targetId: noteNode.id,
    text: 'HIDDEN_ZNOTE_SECRET_CANARY',
    isVisible: false,
    zIndex: 15,
  });

  // Cross-layer links:
  // (a) visible link to published layer B -> INCLUDED
  // (b) invisible link to published layer B -> EXCLUDED
  // (c) visible link to unpublished layerPrivate -> EXCLUDED
  const compNode = await ms.createNode({
    layerId: layerB.id,
    type: 'text',
    text: 'Companion node',
  });
  const secretNode = await ms.createNode({
    layerId: layerPrivate.id,
    type: 'text',
    text: 'SECRET_LAYER_NODE_CANARY',
  });

  const visibleLink = ms.createLink({
    sourceLayerId: layerA.id,
    sourceNodeId: noteNode.id,
    targetLayerId: layerB.id,
    targetNodeId: compNode.id,
    isInvisible: false,
    label: 'See Companion',
  });
  ms.createLink({
    sourceLayerId: layerA.id,
    sourceNodeId: noteNode.id,
    targetLayerId: layerB.id,
    targetNodeId: compNode.id,
    isInvisible: true,
    label: 'INVISIBLE_LINK_CANARY',
  });
  ms.createLink({
    sourceLayerId: layerA.id,
    sourceNodeId: noteNode.id,
    targetLayerId: layerPrivate.id,
    targetNodeId: secretNode.id,
    isInvisible: false,
    label: 'UNPUBLISHED_LINK_CANARY',
  });

  // 3. Publish Layer B and Layer A
  const shareBRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/publishing/shares',
    headers: authHeaders,
    payload: { layerId: layerB.id, title: 'Companion Share' },
  });
  assert.equal(shareBRes.statusCode, 201);
  const shareB = (shareBRes.json() as { share: PublishedShareRecord }).share;

  const shareARes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/publishing/shares',
    headers: authHeaders,
    payload: {
      layerId: layerA.id,
      title: 'Public Architecture Snapshot',
      description: 'Safe public snapshot',
      passphrase: 'share-secret-passphrase',
    },
  });
  assert.equal(shareARes.statusCode, 201);
  const shareA = (shareARes.json() as { share: PublishedShareRecord }).share;
  assert.ok(shareA.slug.length >= 22);
  assert.equal(shareA.requirePassphrase, true);
  assert.equal('passphraseHash' in shareA, false);

  // 4. Public endpoint requires passphrase and never leaks payload beforehand
  const noPassRes = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/public/shares/${shareA.slug}`,
  });
  assert.equal(noPassRes.statusCode, 401);
  assert.equal((noPassRes.json() as { code: string }).code, 'PASSPHRASE_REQUIRED');

  const wrongPassRes = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/public/shares/${shareA.slug}/unlock`,
    payload: { passphrase: 'wrong-passphrase' },
  });
  assert.equal(wrongPassRes.statusCode, 403);
  assert.equal((wrongPassRes.json() as { code: string }).code, 'INVALID_PASSPHRASE');

  // 5. Public mutations except /unlock must fail
  for (const method of ['PUT', 'PATCH', 'DELETE', 'POST'] as const) {
    const mutRes = await ctx.app.inject({
      method,
      url: `/api/v1/public/shares/${shareA.slug}`,
      payload: { title: 'hijack' },
    });
    assert.ok(mutRes.statusCode === 401 || mutRes.statusCode === 404);
  }

  // 6. Unlock with valid passphrase and verify complete sanitized payload
  const unlockRes = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/public/shares/${shareA.slug}/unlock`,
    payload: { passphrase: 'share-secret-passphrase' },
  });
  assert.equal(unlockRes.statusCode, 200);
  const pub = unlockRes.json() as PublicSharePayloadDto;
  const rawJson = JSON.stringify(pub);

  // Zero private field/object leaks
  assert.equal(rawJson.includes('SECRET_CANARY_UNLINKED_NOTE'), false);
  assert.equal(rawJson.includes('HIDDEN_ZNOTE_SECRET_CANARY'), false);
  assert.equal(rawJson.includes('INVISIBLE_LINK_CANARY'), false);
  assert.equal(rawJson.includes('UNPUBLISHED_LINK_CANARY'), false);
  assert.equal(rawJson.includes('SECRET_LAYER_NODE_CANARY'), false);
  assert.equal(rawJson.includes('SHOULD_NOT_LEAK'), false);
  assert.equal(rawJson.includes('secret_linked_node_id'), false);
  assert.equal(rawJson.includes(secretAccountId), false);
  assert.equal(rawJson.includes('secret_home_777'), false);
  assert.equal(rawJson.includes('PENDING_UPLOAD'), false);
  assert.equal(rawJson.includes('199000'), false);
  assert.equal(rawJson.includes('passphraseHash'), false);
  assert.equal(rawJson.includes('arch/public-overview.md'), false);

  for (const node of pub.nodes) {
    assert.equal('file' in node, false);
    assert.equal('linkedNoteId' in node, false);
    assert.equal('extra' in node, false);
  }

  // Sanitization assertions
  const pubNoteNode = pub.nodes.find((n) => n.id === noteNode.id)!;
  assert.ok(pubNoteNode);
  // YAML frontmatter is note metadata: stripped, not rendered as an <hr> + heading
  assert.equal(pubNoteNode.htmlContent.includes('FRONTMATTER_CANARY'), false);
  assert.equal(pubNoteNode.htmlContent.startsWith('<hr'), false);
  assert.ok(pubNoteNode.htmlContent.includes('Public Overview'));
  assert.equal(pubNoteNode.htmlContent.includes('<script'), false);
  assert.equal(pubNoteNode.htmlContent.includes('<iframe'), false);
  assert.equal(pubNoteNode.htmlContent.includes('onerror'), false);
  assert.equal(pubNoteNode.htmlContent.includes('onload'), false);
  assert.equal(pubNoteNode.htmlContent.includes('onclick'), false);
  assert.equal(pubNoteNode.htmlContent.includes('javascript:'), false);
  assert.equal(pubNoteNode.htmlContent.includes('file://'), false);
  assert.equal(pubNoteNode.htmlContent.includes('169.254.169.254'), false);
  assert.ok(pubNoteNode.htmlContent.includes('https://adstratica.example/docs'));
  // Fenced adstratica-diagram + fenced manim rendered inline cleanly
  assert.ok(pubNoteNode.htmlContent.includes('Fenced Network Topology'));
  assert.ok(pubNoteNode.htmlContent.includes('<svg'));
  assert.ok(pubNoteNode.htmlContent.includes(`data:image/png;base64,${TINY_PNG.toString('base64')}`));

  // Dedicated IT Diagram node
  const pubDiagNode = pub.nodes.find((n) => n.id === diagramNodeRes.node.id)!;
  assert.ok(pubDiagNode.diagramSvg?.includes('<svg'));
  assert.ok(pubDiagNode.diagramSvg?.includes('App Server'));

  // Dedicated Manim nodes (cached poster PNG vs unrendered null)
  const pubManimNode = pub.nodes.find((n) => n.id === manimNode.id)!;
  assert.equal(pubManimNode.manimSnapshot?.sceneName, 'NodeCircle');
  assert.equal(
    pubManimNode.manimSnapshot?.posterDataUrl,
    `data:image/png;base64,${TINY_PNG.toString('base64')}`,
  );
  const pubUnrenderedManim = pub.nodes.find((n) => n.id === unrenderedManimNode.id)!;
  assert.equal(pubUnrenderedManim.manimSnapshot?.posterDataUrl, null);

  // Calendar Event cards present without private fields
  const pubCalNode = pub.nodes.find((n) => n.id === calPlaced.node.id)!;
  assert.equal(pubCalNode.calendarCard?.title, 'Cloud Hosting Renewal');
  assert.equal(pubCalNode.calendarCard?.startDateIso, '2026-12-31');
  assert.equal('sourceId' in pubCalNode.calendarCard!, false);
  assert.equal('homeId' in pubCalNode.calendarCard!, false);
  assert.equal('accountId' in pubCalNode.calendarCard!, false);
  assert.equal('amountClp' in pubCalNode.calendarCard!, false);
  assert.equal('syncState' in pubCalNode.calendarCard!, false);
  assert.equal('currency' in pubCalNode.calendarCard!, false);

  const pubMihogarCalNode = pub.nodes.find((n) => n.id === mihogarCalPlaced.node.id)!;
  assert.equal(pubMihogarCalNode.calendarCard?.title, 'Verify Backups');
  assert.equal('sourceId' in pubMihogarCalNode.calendarCard!, false);
  assert.equal('homeId' in pubMihogarCalNode.calendarCard!, false);
  assert.equal('syncState' in pubMihogarCalNode.calendarCard!, false);

  // Visible Z-note only (sanitized)
  assert.equal(pub.zNotes.length, 1);
  assert.equal(pub.zNotes[0]!.id, visibleZ.id);
  assert.equal(pub.zNotes[0]!.htmlContent.includes('<script'), false);

  // Visible cross-layer link to published Layer B only
  assert.equal(pub.crossLayerLinks.length, 1);
  assert.equal(pub.crossLayerLinks[0]!.id, visibleLink.id);
  assert.equal(pub.crossLayerLinks[0]!.targetShareSlug, shareB.slug);
  assert.equal(pub.crossLayerLinks[0]!.targetNodeId, compNode.id);

  // 7. Layer globalNotesVisible === false & share allowFloatingNotes === false both suppress Z-notes
  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/publishing/shares/${shareA.id}`,
    headers: authHeaders,
    payload: { allowFloatingNotes: false, passphrase: null },
  });
  const noNotesRes = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/public/shares/${shareA.slug}`,
  });
  assert.equal(noNotesRes.statusCode, 200);
  assert.equal((noNotesRes.json() as PublicSharePayloadDto).zNotes.length, 0);

  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/publishing/shares/${shareA.id}`,
    headers: authHeaders,
    payload: { allowFloatingNotes: true, passphrase: 'share-secret-passphrase' },
  });
  ms.updateLayer(layerA.id, { globalNotesVisible: false });
  const layerHiddenNotesRes = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/public/shares/${shareA.slug}`,
    headers: { 'x-share-passphrase': 'share-secret-passphrase' },
  });
  assert.equal(layerHiddenNotesRes.statusCode, 200);
  assert.equal((layerHiddenNotesRes.json() as PublicSharePayloadDto).zNotes.length, 0);

  // 8. Dedicated RateLimiter isolation via CF-Connecting-IP (ip A locked out, ip B & owner login unaffected)
  for (let i = 0; i < 5; i++) {
    const failRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/public/shares/${shareA.slug}/unlock`,
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      payload: { passphrase: 'bad-guess' },
    });
    assert.equal(failRes.statusCode, 403);
  }
  const lockedOutIpA = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/public/shares/${shareA.slug}/unlock`,
    headers: { 'cf-connecting-ip': '203.0.113.10' },
    payload: { passphrase: 'share-secret-passphrase' },
  });
  assert.equal(lockedOutIpA.statusCode, 429);
  assert.equal((lockedOutIpA.json() as { code: string }).code, 'RATE_LIMITED');

  // Different CF-Connecting-IP is unaffected
  const okIpB = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/public/shares/${shareA.slug}/unlock`,
    headers: { 'cf-connecting-ip': '203.0.113.11' },
    payload: { passphrase: 'share-secret-passphrase' },
  });
  assert.equal(okIpB.statusCode, 200);

  // Owner login from IP A is NOT locked out because shareRateLimiter is isolated from auth rateLimiter
  const ownerLoginIpA = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'cf-connecting-ip': '203.0.113.10' },
    payload: {
      username: 'owner',
      password: 'correct-horse-battery-staple',
    },
  });
  assert.equal(ownerLoginIpA.statusCode, 200);

  // 9. Unpublish -> 404, Expiry -> 410, Delete -> 404
  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/publishing/shares/${shareA.id}`,
    headers: authHeaders,
    payload: { isPublished: false },
  });
  const unpubRes = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/public/shares/${shareA.slug}`,
  });
  assert.equal(unpubRes.statusCode, 404);

  await ctx.app.inject({
    method: 'PATCH',
    url: `/api/v1/publishing/shares/${shareA.id}`,
    headers: authHeaders,
    payload: { isPublished: true, expiresAtMs: Date.now() - 1000 },
  });
  const expiredRes = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/public/shares/${shareA.slug}`,
  });
  assert.equal(expiredRes.statusCode, 410);
  assert.equal((expiredRes.json() as { code: string }).code, 'SHARE_EXPIRED');

  const delRes = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/v1/publishing/shares/${shareA.id}`,
    headers: authHeaders,
  });
  assert.equal(delRes.statusCode, 200);
});
