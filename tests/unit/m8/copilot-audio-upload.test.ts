import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import { probeAudioFileWithFfprobe } from '../../../apps/server/dist/modules/copilot/audioUpload.js';

// Audio jobs inherit this process's env: keep the Python copilot's claude fallback off so the
// failing mock agy really fails instead of calling the host's real `claude` CLI.
process.env.ADSTRATICA_LLM_FALLBACK = 'none';
// Never reach a real copilot daemon on the host (default 127.0.0.1:8765 + ~/.config token):
// these tests exercise the server-local batch pipeline with mock whisper/agy.
process.env.ADSTRATICA_COPILOT_URL = 'http://127.0.0.1:9';
process.env.ADSTRATICA_COPILOT_TOKEN_PATH = path.join(os.tmpdir(), 'adstratica-test-no-copilot-token');

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m8-audio-'));
  const vaultDir = path.join(base, 'vault');
  const ttrpgDir = path.join(base, 'ttrpg');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(ttrpgDir, { recursive: true });
  fs.writeFileSync(
    path.join(ttrpgDir, 'campaign-context.md'),
    '# Campaign Context\nLady Elara guards the Obsidian Gate.\n',
    'utf8',
  );
  return {
    base,
    vaultDir,
    ttrpgDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function listCopilotTempArtifacts(): string[] {
  const tmpDir = os.tmpdir();
  return fs
    .readdirSync(tmpDir)
    .filter(
      (name) =>
        name.startsWith('adstratica-copilot-upload-') ||
        name.startsWith('adstratica-copilot-batch-') ||
        name.startsWith('adstratica-daemon-upload-'),
    );
}

/**
 * Generate a real encoded audio fixture via /usr/bin/ffmpeg with alternating tone & silence segments.
 */
function generateFfmpegAudioFixture(
  outPath: string,
  codecArgs: string[],
  segments: Array<{ toneSec: number; silenceSec: number }> = [{ toneSec: 1.0, silenceSec: 0 }],
): string {
  const inputArgs: string[] = [];
  const filterInputs: string[] = [];
  let idx = 0;

  for (const seg of segments) {
    if (seg.toneSec > 0) {
      const freq = 440 + idx * 60;
      inputArgs.push(
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${freq}:sample_rate=22050:duration=${seg.toneSec}`,
      );
      filterInputs.push(`[${idx}:a]`);
      idx += 1;
    }
    if (seg.silenceSec > 0) {
      inputArgs.push('-f', 'lavfi', '-i', `anullsrc=r=22050:cl=mono:d=${seg.silenceSec}`);
      filterInputs.push(`[${idx}:a]`);
      idx += 1;
    }
  }

  const concatFilter = `${filterInputs.join('')}concat=n=${idx}:v=0:a=1[outa]`;
  execFileSync(
    '/usr/bin/ffmpeg',
    [
      '-y',
      '-v',
      'error',
      ...inputArgs,
      '-filter_complex',
      concatFilter,
      '-map',
      '[outa]',
      ...codecArgs,
      outPath,
    ],
    { timeout: 20_000 },
  );
  return outPath;
}

function createRecordingMockAgy(
  dir: string,
  mode: 'ok' | 'fail' = 'ok',
): { binPath: string; logPath: string } {
  const logPath = path.join(dir, `agy-calls-${mode}.jsonl`);
  const binPath = path.join(dir, `mock-agy-${mode}`);
  fs.writeFileSync(
    binPath,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const mIdx = args.indexOf('--model');
const model = mIdx !== -1 ? (args[mIdx + 1] || '') : '';
const pIdx = args.indexOf('-p');
const prompt = pIdx !== -1 ? (args[pIdx + 1] || '') : '';
const hasSchema = args.includes('--json-schema');
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ model, hasSchema, prompt }) + '\\n', 'utf8');
if (${JSON.stringify(mode)} === 'fail') {
  console.error('Simulated agy failure');
  process.exit(1);
}
if (hasSchema) {
  const structured = {
    notes: '- Professor derived the Fourier Transform properties and assigned Problem Set 4.',
    rollingSummary: 'Lecture covered Fourier Transform linearity and Problem Set 4.',
    cues: [{ category: 'study', title: 'Study Cue', text: 'Review Parseval theorem proof before Friday.' }],
    entities: [
      { name: 'Joseph Fourier', type: 'Concept', aliases: ['Fourier'], summary: 'Mathematician behind harmonic series.' },
      { name: 'Parseval Theorem', type: 'Theorem', aliases: ['Parseval Identity'], summary: 'Energy conservation in frequency domain.' },
    ],
  };
  console.log(JSON.stringify({ conversation_id: 'conv_m8_1', usage: { output_tokens: 35 }, structured_output: structured }));
} else {
  console.log(JSON.stringify({ conversation_id: 'conv_m8_1', usage: { output_tokens: 42 }, response: '## Lecture Recap\\n- Covered Fourier Transform and Parseval Theorem.' }));
}
`,
    'utf8',
  );
  fs.chmodSync(binPath, 0o755);
  return { binPath, logPath };
}

async function startMockWhisperServer() {
  let forceStatus: number | null = null;
  let delayMs = 0;
  const queuedTexts: string[] = [];
  let calls = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const respond = () => {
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
          const text =
            queuedTexts.shift() ?? `Chunk ${calls}: Joseph Fourier introduced the Fourier Transform.`;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text }));
          return;
        }
        res.writeHead(404);
        res.end();
      };
      if (delayMs > 0) {
        setTimeout(respond, delayMs);
      } else {
        respond();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    setForceStatus: (s: number | null) => {
      forceStatus = s;
    },
    setDelayMs: (ms: number) => {
      delayMs = ms;
    },
    queueTexts: (texts: string[]) => {
      queuedTexts.push(...texts);
    },
    getCalls: () => calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function setupListeningServer() {
  const tmp = makeTempEnv();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });
  await ctx.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = ctx.app.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'owner',
      displayName: 'Owner',
      password: 'SuperSecurePassword!2026',
    }),
  });
  assert.equal(setupRes.status, 201);
  const setupJson = (await setupRes.json()) as { token: string };
  return { tmp, ctx, baseUrl, token: setupJson.token };
}

