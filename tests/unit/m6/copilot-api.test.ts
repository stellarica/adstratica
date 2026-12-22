import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import { CopilotDaemonBridge } from '../../../apps/server/dist/modules/copilot/daemonClient.js';
import { persistDaemonCueAndEntityLists } from '../../../apps/server/dist/modules/copilot/routes.js';

// Never reach a real copilot daemon on the host (default 127.0.0.1:8765 + ~/.config token):
// tests that need a daemon configure a mock one explicitly via PUT /copilot/config.
process.env.ADSTRATICA_COPILOT_URL = 'http://127.0.0.1:9';
process.env.ADSTRATICA_COPILOT_TOKEN_PATH = path.join(os.tmpdir(), 'adstratica-test-no-copilot-token');
process.env.ADSTRATICA_LLM_FALLBACK = 'none';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m6-api-'));
  const vaultDir = path.join(base, 'vault');
  const ttrpgDir = path.join(base, 'ttrpg');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(ttrpgDir, { recursive: true });
  fs.writeFileSync(
    path.join(ttrpgDir, 'campaign-context.md'),
    '# Campaign Context\nLady Elara guards the Brass Astrolabe at the Obsidian Gate.\n',
    'utf8',
  );
  return {
    base,
    vaultDir,
    ttrpgDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function createMockAgyBin(dir: string, mode: 'ok' | 'fail' = 'ok'): string {
  const binPath = path.join(dir, `mock-agy-${mode}`);
  if (mode === 'fail') {
    fs.writeFileSync(
      binPath,
      `#!/usr/bin/env node\nconsole.error('Mock agy failure');\nprocess.exit(1);\n`,
      'utf8',
    );
  } else {
    fs.writeFileSync(
      binPath,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
const prompt = pIdx !== -1 ? (args[pIdx + 1] || '') : '';
if (args.includes('--json-schema')) {
  const structured = {
    notes: '- Archmage Solen opened the Obsidian Gate.',
    cues: [{ category: 'lore', title: 'Agy Cue', text: 'Verify the Brass Astrolabe seal.' }],
    entities: [{ name: 'Obsidian Gate', type: 'Location', aliases: ['Black Gate'], summary: 'Ancient portal.' }],
  };
  console.log(JSON.stringify({ conversation_id: 'conv_unit_1', usage: { output_tokens: 24 }, response: JSON.stringify(structured) }));
} else if (prompt.toLowerCase().includes('session recap')) {
  console.log(JSON.stringify({ conversation_id: 'conv_unit_1', usage: { output_tokens: 30 }, response: '## Agy Recap\\nArchmage Solen opened the Obsidian Gate.' }));
} else {
  console.log(JSON.stringify({ conversation_id: 'conv_unit_1', usage: { output_tokens: 18 }, response: 'Lady Elara guards the Obsidian Gate.' }));
}
`,
      'utf8',
    );
  }
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

async function startMockCopilotDaemon(token: string) {
  let sseRes: http.ServerResponse | null = null;
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const url = req.url ?? '/';
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'OK', audioFilesWritten: 0 }));
        return;
      }
      if (url === '/profiles' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ profiles: [] }));
        return;
      }
      if (url === '/sessions' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: 'daemon_sess_1', status: 'active' }));
        return;
      }
      if (url === '/sessions/daemon_sess_1/events' && req.method === 'GET') {
        sseRes = res;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: status\ndata: ${JSON.stringify({ sessionId: 'daemon_sess_1', status: 'active' })}\n\n`);
        return;
      }
      if (url === '/sessions/daemon_sess_1/audio' && req.method === 'POST') {
        const transcript = '[Me] Daemon heard the Silver Bell.';
        if (sseRes && !sseRes.writableEnded) {
          sseRes.write(`event: transcript\ndata: ${JSON.stringify({ text: transcript, rms: 1200 })}\n\n`);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true, vadTriggered: true, transcript, audioFilesWritten: 0 }));
        return;
      }
      if (url === '/sessions/daemon_sess_1/flush' && req.method === 'POST') {
        const cues = [{ id: 'cue_daemon_1', category: 'lore', title: 'Daemon Cue', text: 'Inspect Silver Bell.' }];
        const entities = [{ id: 'ent_daemon_1', name: 'Silver Bell', type: 'Item', aliases: [], summary: 'Ringing relic.' }];
        const notes = '- Daemon heard the Silver Bell.';
        if (sseRes && !sseRes.writableEnded) {
          sseRes.write(`event: notes\ndata: ${JSON.stringify({ markdown: notes, flushed: true })}\n\n`);
          sseRes.write(`event: cues\ndata: ${JSON.stringify({ cues })}\n\n`);
          sseRes.write(`event: entities\ndata: ${JSON.stringify({ entities })}\n\n`);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'flushed', notes, cues, entities }));
        return;
      }
      if (url === '/sessions/daemon_sess_1/stop' && req.method === 'POST') {
        if (sseRes && !sseRes.writableEnded) {
          sseRes.write(`event: status\ndata: ${JSON.stringify({ sessionId: 'daemon_sess_1', status: 'stopped' })}\n\n`);
          sseRes.end();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'stopped' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      if (sseRes && !sseRes.writableEnded) sseRes.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeTonePcm(durationSec = 0.5, amplitude = 8000): Buffer {
  const sampleRate = 16000;
  const count = Math.floor(sampleRate * durationSec);
  const buf = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i * 2);
  }
  return buf;
}

function makeSilencePcm(durationSec = 0.5): Buffer {
  return Buffer.alloc(Math.floor(16000 * durationSec) * 2, 0);
}

function scanAudioFiles(rootDir: string): string[] {
  const hits: string[] = [];
  const exts = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.aac', '.pcm']);
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (exts.has(path.extname(entry.name).toLowerCase())) hits.push(full);
    }
  };
  walk(rootDir);
  return hits;
}

async function startMockWhisperServer() {
  let forceStatus: number | null = null;
  const queuedTexts: string[] = [];
  let calls = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      if (req.url === '/inference' && req.method === 'POST') {
        if (forceStatus !== null) {
          res.writeHead(forceStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `forced ${forceStatus}` }));
          return;
        }
        calls += 1;
        const text = queuedTexts.shift() ?? '[Me] Archmage Solen approaches the Obsidian Gate.';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    setForceStatus: (s: number | null) => {
      forceStatus = s;
    },
    queueTexts: (texts: string[]) => {
      queuedTexts.push(...texts);
    },
    getCalls: () => calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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

