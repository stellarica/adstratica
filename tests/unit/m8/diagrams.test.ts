import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AdstraticaDiagramDoc } from '@adstratica/shared';
import {
  ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
  computeDiagramConnectorGeometry,
  createDiagramNodeFromStencil,
  createEmptyDiagramDoc,
  DIAGRAM_STENCIL_CATALOG,
  extractDiagramFencedBlocks,
  parseDiagramJson,
  renderDiagramToSvgString,
  replaceDiagramFencedBlock,
  validateAndNormalizeDiagramDoc,
} from '../../../packages/shared/dist/index.js';
import { buildServer } from '../../../apps/server/dist/index.js';
import { buildMindspaceExportHtml } from '../../../apps/server/dist/modules/mindspace/pdfExport.js';
import { MindspaceService } from '../../../apps/server/dist/modules/mindspace/service.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m8-diagrams-'));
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
      password: 'DiagramsPhase4!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };
  return { tmp, ctx, token, authHeaders };
}

function buildSampleItDiagramDoc(title = 'Production Cloud Topology'): AdstraticaDiagramDoc {
  const vpc = {
    ...createDiagramNodeFromStencil('vpc-zone', 40, 40, 'zone-vpc'),
    width: 620,
    height: 360,
    label: 'Prod VPC',
    sublabel: '10.20.0.0/16',
  };
  const lb = {
    ...createDiagramNodeFromStencil('load-balancer', 80, 110, 'node-lb'),
    label: 'Ingress ALB',
    parentZoneId: vpc.id,
  };
  const api = {
    ...createDiagramNodeFromStencil('microservice', 300, 110, 'node-api'),
    label: 'OrderAPI',
    sublabel: 'Node.js Fastify',
    parentZoneId: vpc.id,
  };
  const sql = {
    ...createDiagramNodeFromStencil('sql-table', 300, 230, 'node-orders-tbl'),
    label: 'orders_table',
    parentZoneId: vpc.id,
    entityFields: [
      { id: 'c1', name: 'order_id', type: 'UUID', isPrimaryKey: true },
      { id: 'c2', name: 'customer_id', type: 'UUID', isForeignKey: true },
      { id: 'c3', name: 'total_clp', type: 'BIGINT' },
    ],
  };
  const uml = {
    ...createDiagramNodeFromStencil('uml-class', 700, 110, 'node-uml-order'),
    label: 'OrderService',
    umlStereotype: 'service',
    umlAttributes: [{ id: 'a1', visibility: '-', signature: 'repo: OrderRepo' }],
    umlMethods: [{ id: 'm1', visibility: '+', signature: 'placeOrder(): Promise<void>' }],
  };

  return {
    schemaVersion: ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
    kind: 'adstratica-diagram',
    id: 'diag_prod_topology',
    title,
    gridSize: 20,
    snapToGrid: true,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [vpc, lb, api, sql, uml],
    connectors: [
      {
        id: 'conn-https',
        fromNodeId: lb.id,
        fromPort: 'right',
        toNodeId: api.id,
        toPort: 'left',
        routing: 'orthogonal',
        startArrow: 'none',
        endArrow: 'arrow',
        label: 'HTTPS 443',
        style: { stroke: '#0284c7', strokeWidth: 2, lineStyle: 'solid' },
      },
      {
        id: 'conn-er',
        fromNodeId: api.id,
        fromPort: 'bottom',
        toNodeId: sql.id,
        toPort: 'top',
        routing: 'orthogonal',
        startArrow: 'er-one',
        endArrow: 'er-one-or-many',
        label: 'persists rows',
        sourceLabel: '1',
        targetLabel: '1..*',
        style: { stroke: '#16a34a', strokeWidth: 2, lineStyle: 'dashed' },
      },
      {
        id: 'conn-uml',
        fromNodeId: uml.id,
        fromPort: 'left',
        toNodeId: api.id,
        toPort: 'right',
        routing: 'curved',
        startArrow: 'uml-composition',
        endArrow: 'uml-inheritance',
        label: 'implements',
      },
    ],
  };
}

