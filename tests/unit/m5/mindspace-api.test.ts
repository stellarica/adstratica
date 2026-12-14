import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  buildTexDocument,
  detectForbiddenTexPrimitive,
} from '../../../apps/server/dist/modules/mindspace/latex.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m5-api-'));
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
      password: 'SuperSecurePassword!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  return { tmp, ctx, token };
}

test('Mind Space M5 API: auth guard, 6-level nesting, cycle rejection, cross-layer links, ghosts, drawings, z-notes & cascade delete', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. Auth guard + health
    const unauthLayers = await ctx.app.inject({ method: 'GET', url: '/api/v1/mindspace/layers' });
    assert.equal(unauthLayers.statusCode, 401);

    const health = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/mindspace/health',
      headers: authHeader,
    });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().ok, true);
    assert.equal(health.json().module, 'mindspace');

    // 2. 6-level nested layers + cyclic parent guard (409)
    const layers: Array<{ id: string; name: string }> = [];
    let parentLayerId: string | null = null;
    for (let i = 0; i < 6; i++) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/layers',
        headers: authHeader,
        payload: { name: `Layer-${i}`, parentLayerId, folder: `Research/Level${i}` },
      });
      assert.equal(res.statusCode, 201);
      const body = res.json();
      layers.push(body.layer);
      parentLayerId = body.id;
    }

    const cycleSelf = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/layers/${layers[0]!.id}`,
      headers: authHeader,
      payload: { parentLayerId: layers[0]!.id },
    });
    assert.equal(cycleSelf.statusCode, 409);

    const cycleDeep = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/layers/${layers[0]!.id}`,
      headers: authHeader,
      payload: { parentLayerId: layers[5]!.id },
    });
    assert.equal(cycleDeep.statusCode, 409);

    // 3. Nodes, extreme negative coords, ghost previews, invisible cross-layer links
    const childNodeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeader,
      payload: {
        layerId: layers[1]!.id,
        text: 'Deeper child preview text',
        x: 50,
        y: 60,
        displayMode: 'inline',
      },
    });
    assert.equal(childNodeRes.statusCode, 201);
    const childNode = childNodeRes.json().node;

    const parentNodeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeader,
      payload: {
        layerId: layers[0]!.id,
        text: 'Root node with child portal',
        x: -25000,
        y: 18500,
        childLayerId: layers[1]!.id,
        ghostPreview: true,
        displayMode: 'sticky',
      },
    });
    assert.equal(parentNodeRes.statusCode, 201);
    const parentNode = parentNodeRes.json().node;
    assert.equal(parentNode.x, -25000);
    assert.equal(parentNode.y, 18500);

    // Cross-layer link omitting layer IDs
    const linkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/links',
      headers: authHeader,
      payload: {
        sourceNodeId: parentNode.id,
        targetNodeId: childNode.id,
        invisible: true,
        shared: true,
        sharedEntity: 'Concept-Shared',
      },
    });
    assert.equal(linkRes.statusCode, 201);
    assert.equal(linkRes.json().link.isInvisible, true);
    assert.equal(linkRes.json().link.isShared, true);

    // 4. Drawings with tuple coordinates
    const drawRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/drawings',
      headers: authHeader,
      payload: {
        layerId: layers[0]!.id,
        color: '#38BDF8',
        width: 4,
        points: [
          [-25000, 18500],
          [-24850, 18620],
        ],
      },
    });
    assert.equal(drawRes.statusCode, 201);
    assert.equal(drawRes.json().drawing.points[0].x, -25000);

    // 5. Floating Z-notes & notes-on-notes stacking + bringToFront
    const z1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/notes',
      headers: authHeader,
      payload: {
        layerId: layers[0]!.id,
        targetType: 'node',
        targetId: parentNode.id,
        text: 'ZNote 1',
        x: 10,
        y: 10,
        zIndex: 10,
        visible: true,
      },
    });
    assert.equal(z1.statusCode, 201);
    const zn1 = z1.json().note;

    const z2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: layers[0]!.id,
        targetType: 'note',
        targetId: zn1.id,
        text: 'Nested Note on Note',
        x: 20,
        y: 20,
        zIndex: 10,
        visible: true,
      },
    });
    assert.equal(z2.statusCode, 201);
    const zn2 = z2.json().note;

    const frontRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/znotes/${zn1.id}`,
      headers: authHeader,
      payload: { bringToFront: true },
    });
    assert.equal(frontRes.statusCode, 200);
    assert.ok(frontRes.json().note.zIndex > zn2.zIndex);

    // Bundle contains breadcrumbs (6 items for L5), ghost preview, drawings, notes
    const bundle5 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${layers[5]!.id}`,
      headers: authHeader,
    });
    assert.equal(bundle5.statusCode, 200);
    assert.equal(bundle5.json().breadcrumbs.length, 6);

    const bundle0 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${layers[0]!.id}`,
      headers: authHeader,
    });
    assert.equal(bundle0.statusCode, 200);
    assert.equal(bundle0.json().ghostPreviews.length, 1);
    assert.ok(bundle0.json().ghostPreviews[0].previewText.includes('Deeper child preview text'));

    // 6. Dual-purpose POST /notes creates vault .md file + Mind Space node
    const vaultNoteRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/notes',
      headers: authHeader,
      payload: {
        path: 'notes/CopilotEntity.md',
        title: 'Copilot Entity',
        content: '# Copilot Entity\n\nCreated from M6 contract.',
        layerId: layers[0]!.id,
      },
    });
    assert.equal(vaultNoteRes.statusCode, 201);
    assert.ok(fs.existsSync(path.join(tmp.vaultDir, 'notes', 'CopilotEntity.md')));
    assert.equal(vaultNoteRes.json().node.file, 'notes/CopilotEntity.md');

    // 7. Node delete cascades edges, cross-layer links, z-notes & nested z-notes
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mindspace/nodes/${parentNode.id}`,
      headers: authHeader,
    });
    assert.equal(delRes.statusCode, 200);

    const notesAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/znotes?layerId=${layers[0]!.id}`,
      headers: authHeader,
    });
    assert.equal(notesAfter.json().notes.length, 0);

    const linksAfter = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/links?layerId=${layers[0]!.id}`,
      headers: authHeader,
    });
    assert.equal(linksAfter.json().links.length, 0);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space M5 API: JSON-Canvas 1.0 unknown fields (x-externalMeta, x-nodeTag) survive PATCH round-trip on disk', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    const canvasAbs = path.join(tmp.vaultDir, 'boards', 'external.canvas');
    fs.mkdirSync(path.dirname(canvasAbs), { recursive: true });
    fs.writeFileSync(
      canvasAbs,
      JSON.stringify(
        {
          'x-externalMeta': { foo: 1, tool: 'obsidian' },
          nodes: [
            {
              id: 'node-text-1',
              type: 'text',
              x: 10,
              y: 20,
              width: 240,
              height: 120,
              text: 'Original',
              'x-nodeTag': 'keep-me-123',
            },
          ],
          edges: [],
        },
        null,
        2,
      ),
      'utf8',
    );

    const syncRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/vault/sync',
      headers: authHeader,
    });
    assert.equal(syncRes.statusCode, 200);

    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/mindspace/nodes/node-text-1',
      headers: authHeader,
      payload: {
        canvasPath: 'boards/external.canvas',
        x: 240,
        y: 180,
      },
    });
    assert.equal(patchRes.statusCode, 200);

    const onDisk = JSON.parse(fs.readFileSync(canvasAbs, 'utf8')) as {
      'x-externalMeta'?: unknown;
      nodes: Array<Record<string, unknown>>;
    };
    assert.deepEqual(onDisk['x-externalMeta'], { foo: 1, tool: 'obsidian' });
    assert.equal(onDisk.nodes[0]?.x, 240);
    assert.equal(onDisk.nodes[0]?.y, 180);
    assert.equal(onDisk.nodes[0]?.['x-nodeTag'], 'keep-me-123');

    // Edge CRUD + canvas persistence
    const lRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeader,
      payload: { name: 'Edge Layer' },
    });
    assert.equal(lRes.statusCode, 201);
    const layer = lRes.json().layer as { id: string; canvasRelPath: string };
    const nA = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: { layerId: layer.id, text: 'Edge Src' },
      })
    ).json().node;
    const nB = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: { layerId: layer.id, text: 'Edge Dst' },
      })
    ).json().node;

    const eRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/edges',
      headers: authHeader,
      payload: { layerId: layer.id, fromNode: nA.id, toNode: nB.id, label: 'relates' },
    });
    assert.equal(eRes.statusCode, 201);
    const edgeId = eRes.json().id as string;

    const ePatch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/edges/${edgeId}`,
      headers: authHeader,
      payload: { label: 'updated-rel' },
    });
    assert.equal(ePatch.statusCode, 200);
    assert.equal(ePatch.json().edge.label, 'updated-rel');

    const layerCanvas = JSON.parse(
      fs.readFileSync(path.join(tmp.vaultDir, layer.canvasRelPath), 'utf8'),
    ) as { edges: Array<{ id: string; label?: string }> };
    assert.equal(layerCanvas.edges.find((e) => e.id === edgeId)?.label, 'updated-rel');

    const eDel = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mindspace/edges/${edgeId}`,
      headers: authHeader,
    });
    assert.equal(eDel.statusCode, 200);

    const lDel = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mindspace/layers/${layer.id}`,
      headers: authHeader,
    });
    assert.equal(lDel.statusCode, 200);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space M5 API: validation & conflict guards return 400/409 instead of 500', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. PATCH /nodes/:id canvasPath traversal / absolute / non-.canvas -> 400
    for (const badCanvasPath of ['../../etc/passwd', '/etc/passwd', 'foo.md']) {
      const res = await ctx.app.inject({
        method: 'PATCH',
        url: '/api/v1/mindspace/nodes/nonexistent',
        headers: authHeader,
        payload: { canvasPath: badCanvasPath },
      });
      assert.equal(res.statusCode, 400, `Expected 400 for canvasPath=${badCanvasPath}, got ${res.statusCode}`);
      assert.equal(res.json().code, 'INVALID_CANVAS_PATH');
    }

    // 2. Duplicate explicit id -> 409 across /layers, /nodes, /edges, /drawings, /znotes, /notes
    const l1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeader,
      payload: { id: 'dup_layer_1', name: 'Layer One' },
    });
    assert.equal(l1.statusCode, 201);
    const lDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeader,
      payload: { id: 'dup_layer_1', name: 'Layer Duplicate' },
    });
    assert.equal(lDup.statusCode, 409);
    assert.equal(lDup.json().code, 'ALREADY_EXISTS');

    const n1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeader,
      payload: { id: 'dup_node_1', layerId: 'dup_layer_1', text: 'Node 1' },
    });
    assert.equal(n1.statusCode, 201);
    const nDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeader,
      payload: { id: 'dup_node_1', layerId: 'dup_layer_1', text: 'Node Dup' },
    });
    assert.equal(nDup.statusCode, 409);
    assert.equal(nDup.json().code, 'ALREADY_EXISTS');

    const n2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeader,
      payload: { id: 'dup_node_2', layerId: 'dup_layer_1', text: 'Node 2' },
    });
    assert.equal(n2.statusCode, 201);

    const e1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/edges',
      headers: authHeader,
      payload: { id: 'dup_edge_1', layerId: 'dup_layer_1', fromNode: 'dup_node_1', toNode: 'dup_node_2' },
    });
    assert.equal(e1.statusCode, 201);
    const eDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/edges',
      headers: authHeader,
      payload: { id: 'dup_edge_1', layerId: 'dup_layer_1', fromNode: 'dup_node_1', toNode: 'dup_node_2' },
    });
    assert.equal(eDup.statusCode, 409);
    assert.equal(eDup.json().code, 'ALREADY_EXISTS');

    const d1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/drawings',
      headers: authHeader,
      payload: { id: 'dup_draw_1', layerId: 'dup_layer_1', points: [[0, 0], [10, 10]] },
    });
    assert.equal(d1.statusCode, 201);
    const dDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/drawings',
      headers: authHeader,
      payload: { id: 'dup_draw_1', layerId: 'dup_layer_1', points: [[0, 0], [20, 20]] },
    });
    assert.equal(dDup.statusCode, 409);
    assert.equal(dDup.json().code, 'ALREADY_EXISTS');

    const z1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: { id: 'dup_znote_1', layerId: 'dup_layer_1', targetId: 'dup_node_1', text: 'Note 1' },
    });
    assert.equal(z1.statusCode, 201);
    const zDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: { id: 'dup_znote_1', layerId: 'dup_layer_1', targetId: 'dup_node_1', text: 'Note Dup' },
    });
    assert.equal(zDup.statusCode, 409);
    assert.equal(zDup.json().code, 'ALREADY_EXISTS');

    const nNoteDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/notes',
      headers: authHeader,
      payload: {
        id: 'dup_znote_1',
        layerId: 'dup_layer_1',
        targetId: 'dup_node_1',
        text: 'Note Dup via /notes',
      },
    });
    assert.equal(nNoteDup.statusCode, 409);
    assert.equal(nNoteDup.json().code, 'ALREADY_EXISTS');

    // 3. Repeated query params -> 400 VALIDATION_ERROR instead of 500
    for (const url of [
      '/api/v1/mindspace/nodes?layerId=a&layerId=b',
      '/api/v1/mindspace/edges?layerId=a&layerId=b',
      '/api/v1/mindspace/links?layerId=a&layerId=b',
      '/api/v1/mindspace/links?nodeId=a&nodeId=b',
      '/api/v1/mindspace/drawings?layerId=a&layerId=b',
      '/api/v1/mindspace/znotes?layerId=a&layerId=b',
      '/api/v1/mindspace/notes?layerId=a&layerId=b',
    ]) {
      const qRes = await ctx.app.inject({
        method: 'GET',
        url,
        headers: authHeader,
      });
      assert.equal(qRes.statusCode, 400, `Expected 400 for ${url}, got ${qRes.statusCode}`);
      assert.equal(qRes.json().code, 'VALIDATION_ERROR');
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space M5 LaTeX Guard: 4-layer allowlist, balanced parser, comment stripping & includeonly extraction', async () => {
  // Disallowed packages & structural invariants
  const badPkgErr = detectForbiddenTexPrimitive('\\usepackage{nonexistent_fake_pkg_xyz}\nHello');
  assert.ok(badPkgErr && badPkgErr.includes('nonexistent_fake_pkg_xyz'));

  for (const dangerous of [
    '\\usepackage{etoolbox}\\csuse{directlua}{tex.print(1)}',
    '\\usepackage{tcolorbox}\\csuse{@@input}{/etc/passwd}',
    '\\usepackage{verbatimbox}\\verbfilebox{/etc/passwd}',
    '\\usepackage{sverb}\\verbinput{/etc/passwd}',
    '\\usepackage{navigator}\\embeddedfile{pw}{/etc/passwd}',
    '\\usepackage{showexpl}\\LTXinputExample{/etc/hostname}',
    '\\usepackage{pgfplots}\\addplot table {/etc/passwd};',
    '\\usepackage{pgfplots}\\plot file {/etc/passwd};',
    '\\usepackage{incgraph}\\incgraph{/etc/passwd}',
    '\\usepackage{pdfoverlay}\\pdfoverlaySetPDF{/etc/passwd}',
    '\\usepackage{biblatex}\\addbibresource{/etc/passwd}',
    '\\usepackage{newfile}\\openinputfile{/etc/passwd}{\\f}',
    '\\usepackage{subfiles}\\subfileinclude{/etc/passwd}',
    '\\usepackage{graphicx}\\includegraphics[alt={a[b[c]]}]{/etc/passwd}',
    '\\usepackage{graphicx}\\def\\p{/etc/passwd}\\includegraphics{\\p}',
    '\\usepackage{graphicx}\\let\\ig\\includegraphics\\ig{/etc/passwd}',
    '\\usepackage{graphicx}\\graphicspath{{/etc/}}\\includegraphics{passwd}',
    '\\usepackage{/etc/passwd}',
    '\\documentclass{/etc/passwd}',
    '\\makeatletter\\let\\x\\@@input',
    '\\direct%\nlua{tex.print(1)}',
    '\\begin{tcolorbox}[tempfile=/etc/passwd]\\tcbusetemp\\end{tcolorbox}',
    '\\usepackage[minted]{tcolorbox}',
    '\\usepackage[most]{tcolorbox}',
    '\\usetikzlibrary{external}',
    '\\tcbuselibrary{minted}',
  ]) {
    assert.ok(
      detectForbiddenTexPrimitive(dangerous) !== null,
      `Expected detectForbiddenTexPrimitive to reject: ${dangerous}`,
    );
  }

  // Legitimate constructs pass
  for (const safe of [
    '\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,amssymb,mathtools}\n$x^2 + y^{2^3}$',
    '\\usepackage{tcolorbox}\n\\begin{tcolorbox}Hello library/framework\\end{tcolorbox}',
    '\\usepackage{graphicx}\n\\includegraphics[width=2cm]{example-image-a}',
    '\\usepackage{pgfplots}\n\\begin{tikzpicture}\\begin{axis}\\addplot {x^2};\\end{axis}\\end{tikzpicture}',
    '\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta}\n\\begin{tikzpicture}\\draw[->](0,0)--(1,0);\\end{tikzpicture}',
  ]) {
    assert.equal(
      detectForbiddenTexPrimitive(safe),
      null,
      `Expected detectForbiddenTexPrimitive to allow: ${safe}`,
    );
  }

  // includeonly extracted before \begin{document}
  const doc = buildTexDocument('', '\\includeonly{chap1}\nBody text');
  const beginDocIdx = doc.indexOf('\\begin{document}');
  const includeOnlyIdx = doc.indexOf('\\includeonly{chap1}');
  assert.ok(includeOnlyIdx !== -1 && includeOnlyIdx < beginDocIdx);
});
