import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { CopilotConfigDto, CopilotConfigUpdateRequest } from '@adstratica/shared';
import { UnsafeServerUrlError, validateSafeServerUrl } from '../../security/urlGuard.js';

const execFileAsync = promisify(execFile);

const HALLUCINATION_EXACT = new Set([
  '',
  'you',
  'you.',
  'thank you.',
  'thanks for watching.',
  'thanks for watching!',
  'bye.',
  'bye!',
  '...',
  '.',
]);
const HALLUCINATION_RE = /^\s*(\[.*?\]|\(.*?\)|♪+|\.+|[?!.,\-\s]+)\s*$/i;

export function isHallucinationText(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return true;
  if (HALLUCINATION_EXACT.has(cleaned.toLowerCase())) return true;
  return HALLUCINATION_RE.test(cleaned);
}

export function computeRmsS16le(pcm: Uint8Array): number {
  if (pcm.byteLength < 2) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const count = Math.floor(pcm.byteLength / 2);
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const s = view.getInt16(i * 2, true);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / count);
}

/**
 * Extracts raw 16kHz mono s16le PCM bytes from raw PCM, WAV, or JSON base64 strictly in RAM.
 */
export function extractPcmInMemory(
  raw: Buffer,
  contentType: string,
): { ok: true; pcm: Buffer } | { ok: false; error: string } {
  const ct = (contentType || '').toLowerCase();
  let buf = raw;
  if (ct.includes('application/json')) {
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'JSON audio payload must be an object' };
      }
      const obj = parsed as Record<string, unknown>;
      const rawB64 = obj.pcmBase64 ?? obj.audioBase64;
      if (typeof rawB64 !== 'string' || !rawB64.trim()) {
        return { ok: false, error: 'Missing pcmBase64/audioBase64' };
      }
      const b64 = rawB64.trim();
      if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
        return { ok: false, error: 'Invalid base64 audio payload' };
      }
      buf = Buffer.from(b64, 'base64');
    } catch {
      return { ok: false, error: 'Malformed JSON audio payload' };
    }
  }

  if (buf.byteLength === 0) {
    return { ok: false, error: 'Empty audio payload' };
  }

  if (
    buf.byteLength >= 44 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    // Parse RIFF chunks in-memory to locate 'data'
    let offset = 12;
    while (offset + 8 <= buf.byteLength) {
      const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
      const chunkSize = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      if (chunkId === 'data') {
        const pcm = buf.subarray(dataStart, Math.min(buf.byteLength, dataStart + chunkSize));
        if (pcm.byteLength === 0 || pcm.byteLength % 2 !== 0) {
          return { ok: false, error: 'Invalid WAV PCM data length' };
        }
        return { ok: true, pcm };
      }
      offset = dataStart + chunkSize + (chunkSize % 2);
    }
    return { ok: false, error: 'Missing data chunk in WAV container' };
  }

  if (buf.byteLength % 2 !== 0) {
    return { ok: false, error: 'Raw s16le PCM byte length must be even' };
  }
  return { ok: true, pcm: buf };
}

export function pcmToWavBufferInMemory(pcm: Uint8Array, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44);
  const dataLen = pcm.byteLength;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataLen, 40);
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

export class DaemonUpstreamError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const BATCH_JSON_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    notes: { type: 'string' },
    cues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          title: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['text'],
      },
    },
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['name', 'type'],
      },
    },
  },
  required: ['notes', 'cues', 'entities'],
});

export interface AgyBatchAnalysis {
  notes: string;
  cues: Array<{ category?: string; title?: string; text: string }>;
  entities: Array<{ name: string; type?: string; aliases?: string[]; summary?: string }>;
}

function parseMarkdownNotesAndRecs(text: string): { notes: string; recs: string } {
  const notesMatch = /###\s*Notes\s*([\s\S]*?)(?=###\s*Recommendations|$)/i.exec(text);
  const recsMatch = /###\s*Recommendations\s*([\s\S]*)/i.exec(text);
  if (!notesMatch && !recsMatch) {
    return { notes: '', recs: text.trim() };
  }
  return {
    notes: notesMatch?.[1]?.trim() ?? '',
    recs: recsMatch?.[1]?.trim() ?? '',
  };
}