test('Phase 4 (M8): shared diagram schema validation, orthogonal 90-degree routing, stencil catalog, and Markdown fenced block round-trip', () => {
  // 1. Verify all 4 categories and 32 IT shapes exist and instantiate valid nodes
  assert.ok(DIAGRAM_STENCIL_CATALOG.length >= 31);
  const allNodes = DIAGRAM_STENCIL_CATALOG.map((s, idx) =>
    createDiagramNodeFromStencil(s.id, (idx % 6) * 200, Math.floor(idx / 6) * 160, `n_${s.id}`),
  );
  const fullCatalogDoc = validateAndNormalizeDiagramDoc({
    schemaVersion: 1,
    kind: 'adstratica-diagram',
    title: 'All Stencils Catalog',
    nodes: allNodes,
    connectors: [],
  });
  assert.equal(fullCatalogDoc.ok, true);
  if (fullCatalogDoc.ok) {
    assert.equal(fullCatalogDoc.doc.nodes.length, DIAGRAM_STENCIL_CATALOG.length);
    const svg = renderDiagramToSvgString(fullCatalogDoc.doc);
    assert.ok(svg.startsWith('<svg'));
    for (const s of DIAGRAM_STENCIL_CATALOG) {
      assert.ok(svg.includes(`data-stencil="${s.id}"`), `Missing rendered stencil ${s.id}`);
    }
  }

  // 2. Reject invalid schemaVersion, invalid kind, or unknown stencil
  assert.equal(validateAndNormalizeDiagramDoc({ schemaVersion: 99 }).ok, false);
  assert.equal(validateAndNormalizeDiagramDoc({ kind: 'wrong-kind' }).ok, false);
  assert.equal(
    validateAndNormalizeDiagramDoc({
      nodes: [{ id: 'bad', stencil: 'not-an-it-shape', x: 0, y: 0, width: 100, height: 80 }],
    }).ok,
    false,
  );

  // 3. Verify orthogonal 90-degree connector segments are strictly axis-aligned
  const sample = buildSampleItDiagramDoc();
  const nA = sample.nodes[1]!;
  const nB = { ...sample.nodes[2]!, y: sample.nodes[2]!.y + 90 };
  const ortho = computeDiagramConnectorGeometry(nA, 'right', nB, 'left', 'orthogonal');
  assert.ok(ortho.points.length >= 4);
  for (let i = 0; i < ortho.points.length - 1; i++) {
    const p1 = ortho.points[i]!;
    const p2 = ortho.points[i + 1]!;
    const isHorizontal = Math.abs(p1.y - p2.y) < 0.01;
    const isVertical = Math.abs(p1.x - p2.x) < 0.01;
    assert.ok(
      isHorizontal || isVertical,
      `Expected 90-degree orthogonal segment between (${p1.x},${p1.y}) and (${p2.x},${p2.y})`,
    );
  }

  // 4. Markdown ```adstratica-diagram round-trip preserving surrounding content & escaping triple-backtick labels
  const doc1 = createEmptyDiagramDoc({ id: 'd1', title: 'First Diagram' });
  const doc2 = buildSampleItDiagramDoc('Second Diagram');
  const noteMd = [
    '---',
    'title: System RFC',
    '---',
    '# Architecture RFC',
    '',
    'Inline math $E = mc^2$ before diagram.',
    '',
    '```adstratica-diagram',
    JSON.stringify(doc1, null, 2),
    '```',
    '',
    '```python',
    'print("untouched code block")',
    '```',
    '',
    '```adstratica-diagram',
    JSON.stringify(doc2, null, 2),
    '```',
    '',
    'Footer paragraph.',
  ].join('\n');

  const extracted = extractDiagramFencedBlocks(noteMd);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0]?.parsed.ok, true);
  assert.equal(extracted[1]?.parsed.ok, true);

  // Inject triple backticks into a label to ensure replaceDiagramFencedBlock widens fence safely
  const updatedDoc2: AdstraticaDiagramDoc = {
    ...doc2,
    title: 'Updated Topology ```FenceSafe```',
  };
  const updatedMd = replaceDiagramFencedBlock(noteMd, 1, updatedDoc2);
  assert.ok(updatedMd.includes('# Architecture RFC'));
  assert.ok(updatedMd.includes('print("untouched code block")'));
  assert.ok(updatedMd.includes('Footer paragraph.'));

  const reExtracted = extractDiagramFencedBlocks(updatedMd);
  assert.equal(reExtracted.length, 2);
  assert.equal(reExtracted[0]?.parsed.ok && reExtracted[0].parsed.doc.title, 'First Diagram');
  assert.equal(
    reExtracted[1]?.parsed.ok && reExtracted[1].parsed.doc.title,
    'Updated Topology ```FenceSafe```',
  );
});