test('Copilot M6 API: auth guard, 4 built-in profiles, custom CRUD, validation & context collector maxChars', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. Unauthenticated requests -> 401
    const unauthProfiles = await ctx.app.inject({ method: 'GET', url: '/api/v1/copilot/profiles' });
    assert.equal(unauthProfiles.statusCode, 401);

    const unauthHealth = await ctx.app.inject({ method: 'GET', url: '/api/v1/copilot/health' });
    assert.equal(unauthHealth.statusCode, 401);

    const health = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/copilot/health',
      headers: authHeader,
    });
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().audioFilesWritten, 0);

    // 2. Built-in profiles
    const profsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/copilot/profiles',
      headers: authHeader,
    });
    assert.equal(profsRes.statusCode, 200);
    const profiles = profsRes.json().profiles as Array<Record<string, unknown>>;
    const ids = new Set(profiles.map((p) => p.id));
    for (const reqId of ['school-lecture', 'general-notes', 'meeting', 'ttrpg-session']) {
      assert.ok(ids.has(reqId), `Missing built-in profile: ${reqId}`);
    }
    const ttrpg = profiles.find((p) => p.id === 'ttrpg-session')!;
    assert.deepEqual(ttrpg.speakerLabels, ['[Me]', '[Party]']);

    // Built-in delete -> 403
    const delBuiltin = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/copilot/profiles/ttrpg-session',
      headers: authHeader,
    });
    assert.equal(delBuiltin.statusCode, 403);

    // Blank validation -> 400
    const blankCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/profiles',
      headers: authHeader,
      payload: { name: '  ', promptInstructions: 'Valid' },
    });
    assert.equal(blankCreate.statusCode, 400);

    // Create, edit, duplicate-409, delete custom profile
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/profiles',
      headers: authHeader,
      payload: {
        id: 'med-consult',
        name: 'Medical Consult',
        promptInstructions: 'Extract symptoms and prescriptions.',
      },
    });
    assert.equal(createRes.statusCode, 201);

    const dupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/profiles',
      headers: authHeader,
      payload: {
        id: 'med-consult',
        name: 'Medical Consult',
        promptInstructions: 'Dup',
      },
    });
    assert.equal(dupRes.statusCode, 409);

    const editRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/profiles/med-consult',
      headers: authHeader,
      payload: { description: 'Updated consult profile' },
    });
    assert.equal(editRes.statusCode, 200);
    assert.equal(editRes.json().description, 'Updated consult profile');

    const delCustom = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/copilot/profiles/med-consult',
      headers: authHeader,
    });
    assert.equal(delCustom.statusCode, 200);

    // 3. Context collector budget enforcement (>50k chars capped <= 24000)
    const bigPaths: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const relPath = `context/big_${i}.md`;
      await ctx.vaultService.upsertNote(relPath, `# Big ${i}\n${'X'.repeat(5500)}\n`);
      bigPaths.push(relPath);
    }
    const collectRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/context/collect',
      headers: authHeader,
      payload: { contextPaths: bigPaths, maxChars: 24000, includeTtrpgContext: false },
    });
    assert.equal(collectRes.statusCode, 200);
    const collectJson = collectRes.json();
    assert.ok(collectJson.contextText.length <= 24000);
    assert.equal(collectJson.truncated, true);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: marker-bounded writes (incl. orphan START repair) & entity alias dedupe + 1-click Mind Space creation', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. Corrupt orphan START marker without END -> must repair cleanly without losing user prose
    const corruptPath = 'sessions/corrupt.md';
    await ctx.vaultService.upsertNote(
      corruptPath,
      'User Sacred Prose\n\n<!-- ADSTRATICA:COPILOT_NOTES:START -->\norphan line\n',
    );
    const sRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', notePath: corruptPath },
    });
    assert.equal(sRes.statusCode, 201);
    const sid = sRes.json().sessionId as string;

    const flushRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: { targetNotePath: corruptPath },
    });
    assert.equal(flushRes.statusCode, 200);
    const repaired = ctx.vaultService.getNote(corruptPath)!.rawMarkdown;
    assert.ok(repaired.includes('User Sacred Prose'));
    assert.ok(repaired.includes('<!-- ADSTRATICA:COPILOT_NOTES:START -->'));
    assert.ok(repaired.includes('<!-- ADSTRATICA:COPILOT_NOTES:END -->'));

    // 2. Entity alias dedupe (diacritics, case, whitespace)
    await ctx.vaultService.upsertNote('people/Jose.md', '---\ntitle: José Martínez\n---\n\nBio.\n');
    await ctx.vaultService.upsertNote(
      'people/Elara.md',
      '---\ntitle: Elara Vance\naliases:\n  - "  lady elara  "\n---\n\nNPC.\n',
    );

    const dedupeRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/entities/dedupe',
      headers: authHeader,
      payload: {
        entities: [
          { name: 'jose martinez', type: 'Person' },
          { name: 'LADY ELARA', type: 'NPC' },
          { name: 'Shadow Spire', type: 'Location' },
        ],
      },
    });
    assert.equal(dedupeRes.statusCode, 200);
    const results = dedupeRes.json().results as Array<{
      name: string;
      duplicate: boolean;
      matchedPath: string | null;
    }>;
    assert.equal(results[0]!.duplicate, true);
    assert.equal(results[0]!.matchedPath, 'people/Jose.md');
    assert.equal(results[1]!.duplicate, true);
    assert.equal(results[1]!.matchedPath, 'people/Elara.md');
    assert.equal(results[2]!.duplicate, false);

    // 3. 1-click Mind Space node + note creation
    const layerRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: authHeader,
      payload: { name: 'Copilot Layer' },
    });
    assert.equal(layerRes.statusCode, 201);
    const layerId = layerRes.json().id as string;

    const createNodeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/entities/new/create-node`,
      headers: authHeader,
      payload: {
        name: 'Shadow Spire',
        type: 'Location',
        summary: 'Dark tower north of the Obsidian Gate.',
        layerId,
      },
    });
    assert.equal(createNodeRes.statusCode, 201);
    assert.equal(createNodeRes.json().created, true);
    const createdPath = createNodeRes.json().notePath as string;
    assert.ok(ctx.vaultService.getNote(createdPath) !== null);

    const nodesRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/nodes?layerId=${encodeURIComponent(layerId)}`,
      headers: authHeader,
    });
    assert.equal(nodesRes.statusCode, 200);
    const nodes = nodesRes.json().nodes as Array<{ file?: string }>;
    assert.ok(nodes.some((n) => n.file === createdPath));
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: live WS binary audio streaming (?token=), VAD/hallucination/Whisper 502, ask/recap & ZERO raw audio files', async () => {
  const whisper = await startMockWhisperServer();
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Configure Whisper URL and mock Agy binary via /api/v1/copilot/config
    const mockAgyBin = createMockAgyBin(tmp.base, 'ok');
    const cfgRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { whisperUrl: whisper.url, agyBin: mockAgyBin },
    });
    assert.equal(cfgRes.statusCode, 200);

    const notePath = 'sessions/ws-live.md';
    await ctx.vaultService.upsertNote(notePath, '# Live Session\n\nIntro prose.\n');

    const sessRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'auto', notePath },
    });
    assert.equal(sessRes.statusCode, 201);
    const sid = sessRes.json().sessionId as string;

    // 1. Unauthenticated WS must be rejected
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const badWs = new WebSocket(
            `ws://127.0.0.1:${addr.port}/api/v1/copilot/sessions/${sid}/audio`,
          );
          badWs.addEventListener('open', () => reject(new Error('Should not open without token')));
          badWs.addEventListener('error', () => resolve());
          badWs.addEventListener('close', () => resolve());
        }).then(() => {
          throw new Error('Rejected as expected');
        }),
    );

    // 2. Authenticated WS via ?token= streams binary PCM in memory
    whisper.queueTexts(['Thank you.', '[Me] Archmage Solen opens the Obsidian Gate.']);
    const wsMessages: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${addr.port}/api/v1/copilot/sessions/${sid}/audio?token=${encodeURIComponent(token)}`,
      );
      ws.addEventListener('message', (ev) => {
        wsMessages.push(String(ev.data));
        if (wsMessages.length >= 4) {
          ws.close();
          resolve();
        }
      });
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('open', () => {
        ws.send(makeSilencePcm(0.4)); // VAD skip
        ws.send(makeTonePcm(0.4)); // Hallucination "Thank you."
        ws.send(makeTonePcm(0.4)); // Real speech
      });
    });

    assert.ok(wsMessages.some((m) => m.includes('"vadTriggered":false')));
    assert.ok(wsMessages.some((m) => m.includes('"hallucinationDropped":true')));
    assert.ok(wsMessages.some((m) => m.includes('Archmage Solen opens the Obsidian Gate')));

    // 3. Whisper 503 -> 502 error
    whisper.setForceStatus(503);
    const errRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sid}/audio`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(makeTonePcm(0.4)),
    });
    assert.equal(errRes.status, 502);
    whisper.setForceStatus(null);

    // 4. Malformed odd-byte PCM -> 400
    const badRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: Buffer.from([0xff]),
    });
    assert.equal(badRes.statusCode, 400);

    // 5. Flush + Ask + Recap + Stop (verifying real mock agy structured output)
    const flushRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: { targetNotePath: notePath },
    });
    assert.equal(flushRes.statusCode, 200);
    const flushJson = flushRes.json() as {
      notes: string;
      cues: Array<{ id: string; title: string }>;
      entities: Array<{ id: string; name: string }>;
    };
    assert.ok(flushJson.notes.includes('Obsidian Gate'));
    assert.ok(flushJson.cues.some((c) => c.title === 'Agy Cue'));
    assert.ok(flushJson.entities.some((e) => e.name === 'Obsidian Gate'));

    const askRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/ask`,
      headers: authHeader,
      payload: { question: 'Who guards the Obsidian Gate?', includeTtrpgContext: true },
    });
    assert.equal(askRes.statusCode, 200);
    assert.equal(askRes.json().answer, 'Lady Elara guards the Obsidian Gate.');

    const recapRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/recap`,
      headers: authHeader,
      payload: { targetNotePath: notePath },
    });
    assert.equal(recapRes.statusCode, 200);
    assert.ok(String(recapRes.json().recap).includes('Agy Recap'));

    const noteAfter = ctx.vaultService.getNote(notePath)!.rawMarkdown;
    assert.ok(noteAfter.includes('Intro prose.'));
    assert.ok(noteAfter.includes('<!-- ADSTRATICA:COPILOT_NOTES:START -->'));
    assert.ok(noteAfter.includes('<!-- ADSTRATICA:COPILOT_RECAP:START -->'));

    const stopRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/stop`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(stopRes.statusCode, 200);

    // 6. Strict zero raw audio files on disk invariant
    assert.deepEqual(scanAudioFiles(tmp.base), []);
  } finally {
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: missing/failing Whisper & agy return 502/503 + SSE error (zero canned fallbacks)', async () => {
  const whisper = await startMockWhisperServer();
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };
  const prevWhisperEnv = process.env.ADSTRATICA_WHISPER_URL;
  const prevAgyEnv = process.env.ADSTRATICA_AGY_BIN;
  delete process.env.ADSTRATICA_WHISPER_URL;
  delete process.env.ADSTRATICA_AGY_BIN;

  try {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Point agyBin to a nonexistent binary so we never hit a real host agy
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { whisperUrl: null, agyBin: path.join(tmp.base, 'nonexistent-agy') },
    });

    const sessRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'auto' },
    });
    assert.equal(sessRes.statusCode, 201);
    const sid = sessRes.json().sessionId as string;

    // Open SSE stream to capture error events & verify < 1.5s keepalive
    const abort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sid}/events`, {
      headers: authHeader,
      signal: abort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';

    // 1. Unconfigured whisperUrl -> 503 (never canned string)
    const noWhispRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: makeTonePcm(0.4),
    });
    assert.equal(noWhispRes.statusCode, 503);

    // 2. Configure Whisper URL and send speech chunk, then verify missing agy -> 503 on /flush, /ask, /recap
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { whisperUrl: whisper.url },
    });
    const okAudio = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: makeTonePcm(0.4),
    });
    assert.equal(okAudio.statusCode, 200);

    const flMissing = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(flMissing.statusCode, 503);

    const askMissing = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/ask`,
      headers: authHeader,
      payload: { question: 'Who?' },
    });
    assert.equal(askMissing.statusCode, 503);

    const recapMissing = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/recap`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(recapMissing.statusCode, 503);

    // 3. Failing agy binary -> 502 on /flush, /ask, /recap
    const failAgy = createMockAgyBin(tmp.base, 'fail');
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { agyBin: failAgy },
    });

    const flFail = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(flFail.statusCode, 502);

    const askFail = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/ask`,
      headers: authHeader,
      payload: { question: 'Who?' },
    });
    assert.equal(askFail.statusCode, 502);

    const recapFail = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/recap`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(recapFail.statusCode, 502);

    // Read SSE until we observe both event: error and : keepalive within 1.5s
    const timer = setTimeout(() => abort.abort(), 1400);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        if (sseBuf.includes('event: error') && sseBuf.includes(': keepalive')) {
          break;
        }
      }
    } catch {
      // aborted at 1.4s deadline if incomplete
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
    assert.ok(sseBuf.includes('event: error'), `Expected SSE error frame, got:\n${sseBuf}`);
    assert.ok(sseBuf.includes(': keepalive'), `Expected SSE keepalive within 1.5s, got:\n${sseBuf}`);
  } finally {
    if (prevWhisperEnv !== undefined) process.env.ADSTRATICA_WHISPER_URL = prevWhisperEnv;
    if (prevAgyEnv !== undefined) process.env.ADSTRATICA_AGY_BIN = prevAgyEnv;
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: bridged daemon SSE dedupe (1 chunk = 1 frame) + exact daemon cue/entity ID persistence', async () => {
  const daemon = await startMockCopilotDaemon('test-daemon-token-0123456789abcdef');
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { daemonUrl: daemon.url, token: 'test-daemon-token-0123456789abcdef' },
    });

    const sessRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'auto' },
    });
    assert.equal(sessRes.statusCode, 201);
    const sid = sessRes.json().sessionId as string;

    const abort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sid}/events`, {
      headers: authHeader,
      signal: abort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';

    // Send 1 audio chunk -> daemon SSE emits transcript; verify client receives exactly 1 transcript frame
    const audRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: makeTonePcm(0.4),
    });
    assert.equal(audRes.statusCode, 200);

    // Flush -> daemon returns & emits cue_daemon_1 and ent_daemon_1
    const flRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(flRes.statusCode, 200);

    const timer = setTimeout(() => abort.abort(), 1200);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        if (sseBuf.includes('ent_daemon_1') && sseBuf.includes('cue_daemon_1')) {
          break;
        }
      }
    } catch {
      // aborted at deadline
    } finally {
      clearTimeout(timer);
      abort.abort();
    }

    const transcriptCount = (sseBuf.match(/event: transcript\n/g) || []).length;
    assert.equal(transcriptCount, 1, `Expected exactly 1 transcript SSE frame, got ${transcriptCount}:\n${sseBuf}`);

    // Exact daemon cue & entity IDs must be persisted in SQLite so PATCH/create-node succeed
    const pinRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/copilot/sessions/${sid}/cues/cue_daemon_1`,
      headers: authHeader,
      payload: { pinned: true },
    });
    assert.equal(pinRes.statusCode, 200);
    assert.equal(pinRes.json().pinned, true);

    const nodeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/entities/ent_daemon_1/create-node`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(nodeRes.statusCode, 201);
    assert.equal(nodeRes.json().entity.id, 'ent_daemon_1');

    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/stop`,
      headers: authHeader,
      payload: {},
    });
  } finally {
    await ctx.app.close();
    await daemon.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: input hardening (invalid base64, traversal, leading slash/backslash, END-before-START repair)', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. F14-BUG-2 & F14-BUG-3 on POST /sessions
    for (const badPath of ['../evil.md', '/etc/passwd.md', '\\etc\\passwd.md', 'C:\\evil.md']) {
      const badSess = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/copilot/sessions',
        headers: authHeader,
        payload: { profileId: 'ttrpg-session', notePath: badPath },
      });
      assert.equal(badSess.statusCode, 400, `Expected 400 for session notePath=${badPath}`);
    }

    const sRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session' },
    });
    assert.equal(sRes.statusCode, 201);
    const sid = sRes.json().sessionId as string;

    // 2. F14-BUG-1 invalid base64 -> 400
    for (const badB64 of ['not!!base64!!', 'abc', '====']) {
      const badAudio = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/copilot/sessions/${sid}/audio`,
        headers: authHeader,
        payload: { pcmBase64: badB64 },
      });
      assert.equal(badAudio.statusCode, 400, `Expected 400 for pcmBase64=${badB64}`);
    }

    // 3. F14-BUG-2 & F14-BUG-3 on /flush, /recap, and /create-node
    for (const badPath of ['../evil.md', '../../etc/passwd.md', '/etc/passwd.md', '\\etc\\passwd.md']) {
      const badFlush = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/copilot/sessions/${sid}/flush`,
        headers: authHeader,
        payload: { targetNotePath: badPath },
      });
      assert.equal(badFlush.statusCode, 400, `Expected 400 on /flush for ${badPath}`);

      const badRecap = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/copilot/sessions/${sid}/recap`,
        headers: authHeader,
        payload: { targetNotePath: badPath },
      });
      assert.equal(badRecap.statusCode, 400, `Expected 400 on /recap for ${badPath}`);

      const badNode = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/copilot/sessions/${sid}/entities/new/create-node`,
        headers: authHeader,
        payload: { name: 'Evil', notePath: badPath },
      });
      assert.equal(badNode.statusCode, 400, `Expected 400 on /create-node for ${badPath}`);
    }

    // 4. Reviewer Finding 5: END before START marker repair strips stray END cleanly
    const corruptEndFirst = 'sessions/end-before-start.md';
    await ctx.vaultService.upsertNote(
      corruptEndFirst,
      'Header Prose\n<!-- ADSTRATICA:COPILOT_NOTES:END -->\nMiddle Prose\n<!-- ADSTRATICA:COPILOT_NOTES:START -->\nstale\n',
    );
    const fl1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: { targetNotePath: corruptEndFirst },
    });
    assert.equal(fl1.statusCode, 200);
    const md1 = ctx.vaultService.getNote(corruptEndFirst)!.rawMarkdown;
    assert.ok(md1.includes('Header Prose'));
    assert.ok(md1.includes('Middle Prose'));
    const startPos = md1.indexOf('<!-- ADSTRATICA:COPILOT_NOTES:START -->');
    const endPos = md1.indexOf('<!-- ADSTRATICA:COPILOT_NOTES:END -->');
    assert.ok(startPos !== -1 && endPos !== -1 && endPos > startPos, `Expected END after START, got:\n${md1}`);
    assert.equal(md1.match(/<!-- ADSTRATICA:COPILOT_NOTES:END -->/g)?.length, 1);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Copilot M6 API: CopilotDaemonBridge honors explicit timeoutMs and routes pass extended proxy timeouts', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };
  const daemonToken = 'timeout-test-daemon-token-0123456789';
  let slowDelayMs = 0;

  const slowDaemon = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${daemonToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const url = req.url ?? '/';
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const respond = () => {
        if (url === '/health' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'OK' }));
          return;
        }
        if (url === '/profiles' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ profiles: [] }));
          return;
        }
        if (url === '/sessions' && req.method === 'POST') {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sessionId: 'daemon_timeout_sess', status: 'active' }));
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/events' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`event: status\ndata: ${JSON.stringify({ sessionId: 'daemon_timeout_sess', status: 'active' })}\n\n`);
          res.end();
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/audio' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: true, vadTriggered: true, transcript: '[Me] Slow audio', audioFilesWritten: 0 }));
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/flush' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'flushed', notes: '- Slow flush notes', cues: [], entities: [] }));
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/ask' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ question: 'q', answer: 'Slow ask answer' }));
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/recap' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ recap: '## Slow Recap', recapMarkdown: '## Slow Recap' }));
          return;
        }
        if (url === '/sessions/daemon_timeout_sess/stop' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'stopped' }));
          return;
        }
        if (url === '/slow' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.writeHead(404);
        res.end();
      };
      if (slowDelayMs > 0 && url === '/slow') {
        setTimeout(respond, slowDelayMs);
      } else {
        respond();
      }
    });
  });

  await new Promise<void>((resolve) => slowDaemon.listen(0, '127.0.0.1', () => resolve()));
  const daemonAddr = slowDaemon.address() as { port: number };
  const daemonUrl = `http://127.0.0.1:${daemonAddr.port}`;
  const origTimeout = AbortSignal.timeout;
  const observedTimeouts: number[] = [];

  try {
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { daemonUrl, token: daemonToken },
    });

    const bridge = new CopilotDaemonBridge(ctx.db);

    // 1. Real slow endpoint: succeeds when timeoutMs > delay, aborts when timeoutMs < delay
    slowDelayMs = 120;
    const okRes = await bridge.requestDaemon<{ ok: boolean }>('/slow', { timeoutMs: 400 });
    assert.equal(okRes.reached, true);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data?.ok, true);

    const abortRes = await bridge.requestDaemon<{ ok: boolean }>('/slow', { timeoutMs: 25 });
    assert.equal(abortRes.reached, false);
    assert.equal(abortRes.status, 0);
    slowDelayMs = 0;

    // 2. Verify AbortSignal.timeout receives explicit long timeouts for heavy endpoints and 15_000 default
    AbortSignal.timeout = ((ms: number) => {
      observedTimeouts.push(ms);
      return origTimeout(ms);
    }) as typeof AbortSignal.timeout;

    await bridge.requestDaemon('/profiles');
    assert.equal(observedTimeouts.at(-1), 15000);

    await bridge.requestDaemon('/slow', { timeoutMs: 150000 });
    assert.equal(observedTimeouts.at(-1), 150000);

    const sessRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'auto' },
    });
    assert.equal(sessRes.statusCode, 201);
    assert.equal(observedTimeouts.at(-1), 15000);
    const sid = sessRes.json().sessionId as string;

    observedTimeouts.length = 0;
    const audRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: makeTonePcm(0.4),
    });
    assert.equal(audRes.statusCode, 200);
    assert.ok(observedTimeouts.includes(60_000), `Expected 60000ms timeout for /audio, got ${observedTimeouts}`);

    observedTimeouts.length = 0;
    const flRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(flRes.statusCode, 200);
    assert.equal(flRes.json().notes, '- Slow flush notes');
    assert.ok(observedTimeouts.includes(150_000), `Expected 150000ms timeout for /flush, got ${observedTimeouts}`);

    observedTimeouts.length = 0;
    const askRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/ask`,
      headers: authHeader,
      payload: { question: 'Who guards the gate?' },
    });
    assert.equal(askRes.statusCode, 200);
    assert.equal(askRes.json().answer, 'Slow ask answer');
    assert.ok(observedTimeouts.includes(150_000), `Expected 150000ms timeout for /ask, got ${observedTimeouts}`);

    observedTimeouts.length = 0;
    const recRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/recap`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(recRes.statusCode, 200);
    assert.equal(recRes.json().recap, '## Slow Recap');
    assert.ok(observedTimeouts.includes(200_000), `Expected 200000ms timeout for /recap, got ${observedTimeouts}`);

    await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/stop`,
      headers: authHeader,
      payload: {},
    });
  } finally {
    AbortSignal.timeout = origTimeout;
    await ctx.app.close();
    await new Promise<void>((resolve) => slowDaemon.close(() => resolve()));
    tmp.cleanup();
  }
});

test('Copilot M6 API: multi-session daemon cue_1/ent_1 IDs persist without UNIQUE constraint collision and stay session-scoped', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };
  const daemonToken = 'multi-sess-daemon-token-0123456789';
  let seq = 0;

  const daemon = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${daemonToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const url = req.url ?? '/';
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (url === '/profiles' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ profiles: [] }));
        return;
      }
      if (url === '/sessions' && req.method === 'POST') {
        seq += 1;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: `ds_${seq}`, status: 'active' }));
        return;
      }
      const evMatch = /^\/sessions\/(ds_\d+)\/events$/.exec(url);
      if (evMatch && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: status\ndata: ${JSON.stringify({ sessionId: evMatch[1], status: 'active' })}\n\n`);
        res.end();
        return;
      }
      const flMatch = /^\/sessions\/(ds_\d+)\/flush$/.exec(url);
      if (flMatch && req.method === 'POST') {
        const tag = flMatch[1]!;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'flushed',
            notes: `- Notes for ${tag}`,
            cues: [{ id: 'cue_1', category: 'cue', title: `Cue ${tag}`, text: `Action for ${tag}` }],
            entities: [{ id: 'ent_1', name: `Entity ${tag}`, type: 'Concept', aliases: [], summary: `Summary ${tag}` }],
          }),
        );
        return;
      }
      if (/^\/sessions\/ds_\d+\/stop$/.test(url) && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'stopped' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', () => resolve()));
  const daemonAddr = daemon.address() as { port: number };
  const daemonUrl = `http://127.0.0.1:${daemonAddr.port}`;

  try {
    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { daemonUrl, token: daemonToken },
    });

    const s1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'en' },
    });
    assert.equal(s1.statusCode, 201);
    const sid1 = s1.json().sessionId as string;

    const fl1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid1}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(fl1.statusCode, 200);
    assert.equal(fl1.json().cues[0].id, 'cue_1');
    assert.equal(fl1.json().entities[0].id, 'ent_1');

    const s2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'school-lecture', language: 'en' },
    });
    assert.equal(s2.statusCode, 201);
    const sid2 = s2.json().sessionId as string;

    const fl2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid2}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(fl2.statusCode, 200);
    assert.equal(fl2.json().cues[0].id, 'cue_1');
    assert.equal(fl2.json().entities[0].id, 'ent_1');

    // Pinning/creating node in Session 2 must NOT mutate Session 1's cue_1 / ent_1
    const node2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid2}/entities/ent_1/create-node`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(node2.statusCode, 201);

    const g1 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/copilot/sessions/${sid1}`,
      headers: authHeader,
    });
    assert.equal(g1.statusCode, 200);
    assert.equal(g1.json().entities[0].linkedNodeId, null);
    assert.equal(g1.json().entities[0].name, 'Entity ds_1');
  } finally {
    await ctx.app.close();
    await new Promise<void>((resolve) => daemon.close(() => resolve()));
    tmp.cleanup();
  }
});