function extractStructuredBatchPayload(rawOutput: unknown): AgyBatchAnalysis {
  if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) {
    const obj = rawOutput as Record<string, unknown>;
    return {
      notes: String(obj.notes ?? '').trim(),
      cues: Array.isArray(obj.cues)
        ? (obj.cues as AgyBatchAnalysis['cues'])
        : [],
      entities: Array.isArray(obj.entities)
        ? (obj.entities as AgyBatchAnalysis['entities'])
        : [],
    };
  }

  const text = String(rawOutput ?? '').trim();
  if (!text) {
    return { notes: '', cues: [], entities: [] };
  }

  const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  if (start !== -1) {
    try {
      const parsed = JSON.parse(candidate.slice(start)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if ('notes' in obj || 'cues' in obj || 'entities' in obj) {
          return {
            notes: String(obj.notes ?? '').trim(),
            cues: Array.isArray(obj.cues)
              ? (obj.cues as AgyBatchAnalysis['cues'])
              : [],
            entities: Array.isArray(obj.entities)
              ? (obj.entities as AgyBatchAnalysis['entities'])
              : [],
          };
        }
      }
    } catch {
      // fall through to markdown parser
    }
  }

  const { notes: parsedNotes, recs } = parseMarkdownNotesAndRecs(text);
  const notes = !parsedNotes && !recs ? text : parsedNotes;
  const cues: AgyBatchAnalysis['cues'] = [];
  if (recs && recs.toLowerCase() !== 'none') {
    for (const ln of recs.split('\n')) {
      const clean = ln.trim().replace(/^[-*•]+\s*/, '').trim();
      if (clean && clean.toLowerCase() !== 'none') {
        cues.push({ category: 'cue', title: 'Copilot Cue', text: clean });
      }
    }
  }
  return { notes, cues, entities: [] };
}

export interface RuntimeCopilotConfig {
  daemonUrl: string;
  tokenPath: string;
  tokenOverride: string | null;
  whisperUrl: string | null;
  agyBin: string | null;
}

export class CopilotDaemonBridge {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getConfig(): RuntimeCopilotConfig {
    const row = this.db
      .prepare(
        `SELECT daemon_url, token_path, token_override, whisper_url, agy_bin FROM copilot_config WHERE id = 1`,
      )
      .get() as
      | {
          daemon_url: string | null;
          token_path: string | null;
          token_override: string | null;
          whisper_url: string | null;
          agy_bin: string | null;
        }
      | undefined;

    const defaultTokenPath = path.join(os.homedir(), '.config', 'ttrpg-copilot', 'token');
    const daemonUrl =
      row?.daemon_url?.trim() ||
      process.env.ADSTRATICA_COPILOT_URL?.trim() ||
      'http://127.0.0.1:8765';
    const tokenPath =
      row?.token_path?.trim() ||
      process.env.ADSTRATICA_COPILOT_TOKEN_PATH?.trim() ||
      defaultTokenPath;
    const tokenOverride = row?.token_override?.trim() || null;
    const whisperUrl =
      row?.whisper_url?.trim() ||
      process.env.ADSTRATICA_WHISPER_URL?.trim() ||
      process.env.WHISPER_SERVER_URL?.trim() ||
      null;
    const agyBin = row?.agy_bin?.trim() || process.env.ADSTRATICA_AGY_BIN?.trim() || null;

    return {
      daemonUrl: daemonUrl.replace(/\/+$/, ''),
      tokenPath,
      tokenOverride,
      whisperUrl: whisperUrl ? whisperUrl.replace(/\/+$/, '') : null,
      agyBin,
    };
  }

  getConfigDto(): CopilotConfigDto {
    const cfg = this.getConfig();
    return {
      daemonUrl: cfg.daemonUrl,
      tokenPath: cfg.tokenPath,
      whisperUrl: cfg.whisperUrl,
      agyBin: cfg.agyBin,
      hasToken: Boolean(this.resolveToken(cfg)),
    };
  }