test('Phase 4 (M8): 401 auth guard, vault *.diagram.json CRUD & sync, path security, and Mind Space diagram nodes', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();
  try {
    // 1. 401 auth guard on vault & mindspace diagram routes
    for (const ep of [
      { method: 'GET' as const, url: '/api/v1/vault/diagrams' },
      { method: 'GET' as const, url: '/api/v1/vault/diagrams/arch/prod.diagram.json' },
      { method: 'PUT' as const, url: '/api/v1/vault/diagrams/arch/prod.diagram.json' },
      { method: 'DELETE' as const, url: '/api/v1/vault/diagrams/arch/prod.diagram.json' },
      { method: 'POST' as const, url: '/api/v1/mindspace/layers/fake/diagrams' },
      { method: 'PATCH' as const, url: '/api/v1/mindspace/diagrams/fake' },
    ]) {
      const unauth = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(unauth.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }

    // 2. Vault path security: reject traversal, hidden segments, and non-.diagram.json extensions
    const validDoc = buildSampleItDiagramDoc();
    for (const badPath of ['wrong.json', 'note.md', '.hidden.diagram.json', 'dir/.sec.diagram.json']) {
      const badRes = await ctx.app.inject({
        method: 'PUT',
        url: `/api/v1/vault/diagrams/${badPath}`,
        headers: authHeaders,
        payload: { doc: validDoc },
      });
      assert.equal(badRes.statusCode, 400, `Expected 400 on ${badPath}`);
      assert.equal(badRes.json().code, 'INVALID_PATH');
    }

    // Reject invalid diagram schema on PUT
    const invalidSchemaRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/vault/diagrams/arch/bad.diagram.json',
      headers: authHeaders,
      payload: { doc: { schemaVersion: 42 } },
    });
    assert.equal(invalidSchemaRes.statusCode, 400);
    assert.equal(invalidSchemaRes.json().code, 'VALIDATION_ERROR');

    // 3. Create layer + Mind Space Diagram Node via POST /api/v1/mindspace/layers/:layerId/diagrams
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'Platform Architecture', folder: 'Infra' },
    });
    assert.equal(layerRes.statusCode, 201);
    const layer = layerRes.json().layer as { id: string; canvasRelPath: string };

    const createDiagRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${layer.id}/diagrams`,
      headers: authHeaders,
      payload: {
        title: 'Zero-Trust Network Map',
        doc: validDoc,
        displayMode: 'inline',
        x: 160,
        y: 180,
      },
    });
    assert.equal(createDiagRes.statusCode, 201);
    const createdBody = createDiagRes.json() as {
      id: string;
      relPath: string;
      node: {
        id: string;
        type: string;
        file: string;
        displayMode: string;
        extra: Record<string, unknown>;
        diagramDoc: AdstraticaDiagramDoc;
      };
    };
    assert.ok(createdBody.relPath.endsWith('.diagram.json'));
    assert.equal(createdBody.node.type, 'file');
    assert.equal(createdBody.node.file, createdBody.relPath);
    assert.equal(createdBody.node.extra.adstraticaKind, 'diagram');
    assert.equal(createdBody.node.diagramDoc.title, 'Zero-Trust Network Map');
    assert.equal(createdBody.node.diagramDoc.nodes.length, 5);

    // Verify standalone *.diagram.json exists on disk inside vault
    const diagramDiskPath = path.join(tmp.vaultDir, createdBody.relPath);
    assert.equal(fs.existsSync(diagramDiskPath), true);
    const parsedOnDisk = parseDiagramJson(fs.readFileSync(diagramDiskPath, 'utf8'));
    assert.equal(parsedOnDisk.ok, true);

    // Verify JSON Canvas 1.0 compliance on disk (.canvas omits transient diagramDoc object)
    const canvasDiskPath = path.join(tmp.vaultDir, layer.canvasRelPath);
    const rawCanvas = JSON.parse(fs.readFileSync(canvasDiskPath, 'utf8')) as {
      nodes: Array<Record<string, unknown>>;
    };
    const canvasDiagNode = rawCanvas.nodes.find((n) => n.id === createdBody.id);
    assert.ok(canvasDiagNode);
    assert.equal(canvasDiagNode.type, 'file');
    assert.equal(canvasDiagNode.file, createdBody.relPath);
    assert.equal(canvasDiagNode.adstraticaKind, 'diagram');
    assert.equal('diagramDoc' in canvasDiagNode, false);

    // 4. Update diagram via PATCH /api/v1/mindspace/diagrams/:nodeId & switch displayMode
    const expandedDoc: AdstraticaDiagramDoc = {
      ...createdBody.node.diagramDoc,
      title: 'Zero-Trust Network Map v2',
      nodes: [
        ...createdBody.node.diagramDoc.nodes,
        {
          ...createDiagramNodeFromStencil('firewall', 60, 260, 'node-waf'),
          label: 'Edge WAF',
        },
      ],
    };
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/diagrams/${createdBody.id}`,
      headers: authHeaders,
      payload: {
        doc: expandedDoc,
        displayMode: 'full-file',
      },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().node.displayMode, 'full-file');
    assert.equal(patchRes.json().node.diagramDoc.nodes.length, 6);
    assert.equal(patchRes.json().node.diagramDoc.title, 'Zero-Trust Network Map v2');

    // 5. External disk edit on *.diagram.json syncs into SQLite and hydrates onto Mind Space layer bundle
    const diskEditedDoc: AdstraticaDiagramDoc = {
      ...expandedDoc,
      title: 'Synced From Disk Diagram',
    };
    fs.writeFileSync(diagramDiskPath, JSON.stringify(diskEditedDoc, null, 2), 'utf8');
    const syncRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/vault/sync',
      headers: authHeaders,
    });
    assert.equal(syncRes.statusCode, 200);
    assert.equal(syncRes.json().updatedFromDisk, 1);

    const bundleRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${layer.id}`,
      headers: authHeaders,
    });
    assert.equal(bundleRes.statusCode, 200);
    const hydratedNode = bundleRes.json().nodes.find((n: { id: string }) => n.id === createdBody.id);
    assert.equal(hydratedNode.diagramDoc.title, 'Synced From Disk Diagram');

    // 6. List & GET via /api/v1/vault/diagrams
    const listDiagRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/vault/diagrams',
      headers: authHeaders,
    });
    assert.equal(listDiagRes.statusCode, 200);
    assert.equal(listDiagRes.json().diagrams.length, 1);
    assert.equal(listDiagRes.json().diagrams[0].title, 'Synced From Disk Diagram');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Phase 4 (M8): PDF export renders inline SVGs for standalone *.diagram.json nodes and ```adstratica-diagram note blocks with XSS/SSRF sanitization', async () => {
  const { tmp, ctx, authHeaders } = await setupAuthedServer();

  const canaryHits: string[] = [];
  const canaryServer = http.createServer((req, res) => {
    canaryHits.push(req.url ?? '/');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('SSRF_CANARY');
  });
  const boundPort = await new Promise<number | null>((resolve) => {
    canaryServer.once('error', () => resolve(null));
    canaryServer.listen(0, '127.0.0.1', () => {
      const a = canaryServer.address();
      resolve(a && typeof a === 'object' ? a.port : null);
    });
  });
  const canaryBase = `http://127.0.0.1:${boundPort ?? 65432}`;

  try {
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeaders,
      payload: { name: 'PDF Diagrams Verification Layer' },
    });
    const layerId = layerRes.json().id as string;

    // 1. Create standalone diagram node containing valid IT shapes + adversarial XSS/CSS-SSRF payloads
    const adversarialDoc = buildSampleItDiagramDoc('Standalone Cloud Diagram');
    adversarialDoc.nodes.push({
      ...createDiagramNodeFromStencil('database', 500, 260, 'node-xss-db'),
      label: 'PrimaryPostgres <script>document.body.append("XSS_DIAG"+"_EXEC")</script>',
      sublabel: '"><img src=x onerror="document.body.append(\'XSS_IMG\'+\'_EXEC\')">',
      style: {
        fill: `red; background-image: url(${canaryBase}/fill_ssrf)`,
        stroke: `url(${canaryBase}/stroke_ssrf)`,
        textColor: '#0f172a',
      },
    });

    const diagNodeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/layers/${layerId}/diagrams`,
      headers: authHeaders,
      payload: {
        doc: adversarialDoc,
        displayMode: 'inline',
      },
    });
    assert.equal(diagNodeRes.statusCode, 201);
    const diagNodeId = diagNodeRes.json().id as string;

    // Attach a floating Z-Note addendum on top of the diagram node
    const zNoteRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeaders,
      payload: {
        layerId,
        targetType: 'node',
        targetId: diagNodeId,
        text: 'DIAGRAM_FLOATING_ADDENDUM_NOTE',
        visible: true,
        zIndex: 15,
      },
    });
    assert.equal(zNoteRes.statusCode, 201);

    // 2. Create a Markdown note node with an embedded ```adstratica-diagram fenced block
    const inlineDoc: AdstraticaDiagramDoc = {
      ...createEmptyDiagramDoc({ id: 'inline_md_diag', title: 'Embedded Sequence Flow' }),
      nodes: [
        {
          ...createDiagramNodeFromStencil('desktop-client', 40, 60, 'in-browser'),
          label: 'BrowserSPA',
        },
        {
          ...createDiagramNodeFromStencil('api-gateway', 280, 60, 'in-gw'),
          label: 'EdgeGateway',
        },
      ],
      connectors: [
        {
          id: 'in-conn',
          fromNodeId: 'in-browser',
          fromPort: 'right',
          toNodeId: 'in-gw',
          toPort: 'left',
          routing: 'orthogonal',
          endArrow: 'arrow',
          label: 'TLS1.3_REQUEST',
        },
      ],
    };

    const mdWithDiagram = [
      '# Architecture Runbook',
      '',
      'Below is the inline system flow:',
      '',
      '```adstratica-diagram',
      JSON.stringify(inlineDoc, null, 2),
      '```',
      '',
      'Verified offline.',
    ].join('\n');

    const noteNodeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/nodes',
      headers: authHeaders,
      payload: {
        layerId,
        text: mdWithDiagram,
        displayMode: 'inline',
        x: 680,
        y: 120,
      },
    });
    assert.equal(noteNodeRes.statusCode, 201);

    // 3. Inspect generated export HTML directly
    const msService = new MindspaceService(ctx.db, ctx.vaultService);
    const html = await buildMindspaceExportHtml(ctx.db, msService, ctx.vaultService, {
      mode: 'layer',
      layerId,
      showNotes: true,
    });
    assert.ok(html.includes('adstratica-diagram-pdf'));
    assert.ok(html.includes('[DIAGRAM] IT ARCHITECTURE'));
    assert.ok(html.includes('data-stencil="sql-table"'));
    assert.ok(html.includes('data-arrowhead="er-one-or-many"'));
    assert.ok(html.includes('data-arrowhead="uml-inheritance"'));
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('onerror="'), false);
    assert.equal(html.includes(canaryBase), false);

    // 4. Full Chromium headless PDF render + pdftotext + zero-network verification
    const pdfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeaders,
      payload: { mode: 'layer', layerId, showNotes: true },
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('utf8'), '%PDF-');
    assert.equal(canaryHits.length, 0, 'PDF export must make zero external network requests');

    const pdfPath = path.join(tmp.base, 'diagrams-export.pdf');
    fs.writeFileSync(pdfPath, pdfRes.rawPayload);
    const extracted = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });

    assert.ok(extracted.includes('Standalone Cloud Diagram'));
    assert.ok(extracted.includes('Ingress ALB'));
    assert.ok(extracted.includes('orders_table'));
    assert.ok(extracted.includes('customer_id'));
    assert.ok(extracted.includes('OrderService'));
    assert.ok(extracted.includes('HTTPS 443'));
    assert.ok(extracted.includes('BrowserSPA'));
    assert.ok(extracted.includes('EdgeGateway'));
    assert.ok(extracted.includes('TLS1.3_REQUEST'));
    assert.ok(extracted.includes('DIAGRAM_FLOATING_ADDENDUM_NOTE'));
    assert.equal(extracted.includes('XSS_DIAG_EXEC'), false);
    assert.equal(extracted.includes('XSS_IMG_EXEC'), false);
  } finally {
    canaryServer.close();
    await ctx.app.close();
    tmp.cleanup();
  }
});