test('Copilot M6 API: legacy single-column PK DB migrates cleanly on boot and isolates Session 2 cue_1/ent_1 + PATCH/create-node', async () => {
  const tmp = makeTempEnv();
  const dbPath = path.join(tmp.base, 'legacy-adstratica.sqlite');
  const legacyNow = Date.now() - 60_000;

  // Pre-create a legacy single-column PK database with Session 1 rows (cue_1, ent_1)
  const seedDb = new DatabaseSync(dbPath);
  seedDb.exec(`
    CREATE TABLE copilot_sessions (
      id TEXT PRIMARY KEY,
      daemon_session_id TEXT,
      profile_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'auto',
      audio_source TEXT NOT NULL DEFAULT 'client_stream',
      vault_note_path TEXT,
      layer_id TEXT,
      context_text TEXT NOT NULL DEFAULT '',
      referenced_paths_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      started_at_ms INTEGER NOT NULL,
      stopped_at_ms INTEGER
    );
    CREATE TABLE copilot_cues (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'cue',
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_dismissed INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE copilot_entities (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      entity_type TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      linked_note_path TEXT,
      linked_node_id TEXT,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX idx_copilot_cues_session ON copilot_cues(session_id, created_at_ms);
    CREATE INDEX idx_copilot_entities_session ON copilot_entities(session_id, created_at_ms);
  `);
  seedDb
    .prepare(
      `INSERT INTO copilot_sessions (id, daemon_session_id, profile_id, title, language, audio_source, status, started_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('sess_legacy_1', 'ds_legacy_1', 'ttrpg-session', 'Legacy Session 1', 'en', 'client_stream', 'stopped', legacyNow);
  seedDb
    .prepare(
      `INSERT INTO copilot_cues (id, session_id, category, title, body, is_pinned, is_dismissed, created_at_ms)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
    )
    .run('cue_1', 'sess_legacy_1', 'cue', 'Legacy Cue 1', 'Legacy Body 1', legacyNow);
  seedDb
    .prepare(
      `INSERT INTO copilot_entities (id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms)
       VALUES (?, ?, ?, '[]', ?, ?, NULL, NULL, ?)`,
    )
    .run('ent_1', 'sess_legacy_1', 'Legacy Entity 1', 'Concept', 'Legacy Summary 1', legacyNow);
  seedDb.close();

  const daemonToken = 'legacy-pk-daemon-token-0123456789';
  const daemon = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${daemonToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const url = req.url ?? '/';
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (url === '/profiles' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ profiles: [] }));
        return;
      }
      if (url === '/sessions' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: 'ds_legacy_2', status: 'active' }));
        return;
      }
      if (url === '/sessions/ds_legacy_2/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`event: status\ndata: ${JSON.stringify({ sessionId: 'ds_legacy_2', status: 'active' })}\n\n`);
        res.end();
        return;
      }
      if (url === '/sessions/ds_legacy_2/flush' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'flushed',
            notes: '- Session 2 migrated notes',
            cues: [{ id: 'cue_1', category: 'cue', title: 'Session 2 Cue', text: 'Session 2 Cue Body' }],
            entities: [{ id: 'ent_1', name: 'Session 2 Entity', type: 'Concept', aliases: [], summary: 'Session 2 Summary' }],
          }),
        );
        return;
      }
      if (url === '/sessions/ds_legacy_2/stop' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'stopped' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', () => resolve()));
  const daemonAddr = daemon.address() as { port: number };
  const daemonUrl = `http://127.0.0.1:${daemonAddr.port}`;

  const ctx = await buildServer({
    dbPath,
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });

  try {
    // Verify schema migration converted PKs to (session_id, id) and preserved indexes
    for (const tbl of ['copilot_cues', 'copilot_entities']) {
      const cols = ctx.db.prepare(`PRAGMA table_info(${tbl})`).all() as Array<{ name: string; pk: number }>;
      const idCol = cols.find((c) => c.name === 'id');
      const sessCol = cols.find((c) => c.name === 'session_id');
      assert.ok(idCol && idCol.pk > 0, `${tbl}.id should be part of PK`);
      assert.ok(sessCol && sessCol.pk > 0, `${tbl}.session_id should be part of composite PK`);
      const idx = ctx.db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`)
        .get(`idx_${tbl}_session`) as { name: string } | undefined;
      assert.ok(idx, `Expected index idx_${tbl}_session to exist after migration`);
    }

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
    const authHeader = { authorization: `Bearer ${setupRes.json().token as string}` };

    // Confirm legacy Session 1 rows survived migration
    const s1Get = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/copilot/sessions/sess_legacy_1',
      headers: authHeader,
    });
    assert.equal(s1Get.statusCode, 200);
    assert.equal(s1Get.json().cues.length, 1);
    assert.equal(s1Get.json().cues[0].title, 'Legacy Cue 1');
    assert.equal(s1Get.json().entities.length, 1);
    assert.equal(s1Get.json().entities[0].name, 'Legacy Entity 1');

    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: { daemonUrl, token: daemonToken },
    });

    const s2Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'en' },
    });
    assert.equal(s2Res.statusCode, 201);
    const sid2 = s2Res.json().sessionId as string;

    const fl2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid2}/flush`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(fl2.statusCode, 200);
    const fl2Body = fl2.json();
    assert.equal(fl2Body.cues.length, 1);
    assert.equal(fl2Body.entities.length, 1);
    const cue2Id = fl2Body.cues[0].id as string;
    const ent2Id = fl2Body.entities[0].id as string;

    // create-node on Session 2's entity returns 201 without mutating Session 1's entity
    const node2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid2}/entities/${ent2Id}/create-node`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(node2.statusCode, 201);

    // PATCH Session 2's cue (isPinned: true) without mutating Session 1's cue
    const patch2 = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/copilot/sessions/${sid2}/cues/${cue2Id}`,
      headers: authHeader,
      payload: { isPinned: true },
    });
    assert.equal(patch2.statusCode, 200);
    assert.equal(patch2.json().isPinned, true);

    const s1After = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/copilot/sessions/sess_legacy_1',
      headers: authHeader,
    });
    assert.equal(s1After.statusCode, 200);
    assert.equal(s1After.json().entities[0].linkedNodeId, null);
    assert.equal(s1After.json().entities[0].name, 'Legacy Entity 1');
    assert.equal(s1After.json().cues[0].isPinned, false);
    assert.equal(s1After.json().cues[0].title, 'Legacy Cue 1');

    // DELETE Session 2's cue without affecting Session 1's cue
    const del2 = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/copilot/sessions/${sid2}/cues/${cue2Id}`,
      headers: authHeader,
    });
    assert.equal(del2.statusCode, 200);
    const s1AfterDel = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/copilot/sessions/sess_legacy_1',
      headers: authHeader,
    });
    assert.equal(s1AfterDel.json().cues.length, 1);
  } finally {
    await ctx.app.close();
    await new Promise<void>((resolve) => daemon.close(() => resolve()));
    tmp.cleanup();
  }
});

test('Copilot M6 API: persistDaemonCueAndEntityLists non-IGNORE UNIQUE fallback scopes Session 2 rows on unmigrated legacy single-PK DB', () => {
  const legacyDb = new DatabaseSync(':memory:');
  try {
    legacyDb.exec(`
      CREATE TABLE vault_notes (
        id INTEGER PRIMARY KEY,
        rel_path TEXT NOT NULL,
        title TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        is_deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE copilot_sessions (
        id TEXT PRIMARY KEY
      );
      CREATE TABLE copilot_cues (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'cue',
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_dismissed INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL
      );
      CREATE TABLE copilot_entities (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        entity_type TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        linked_note_path TEXT,
        linked_node_id TEXT,
        created_at_ms INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    legacyDb.prepare(`INSERT INTO copilot_sessions (id) VALUES (?)`).run('sess_1');
    legacyDb.prepare(`INSERT INTO copilot_sessions (id) VALUES (?)`).run('sess_2');
    legacyDb
      .prepare(
        `INSERT INTO copilot_cues (id, session_id, category, title, body, is_pinned, is_dismissed, created_at_ms)
         VALUES ('cue_1', 'sess_1', 'cue', 'S1 Cue', 'S1 Body', 0, 0, ?)`,
      )
      .run(now);
    legacyDb
      .prepare(
        `INSERT INTO copilot_entities (id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms)
         VALUES ('ent_1', 'sess_1', 'S1 Entity', '[]', 'Concept', 'S1 Summary', NULL, NULL, ?)`,
      )
      .run(now);

    // Directly exercise persistDaemonCueAndEntityLists WITHOUT initCopilotSchema migration:
    // removing OR IGNORE causes SQLite UNIQUE conflict on cue_1/ent_1 -> catch fallback inserts sess_2_cue_1/sess_2_ent_1
    const first = persistDaemonCueAndEntityLists(
      legacyDb,
      'sess_2',
      [{ id: 'cue_1', category: 'cue', title: 'S2 Cue', text: 'S2 Body' }],
      [{ id: 'ent_1', name: 'S2 Entity', type: 'Concept', aliases: [], summary: 'S2 Summary' }],
    );
    assert.equal(first.cues.length, 1);
    assert.equal(first.cues[0]?.id, 'sess_2_cue_1');
    assert.equal(first.cues[0]?.title, 'S2 Cue');
    assert.equal(first.entities.length, 1);
    assert.equal(first.entities[0]?.id, 'sess_2_ent_1');
    assert.equal(first.entities[0]?.name, 'S2 Entity');

    // Second call with same cue_1/ent_1 in sess_2 must remain idempotent via (id = ? OR id = ?) AND session_id = ?
    const second = persistDaemonCueAndEntityLists(
      legacyDb,
      'sess_2',
      [{ id: 'cue_1', category: 'cue', title: 'S2 Cue', text: 'S2 Body' }],
      [{ id: 'ent_1', name: 'S2 Entity', type: 'Concept', aliases: [], summary: 'S2 Summary' }],
    );
    assert.equal(second.cues.length, 1);
    assert.equal(second.entities.length, 1);

    // Verify Session 1 rows remain completely untouched
    const s1Cue = legacyDb
      .prepare(`SELECT id, title, is_pinned FROM copilot_cues WHERE session_id = 'sess_1'`)
      .get() as { id: string; title: string; is_pinned: number };
    assert.equal(s1Cue.id, 'cue_1');
    assert.equal(s1Cue.title, 'S1 Cue');
    assert.equal(s1Cue.is_pinned, 0);

    const s1Ent = legacyDb
      .prepare(`SELECT id, name, linked_node_id FROM copilot_entities WHERE session_id = 'sess_1'`)
      .get() as { id: string; name: string; linked_node_id: string | null };
    assert.equal(s1Ent.id, 'ent_1');
    assert.equal(s1Ent.name, 'S1 Entity');
    assert.equal(s1Ent.linked_node_id, null);
  } finally {
    legacyDb.close();
  }
});