  updateConfig(patch: CopilotConfigUpdateRequest): CopilotConfigDto {
    const current = this.getConfig();
    const rawDaemonUrl = (patch.daemonUrl ?? patch.baseUrl ?? current.daemonUrl).trim().replace(/\/+$/, '');
    let daemonUrl: string;
    try {
      daemonUrl = validateSafeServerUrl(rawDaemonUrl, 'Copilot daemonUrl');
    } catch (err) {
      throw new DaemonUpstreamError(
        400,
        err instanceof UnsafeServerUrlError ? err.message : 'Invalid Copilot daemonUrl',
      );
    }
    const tokenPath = (patch.tokenPath ?? current.tokenPath).trim();
    const tokenOverride =
      patch.token !== undefined ? (patch.token ? patch.token.trim() : null) : current.tokenOverride;
    let whisperUrl: string | null;
    if (patch.whisperUrl !== undefined) {
      if (patch.whisperUrl && patch.whisperUrl.trim()) {
        try {
          whisperUrl = validateSafeServerUrl(patch.whisperUrl, 'Copilot whisperUrl');
        } catch (err) {
          throw new DaemonUpstreamError(
            400,
            err instanceof UnsafeServerUrlError ? err.message : 'Invalid Copilot whisperUrl',
          );
        }
      } else {
        whisperUrl = null;
      }
    } else {
      whisperUrl = current.whisperUrl;
    }
    const agyBin =
      patch.agyBin !== undefined
        ? patch.agyBin
          ? patch.agyBin.trim()
          : null
        : current.agyBin;

    this.db
      .prepare(
        `INSERT INTO copilot_config (id, daemon_url, token_path, token_override, whisper_url, agy_bin, updated_at_ms)
         VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           daemon_url = excluded.daemon_url,
           token_path = excluded.token_path,
           token_override = excluded.token_override,
           whisper_url = excluded.whisper_url,
           agy_bin = excluded.agy_bin,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(daemonUrl, tokenPath, tokenOverride, whisperUrl, agyBin, Date.now());

    return this.getConfigDto();
  }

  resolveToken(cfg = this.getConfig()): string | null {
    if (cfg.tokenOverride) return cfg.tokenOverride;
    try {
      if (cfg.tokenPath && fs.existsSync(cfg.tokenPath)) {
        const tok = fs.readFileSync(cfg.tokenPath, 'utf8').trim();
        return tok || null;
      }
    } catch {
      // ignore unreadable token path
    }
    return null;
  }

  async checkDaemonHealth(): Promise<{ reachable: boolean; payload?: Record<string, unknown> }> {
    const cfg = this.getConfig();
    const token = this.resolveToken(cfg);
    if (!token) return { reachable: false };
    try {
      const res = await fetch(`${cfg.daemonUrl}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return { reachable: false };
      const payload = (await res.json()) as Record<string, unknown>;
      return { reachable: true, payload };
    } catch {
      return { reachable: false };
    }
  }