function canRunLiveAgySmoke(): boolean {
  const agyBin = path.join(os.homedir(), '.local', 'bin', 'agy');
  const whisperModel = path.join(
    os.homedir(),
    '.local',
    'share',
    'ttrpg-copilot',
    'models',
    'ggml-large-v3-turbo-q5_0.bin',
  );
  if (
    !fs.existsSync(agyBin) ||
    !fs.existsSync('/usr/bin/whisper-server') ||
    !fs.existsSync(whisperModel) ||
    !fs.existsSync('/usr/bin/espeak-ng')
  ) {
    return false;
  }
  const cliDir = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const probeTarget = fs.existsSync(cliDir) ? cliDir : path.join(os.homedir(), '.gemini');
  try {
    fs.accessSync(probeTarget, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

test('Phase 6 Audio Upload: ffprobe accepts MP3/WAV/M4A/AAC/OGG/OPUS/FLAC/WebM, rejects non-audio/corrupt with 400, and streams >5 MiB while preserving 5 MiB JSON limit', async () => {
  const beforeTemps = new Set(listCopilotTempArtifacts());
  const { tmp, ctx, baseUrl, token } = await setupListeningServer();
  const whisper = await startMockWhisperServer();
  const mockAgy = createRecordingMockAgy(tmp.base, 'ok');

  try {
    // Configure mock whisper & agy
    const cfgRes = await fetch(`${baseUrl}/api/v1/copilot/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ whisperUrl: whisper.url, agyBin: mockAgy.binPath }),
    });
    assert.equal(cfgRes.status, 200);

    // 1. Validate all 8 required formats via ffprobe
    const fixtures: Array<[string, string[]]> = [
      ['fixture.mp3', ['-c:a', 'libmp3lame', '-b:a', '64k']],
      ['fixture.wav', ['-c:a', 'pcm_s16le']],
      ['fixture.m4a', ['-c:a', 'aac', '-b:a', '64k']],
      ['fixture.aac', ['-c:a', 'aac', '-b:a', '64k', '-f', 'adts']],
      ['fixture.ogg', ['-c:a', 'libvorbis', '-q:a', '2']],
      ['fixture.opus', ['-c:a', 'libopus', '-b:a', '48k']],
      ['fixture.flac', ['-c:a', 'flac']],
      ['fixture.webm', ['-c:a', 'libopus', '-b:a', '48k', '-f', 'webm']],
    ];
    for (const [fname, args] of fixtures) {
      const fpath = generateFfmpegAudioFixture(path.join(tmp.base, fname), args);
      const probed = await probeAudioFileWithFfprobe(fpath);
      assert.ok(probed.sampleRate > 0, `Expected positive sampleRate for ${fname}`);
      assert.ok(probed.channels > 0, `Expected positive channels for ${fname}`);
    }

    // 2. Reject non-audio text, corrupted header, and video-track WebM with HTTP 400 + immediate temp cleanup
    const badTextForm = new FormData();
    badTextForm.append(
      'file',
      new Blob(['Plain text masquerading as MP3'], { type: 'audio/mpeg' }),
      'not-audio.mp3',
    );
    const badTextRes = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: badTextForm,
    });
    assert.equal(badTextRes.status, 400);

    const corruptBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00', 'binary');
    const corruptForm = new FormData();
    corruptForm.append('file', new Blob([corruptBytes], { type: 'audio/wav' }), 'corrupt.wav');
    const corruptRes = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: corruptForm,
    });
    assert.equal(corruptRes.status, 400);

    const videoWebmPath = path.join(tmp.base, 'with-video.webm');
    execFileSync('/usr/bin/ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x64:d=0.4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=0.4',
      '-c:v',
      'libvpx',
      '-c:a',
      'libopus',
      videoWebmPath,
    ]);
    const videoForm = new FormData();
    videoForm.append(
      'file',
      new Blob([fs.readFileSync(videoWebmPath)], { type: 'video/webm' }),
      'with-video.webm',
    );
    const videoRes = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: videoForm,
    });
    assert.equal(videoRes.status, 400);

    // 3. Verify 5 MiB JSON body limit is strictly preserved on JSON routes (e.g. >5 MiB JSON -> 413)
    const hugeJson = JSON.stringify({
      name: 'Oversized JSON',
      promptInstructions: 'X'.repeat(5 * 1024 * 1024 + 64 * 1024),
    });
    const hugeJsonRes = await fetch(`${baseUrl}/api/v1/copilot/profiles`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: hugeJson,
    });
    assert.equal(hugeJsonRes.status, 413);

    // 4. Verify >6 MiB WAV multipart upload streams cleanly (> 5 MiB JSON limit!) and cleans up temp files
    const largeWavPath = path.join(tmp.base, 'large-6mb.wav');
    execFileSync('/usr/bin/ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=34',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      largeWavPath,
    ]);
    const largeStat = fs.statSync(largeWavPath);
    assert.ok(largeStat.size > 6 * 1024 * 1024, `Expected >6 MiB WAV, got ${largeStat.size}`);

    const sessCreate = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ profileId: 'school-lecture', audioSource: 'file_upload' }),
    });
    assert.equal(sessCreate.status, 201);
    const createdSess = (await sessCreate.json()) as { sessionId: string };

    const largeForm = new FormData();
    largeForm.append(
      'file',
      new Blob([fs.readFileSync(largeWavPath)], { type: 'audio/wav' }),
      'large-6mb.wav',
    );
    const largeUploadRes = await fetch(
      `${baseUrl}/api/v1/copilot/sessions/${createdSess.sessionId}/upload-audio`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: largeForm,
      },
    );
    assert.equal(largeUploadRes.status, 202);
    const largeJob = (await largeUploadRes.json()) as { jobId: string; sessionId: string };
    assert.ok(largeJob.jobId.startsWith('job_'));

    // Wait for job completion
    const deadline = Date.now() + 20_000;
    let jobState: { status?: string; stage?: string } = {};
    while (Date.now() < deadline) {
      const r = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${largeJob.sessionId}/jobs/${largeJob.jobId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      jobState = (await r.json()) as typeof jobState;
      if (jobState.status && jobState.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(jobState.status, 'done');
    assert.equal(jobState.stage, 'done');
  } finally {
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }

  const leaked = listCopilotTempArtifacts().filter((name) => !beforeTemps.has(name));
  assert.deepEqual(leaked, [], `Leaked temp upload/batch artifacts: ${leaked.join(', ')}`);
});

test('Phase 6 Audio Upload: multi-chunk OGG/MP3 SSE progress, [HH:MM:SS] offsets, contextFolder, markerWriter note writes & entity dedupe/1-click Mind Space node', async () => {
  const beforeTemps = new Set(listCopilotTempArtifacts());
  const { tmp, ctx, baseUrl, token } = await setupListeningServer();
  const whisper = await startMockWhisperServer();
  const mockAgy = createRecordingMockAgy(tmp.base, 'ok');

  try {
    await fetch(`${baseUrl}/api/v1/copilot/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ whisperUrl: whisper.url, agyBin: mockAgy.binPath }),
    });

    // Seed target Mind Space note with user prose, context folder note, and existing entity note for dedupe
    const targetNotePath = 'sessions/fourier-lecture.md';
    await ctx.vaultService.upsertNote(
      targetNotePath,
      '# Fourier Lecture\n\nProfessor Sacred Intro Prose.\n',
    );
    await ctx.vaultService.upsertNote(
      'lectures/math/syllabus.md',
      '# Harmonic Analysis Syllabus\nWeek 4 covers Parseval Theorem.\n',
    );
    await ctx.vaultService.upsertNote(
      'people/Fourier.md',
      '---\ntitle: Joseph Fourier\naliases:\n  - "Baron Fourier"\n---\n\nBio of Joseph Fourier.\n',
    );

    // Generate 3-segment OGG fixture (each segment 1.6s tone + 0.9s silence) -> 3 chunks at maxChunkSec=2.3
    const oggFixture = generateFfmpegAudioFixture(
      path.join(tmp.base, 'lecture.ogg'),
      ['-c:a', 'libvorbis', '-q:a', '2'],
      [
        { toneSec: 1.6, silenceSec: 0.9 },
        { toneSec: 1.6, silenceSec: 0.9 },
        { toneSec: 1.6, silenceSec: 0.0 },
      ],
    );
    whisper.queueTexts([
      'First part: definition of the Fourier series.',
      'Second part: linearity of the Fourier Transform.',
      'Third part: proof of Parseval Theorem.',
    ]);

    // Pre-create session and open SSE stream BEFORE uploading so we capture every live progress stage
    const sRes = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        profileId: 'school-lecture',
        language: 'en',
        audioSource: 'file_upload',
        targetNotePath,
        contextFolder: 'lectures/math',
        includeTtrpgContext: false,
      }),
    });
    assert.equal(sRes.status, 201);
    const { sessionId } = (await sRes.json()) as { sessionId: string };

    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sessionId}/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);

    const observedStages: string[] = [];
    const observedTranscripts: string[] = [];
    let sawNotes = false;
    let sawCues = false;
    let sawEntities = false;
    let sawRecap = false;
    let maxTotalChunks = 0;

    const sseLoop = (async () => {
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const blocks = buf.split('\n\n');
          buf = blocks.pop() ?? '';
          for (const block of blocks) {
            let ev = '';
            const dataLines: string[] = [];
            for (const ln of block.split('\n')) {
              if (ln.startsWith('event:')) ev = ln.slice(6).trim();
              else if (ln.startsWith('data:')) dataLines.push(ln.slice(5).trimStart());
            }
            if (!dataLines.length) continue;
            const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
            if (ev === 'progress') {
              const stage = String(payload.stage ?? '');
              if (observedStages.at(-1) !== stage) {
                observedStages.push(stage);
              }
              if (typeof payload.totalChunks === 'number' && payload.totalChunks > maxTotalChunks) {
                maxTotalChunks = payload.totalChunks;
              }
              if (stage === 'done') {
                return;
              }
            } else if (ev === 'transcript') {
              const t = String(payload.text ?? '');
              if (t) observedTranscripts.push(t);
            } else if (ev === 'notes') {
              sawNotes = true;
            } else if (ev === 'cues') {
              sawCues = true;
            } else if (ev === 'entities') {
              sawEntities = true;
            } else if (ev === 'recap') {
              sawRecap = true;
            }
          }
        }
      } catch {
        // aborted
      }
    })();

    const form = new FormData();
    form.append('maxChunkSec', '2.3');
    form.append(
      'file',
      new Blob([fs.readFileSync(oggFixture)], { type: 'audio/ogg' }),
      'lecture.ogg',
    );
    const upRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sessionId}/upload-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(upRes.status, 202);
    const upJson = (await upRes.json()) as { jobId: string; sessionId: string };
    assert.equal(upJson.sessionId, sessionId);

    await Promise.race([
      sseLoop,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Timed out waiting for SSE done; stages=${observedStages}`)), 20_000),
      ),
    ]);
    sseAbort.abort();

    // Verify full SSE stage lifecycle
    for (const expectedStage of ['decoding', 'transcribing', 'analyzing', 'recapping', 'done']) {
      assert.ok(
        observedStages.includes(expectedStage),
        `Missing stage '${expectedStage}' in ${JSON.stringify(observedStages)}`,
      );
    }
    assert.equal(maxTotalChunks, 3);
    assert.equal(observedTranscripts.length, 3);
    assert.match(observedTranscripts[0]!, /^\[00:00:00\] First part:/);
    assert.match(observedTranscripts[1]!, /^\[00:00:0[23]\] Second part:/);
    assert.match(observedTranscripts[2]!, /^\[00:00:0[456]\] Third part:/);
    assert.equal(sawNotes, true);
    assert.equal(sawCues, true);
    assert.equal(sawEntities, true);
    assert.equal(sawRecap, true);

    // Verify contextFolder content was fed to agy
    const agyCalls = fs
      .readFileSync(mockAgy.logPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { model: string; hasSchema: boolean; prompt: string });
    assert.ok(agyCalls.some((c) => c.hasSchema && c.prompt.includes('Harmonic Analysis Syllabus')));
    assert.ok(agyCalls.some((c) => !c.hasSchema && c.model === 'gemini-4-neon-medium'));

    // Verify markerWriter safely wrote COPILOT_NOTES & COPILOT_RECAP without touching user prose
    const updatedNote = ctx.vaultService.getNote(targetNotePath)!;
    assert.ok(updatedNote.rawMarkdown.includes('Professor Sacred Intro Prose.'));
    assert.ok(updatedNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_NOTES:START -->'));
    assert.ok(updatedNote.rawMarkdown.includes('Fourier Transform properties'));
    assert.ok(updatedNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_NOTES:END -->'));
    assert.ok(updatedNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_RECAP:START -->'));
    assert.ok(updatedNote.rawMarkdown.includes('Lecture Recap'));
    assert.ok(updatedNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_RECAP:END -->'));

    // Verify entity dedupe against people/Fourier.md and 1-click Mind Space creation for Parseval Theorem
    const detailRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sessionId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      entities: Array<{ id: string; name: string; duplicate: boolean; linkedNotePath: string | null }>;
    };
    const fourierEnt = detail.entities.find((e) => e.name === 'Joseph Fourier');
    const parsevalEnt = detail.entities.find((e) => e.name === 'Parseval Theorem');
    assert.ok(fourierEnt, 'Expected Joseph Fourier entity');
    assert.equal(fourierEnt.duplicate, true);
    assert.equal(fourierEnt.linkedNotePath, 'people/Fourier.md');
    assert.ok(parsevalEnt, 'Expected Parseval Theorem entity');
    assert.equal(parsevalEnt.duplicate, false);

    const createNodeRes = await fetch(
      `${baseUrl}/api/v1/copilot/sessions/${sessionId}/entities/${parsevalEnt.id}/create-node`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(createNodeRes.status, 201);
    const createdNode = (await createNodeRes.json()) as { created: boolean; notePath: string };
    assert.equal(createdNode.created, true);
    assert.ok(ctx.vaultService.getNote(createdNode.notePath) !== null);
  } finally {
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }

  const leaked = listCopilotTempArtifacts().filter((name) => !beforeTemps.has(name));
  assert.deepEqual(leaked, [], `Leaked temp upload/batch artifacts: ${leaked.join(', ')}`);
});

test('Phase 6 Audio Upload: cleans up temp files on failure AND cancel without fabricating synthetic outputs', async () => {
  const beforeTemps = new Set(listCopilotTempArtifacts());
  const { tmp, ctx, baseUrl, token } = await setupListeningServer();
  const whisper = await startMockWhisperServer();
  const failAgy = createRecordingMockAgy(tmp.base, 'fail');

  try {
    await fetch(`${baseUrl}/api/v1/copilot/config`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ whisperUrl: whisper.url, agyBin: failAgy.binPath }),
    });

    const mp3Path = generateFfmpegAudioFixture(
      path.join(tmp.base, 'fail-case.mp3'),
      ['-c:a', 'libmp3lame', '-b:a', '64k'],
      [{ toneSec: 1.2, silenceSec: 0 }],
    );

    // 1. Failing agy -> job status 'failed', structured error, zero fabricated notes/recap, temp files deleted
    const failForm = new FormData();
    failForm.append('profileId', 'meeting');
    failForm.append(
      'file',
      new Blob([fs.readFileSync(mp3Path)], { type: 'audio/mpeg' }),
      'fail-case.mp3',
    );
    const failUp = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: failForm,
    });
    assert.equal(failUp.status, 202);
    const failJob = (await failUp.json()) as { jobId: string; sessionId: string };

    const failDeadline = Date.now() + 15_000;
    let failProgress: { status?: string; error?: string } = {};
    while (Date.now() < failDeadline) {
      const r = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${failJob.sessionId}/jobs/${failJob.jobId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      failProgress = (await r.json()) as typeof failProgress;
      if (failProgress.status && failProgress.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(failProgress.status, 'failed');
    assert.ok(failProgress.error && failProgress.error.length > 0);

    const failSessRes = await fetch(
      `${baseUrl}/api/v1/copilot/sessions/${failJob.sessionId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const failDetail = (await failSessRes.json()) as { notes: string; recapMarkdown: string };
    assert.equal(failDetail.notes, '');
    assert.equal(failDetail.recapMarkdown, '');

    // 2. Cancel mid-transcription -> job status 'cancelled' and temp files deleted immediately
    whisper.setDelayMs(800);
    const multiWavPath = generateFfmpegAudioFixture(
      path.join(tmp.base, 'cancel-case.wav'),
      ['-c:a', 'pcm_s16le'],
      [
        { toneSec: 1.5, silenceSec: 0.8 },
        { toneSec: 1.5, silenceSec: 0.8 },
        { toneSec: 1.5, silenceSec: 0 },
      ],
    );
    const cancelForm = new FormData();
    cancelForm.append('maxChunkSec', '2.0');
    cancelForm.append(
      'file',
      new Blob([fs.readFileSync(multiWavPath)], { type: 'audio/wav' }),
      'cancel-case.wav',
    );
    const cancelUp = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: cancelForm,
    });
    assert.equal(cancelUp.status, 202);
    const cancelJob = (await cancelUp.json()) as { jobId: string; sessionId: string };

    await new Promise((r) => setTimeout(r, 200));
    const cancelRes = await fetch(
      `${baseUrl}/api/v1/copilot/sessions/${cancelJob.sessionId}/jobs/${cancelJob.jobId}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      },
    );
    whisper.setDelayMs(0);
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { cancelled: boolean; status: string };
    assert.equal(cancelJson.cancelled, true);
    assert.equal(cancelJson.status, 'cancelled');
  } finally {
    await ctx.app.close();
    await whisper.close();
    tmp.cleanup();
  }

  const leaked = listCopilotTempArtifacts().filter((name) => !beforeTemps.has(name));
  assert.deepEqual(leaked, [], `Leaked temp upload/batch artifacts: ${leaked.join(', ')}`);
});

test(
  'Phase 6 Audio Upload: live GPU whisper-server + /home/prime/.local/bin/agy end-to-end smoke test',
  { skip: !canRunLiveAgySmoke() && 'agy state dir is read-only in sandbox' },
  async () => {
    const beforeTemps = new Set(listCopilotTempArtifacts());
    const { tmp, ctx, baseUrl, token } = await setupListeningServer();

    try {
      const rawSpeechWav = path.join(tmp.base, 'live-speech.wav');
      const speechMp3 = path.join(tmp.base, 'live-speech.mp3');
      execFileSync('/usr/bin/espeak-ng', [
        '-s',
        '145',
        '-w',
        rawSpeechWav,
        'Archmage Solen met Lady Elara at the Obsidian Gate to unlock the Brass Astrolabe.',
      ]);
      execFileSync('/usr/bin/ffmpeg', [
        '-y',
        '-v',
        'error',
        '-i',
        rawSpeechWav,
        '-c:a',
        'libmp3lame',
        '-b:a',
        '96k',
        speechMp3,
      ]);

      const targetNotePath = 'sessions/live-smoke.md';
      await ctx.vaultService.upsertNote(targetNotePath, '# Live Smoke Session\n\nKeep this header.\n');

      const form = new FormData();
      form.append('profileId', 'ttrpg-session');
      form.append('language', 'en');
      form.append('targetNotePath', targetNotePath);
      form.append(
        'file',
        new Blob([fs.readFileSync(speechMp3)], { type: 'audio/mpeg' }),
        'live-speech.mp3',
      );

      const upRes = await fetch(`${baseUrl}/api/v1/copilot/analyze-audio`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      assert.equal(upRes.status, 202);
      const { jobId, sessionId } = (await upRes.json()) as { jobId: string; sessionId: string };

      const deadline = Date.now() + 180_000;
      let progress: { status?: string; stage?: string; error?: string } = {};
      while (Date.now() < deadline) {
        const r = await fetch(
          `${baseUrl}/api/v1/copilot/sessions/${sessionId}/jobs/${jobId}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        progress = (await r.json()) as typeof progress;
        if (progress.status && progress.status !== 'running') break;
        await new Promise((r) => setTimeout(r, 250));
      }

      assert.equal(progress.status, 'done', `Live smoke failed: ${JSON.stringify(progress)}`);
      assert.equal(progress.stage, 'done');

      const detailRes = await fetch(`${baseUrl}/api/v1/copilot/sessions/${sessionId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const detail = (await detailRes.json()) as {
        transcript: Array<{ text: string }>;
        notes: string;
        recapMarkdown: string;
      };
      assert.ok(detail.transcript.length >= 1);
      assert.match(detail.transcript[0]!.text, /^\[\d{2}:\d{2}:\d{2}\]/);
      assert.ok(
        detail.transcript.some(
          (t) =>
            t.text.toLowerCase().includes('gate') || t.text.toLowerCase().includes('astrolabe'),
        ),
        `Unexpected live Whisper transcript: ${JSON.stringify(detail.transcript)}`,
      );
      assert.ok(detail.notes.trim().length > 10);
      assert.ok(detail.recapMarkdown.trim().length > 20);

      const smokeNote = ctx.vaultService.getNote(targetNotePath)!;
      assert.ok(smokeNote.rawMarkdown.includes('Keep this header.'));
      assert.ok(smokeNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_NOTES:START -->'));
      assert.ok(smokeNote.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_RECAP:START -->'));
    } finally {
      await ctx.app.close();
      tmp.cleanup();
    }

    const leaked = listCopilotTempArtifacts().filter((name) => !beforeTemps.has(name));
    assert.deepEqual(leaked, []);
  },
);