test('Copilot M6 API: ADV-02 SSE CORS headers, ADV-03 stopped-session audio rejection, ADV-09 CSPRNG entity IDs, and ADV-10 config URL guard', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const whisper = await startMockWhisperServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = ctx.app.server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // ADV-10: Copilot config rejects cloud metadata / link-local URLs while allowing 127.0.0.1 & localhost
    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:169.254.169.254]:8765',
      'http://[fe80::1]:8765',
      'http://[fd00:ec2::254]/',
    ]) {
      const badDaemonCfg = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/copilot/config',
        headers: authHeader,
        payload: { daemonUrl: badUrl },
      });
      assert.equal(badDaemonCfg.statusCode, 400, `Expected 400 for daemonUrl=${badUrl}`);

      const badWhisperCfg = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/copilot/config',
        headers: authHeader,
        payload: { whisperUrl: badUrl },
      });
      assert.equal(badWhisperCfg.statusCode, 400, `Expected 400 for whisperUrl=${badUrl}`);
    }

    const okCfg = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/copilot/config',
      headers: authHeader,
      payload: {
        daemonUrl: 'http://127.0.0.1:59998',
        tokenPath: path.join(tmp.base, 'missing-daemon-token'),
        whisperUrl: whisper.url,
      },
    });
    assert.equal(okCfg.statusCode, 200);

    const createSess = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/copilot/sessions',
      headers: authHeader,
      payload: { profileId: 'ttrpg-session', language: 'en' },
    });
    assert.equal(createSess.statusCode, 201);
    const sid = createSess.json().sessionId as string;

    // ADV-02: Hijacked SSE /sessions/:id/events propagates Access-Control-Allow-Origin and Vary for allowed origins
    for (const allowedOrigin of ['http://localhost:5173', 'tauri://localhost']) {
      const sseCtrl = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sid}/events`, {
        headers: { ...authHeader, Origin: allowedOrigin },
        signal: sseCtrl.signal,
      });
      assert.equal(sseRes.status, 200);
      assert.equal(sseRes.headers.get('access-control-allow-origin'), allowedOrigin);
      assert.ok((sseRes.headers.get('vary') ?? '').toLowerCase().includes('origin'));
      sseCtrl.abort();
      await sseRes.body?.cancel().catch(() => {});
    }

    const disallowedCtrl = new AbortController();
    const disallowedRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sid}/events`, {
      headers: { ...authHeader, Origin: 'https://evil.example' },
      signal: disallowedCtrl.signal,
    });
    assert.equal(disallowedRes.status, 200);
    assert.equal(disallowedRes.headers.get('access-control-allow-origin'), null);
    assert.ok((disallowedRes.headers.get('vary') ?? '').toLowerCase().includes('origin'));
    disallowedCtrl.abort();
    await disallowedRes.body?.cancel().catch(() => {});

    // ADV-09: Fallback entity ID uses crypto.randomUUID(), never Math.random() / "ent_"
    const origRandom = Math.random;
    Math.random = () => 0;
    try {
      const entRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/copilot/sessions/${sid}/entities/new/create-node`,
        headers: authHeader,
        payload: { name: 'CSPRNG Relic', entityType: 'Item', summary: 'Securely identified' },
      });
      assert.equal(entRes.statusCode, 201);
      const entId = entRes.json().entity.id as string;
      assert.notEqual(entId, 'ent_');
      assert.match(entId, /^ent_[0-9a-f-]{12}$/);
    } finally {
      Math.random = origRandom;
    }

    // ADV-03: Stopped session immediately rejects POST /audio (409) and WS binary audio (error 409) with 0 Whisper calls
    const stopRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/stop`,
      headers: authHeader,
      payload: {},
    });
    assert.equal(stopRes.statusCode, 200);
    const callsBefore = whisper.getCalls();

    const stoppedHttpAudio = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/copilot/sessions/${sid}/audio`,
      headers: { ...authHeader, 'content-type': 'application/octet-stream' },
      payload: makeTonePcm(0.4),
    });
    assert.equal(stoppedHttpAudio.statusCode, 409);
    assert.equal(whisper.getCalls(), callsBefore);

    const wsMessages: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${addr.port}/api/v1/copilot/sessions/${sid}/audio?token=${encodeURIComponent(token)}`,
      );
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        wsMessages.push(msg);
        if (msg.type === 'error' && msg.status === 409) {
          ws.close();
          resolve();
        }
      });
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('open', () => {
        ws.send(makeTonePcm(0.4));
      });
      setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out waiting for WS 409 error; got ${JSON.stringify(wsMessages)}`));
      }, 3000);
    });
    assert.ok(wsMessages.some((m) => m.type === 'error' && m.status === 409));
    assert.equal(whisper.getCalls(), callsBefore);
  } finally {
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }
});