  async requestDaemon<T = Record<string, unknown>>(
    endpoint: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<{ reached: boolean; status: number; data: T | null }> {
    const cfg = this.getConfig();
    const token = this.resolveToken(cfg);
    if (!token) {
      return { reached: false, status: 0, data: null };
    }
    const { timeoutMs, ...fetchInit } = init;
    const headers = new Headers(fetchInit.headers);
    headers.set('Authorization', `Bearer ${token}`);
    try {
      const res = await fetch(`${cfg.daemonUrl}${endpoint}`, {
        ...fetchInit,
        headers,
        signal: fetchInit.signal ?? AbortSignal.timeout(timeoutMs ?? 15000),
      });
      let data: T | null = null;
      try {
        data = (await res.json()) as T;
      } catch {
        data = null;
      }
      return { reached: true, status: res.status, data };
    } catch {
      return { reached: false, status: 0, data: null };
    }
  }

  async openDaemonSse(endpoint: string, signal: AbortSignal): Promise<Response | null> {
    const cfg = this.getConfig();
    const token = this.resolveToken(cfg);
    if (!token) return null;
    try {
      const res = await fetch(`${cfg.daemonUrl}${endpoint}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal,
      });
      if (!res.ok || !res.body) return null;
      return res;
    } catch {
      return null;
    }
  }

  async transcribeViaWhisperFallback(
    pcm: Uint8Array,
    language: string,
  ): Promise<string> {
    const cfg = this.getConfig();
    if (!cfg.whisperUrl) {
      throw new DaemonUpstreamError(
        503,
        'Neither Copilot daemon nor ADSTRATICA_WHISPER_URL is configured for transcription.',
      );
    }
    const wavBuf = pcmToWavBufferInMemory(pcm);
    const form = new FormData();
    form.append('temperature', '0.0');
    form.append('response_format', 'json');
    form.append('language', language || 'auto');
    form.append('file', new Blob([new Uint8Array(wavBuf)], { type: 'audio/wav' }), 'chunk.wav');

    const inferenceUrl = cfg.whisperUrl.endsWith('/inference')
      ? cfg.whisperUrl
      : `${cfg.whisperUrl}/inference`;

    let res: Response;
    try {
      res = await fetch(inferenceUrl, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) {
      throw new DaemonUpstreamError(
        502,
        `Whisper server unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!res.ok) {
      throw new DaemonUpstreamError(502, `Whisper upstream returned ${res.status}`);
    }
    const json = (await res.json()) as { text?: string };
    return String(json.text ?? '').trim();
  }

  private resolveAgyBinPath(): string {
    const cfg = this.getConfig();
    const agyBin = cfg.agyBin || path.join(os.homedir(), '.local', 'bin', 'agy');
    let isExecFile = false;
    try {
      const st = fs.statSync(agyBin);
      if (st.isFile()) {
        fs.accessSync(agyBin, fs.constants.X_OK);
        isExecFile = true;
      }
    } catch {
      isExecFile = false;
    }
    if (!isExecFile) {
      throw new DaemonUpstreamError(503, `Agy CLI not found or not executable at ${agyBin}`);
    }
    return agyBin;
  }

  private async invokeAgyRaw(
    prompt: string,
    opts: { model?: string; jsonSchema?: string; timeoutMs?: number } = {},
  ): Promise<Record<string, unknown>> {
    const agyBin = this.resolveAgyBinPath();
    const model = opts.model || 'gemini-4-hydrogen-medium';
    const args = [
      '--model',
      model,
      '--output-format',
      'json',
      '--disable-slash-commands',
      ...(opts.jsonSchema ? ['--json-schema', opts.jsonSchema] : []),
      '-p',
      prompt,
    ];

    let stdout: string;
    try {
      const res = await execFileAsync(agyBin, args, {
        timeout: opts.timeoutMs ?? 60000,
        maxBuffer: 4 * 1024 * 1024,
      });
      stdout = res.stdout;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new DaemonUpstreamError(502, `Agy CLI failed: ${msg}`);
    }

    const start = stdout.indexOf('{');
    if (start === -1) {
      throw new DaemonUpstreamError(502, 'Agy CLI returned empty or non-JSON output');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.slice(start));
    } catch {
      throw new DaemonUpstreamError(502, 'Agy CLI returned invalid JSON output');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DaemonUpstreamError(502, 'Agy CLI JSON output must be an object');
    }
    return parsed as Record<string, unknown>;
  }

  async invokeAgy(
    prompt: string,
    opts: { model?: string; timeoutMs?: number } = {},
  ): Promise<string> {
    const data = await this.invokeAgyRaw(prompt, opts);
    const reply = String(data.response ?? '').trim();
    if (!reply) {
      throw new DaemonUpstreamError(502, 'Agy CLI returned an empty response');
    }
    return reply;
  }

  async invokeAgyBatch(
    profile: {
      name: string;
      promptInstructions: string;
      outputSections: string[];
      entityTypes: string[];
      speakerLabels: string[];
      defaultModel: string;
    },
    lines: string[],
    contextText = '',
  ): Promise<AgyBatchAnalysis> {
    const chunk = lines.join('\n').trim();
    if (!chunk) {
      return { notes: '', cues: [], entities: [] };
    }
    const speakers = profile.speakerLabels.length ? profile.speakerLabels.join(', ') : '[Me], [Other]';
    const sections = profile.outputSections.length ? profile.outputSections.join(', ') : 'Notes, Cues';
    const entityTypes = profile.entityTypes.length ? profile.entityTypes.join(', ') : 'Concept';
    const ctxBlock = contextText ? `\n=== CONTEXT ===\n${contextText}\n=== END CONTEXT ===\n` : '';
    const prompt =
      `You are an Adstratica live audio copilot using profile '${profile.name}'.\n` +
      `Instructions: ${profile.promptInstructions}\n` +
      `Speaker labels: ${speakers}. Output sections: ${sections}. Entity types: ${entityTypes}.\n` +
      `Do NOT invoke any tools or inspect files. Respond in the same language as the transcript.\n` +
      `Return valid JSON matching the schema with 'notes' (concise markdown), 'cues' (1-3 actionable recommendations), ` +
      `and 'entities' (named concepts/NPCs/locations/items/tasks detected).\n` +
      `${ctxBlock}\n=== TRANSCRIPT BATCH ===\n${chunk}`;

    const data = await this.invokeAgyRaw(prompt, {
      model: profile.defaultModel || 'gemini-4-hydrogen-medium',
      jsonSchema: BATCH_JSON_SCHEMA,
      timeoutMs: 120000,
    });
    const payloadSource =
      data.structured_output !== undefined && data.structured_output !== null
        ? data.structured_output
        : (data.response ?? '');
    const analysis = extractStructuredBatchPayload(payloadSource);
    if (!analysis.notes && analysis.cues.length === 0 && analysis.entities.length === 0) {
      throw new DaemonUpstreamError(502, 'Agy CLI returned empty structured analysis');
    }
    return analysis;
  }
}
