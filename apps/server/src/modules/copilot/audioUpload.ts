import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { FastifyRequest } from 'fastify';
import type {
  CopilotAudioJobProgress,
  CopilotAudioJobStatus,
  CopilotAudioUploadStage,
  CopilotProfile,
} from '@adstratica/shared';

const execFileAsync = promisify(execFile);

export const MAX_AUDIO_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MiB
export const MAX_CHUNK_SECONDS = 90;

const ALLOWED_FORMAT_TOKENS = new Set([
  'mp3',
  'wav',
  'mov',
  'mp4',
  'm4a',
  'aac',
  'ogg',
  'opus',
  'flac',
  'webm',
  'matroska',
]);

const ALLOWED_EXACT_CODECS = new Set([
  'mp3',
  'mp3float',
  'mp2',
  'aac',
  'alac',
  'vorbis',
  'opus',
  'flac',
]);

const ALLOWED_CODEC_PREFIXES = ['pcm_', 'adpcm_'];

export class AudioUploadValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'INVALID_AUDIO') {
    super(message);
    this.name = 'AudioUploadValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ProbedAudioMetadata {
  formatName: string;
  codecName: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
}

export function resolveFfprobeBin(): string {
  if (fs.existsSync('/usr/bin/ffprobe')) return '/usr/bin/ffprobe';
  return 'ffprobe';
}

export function resolveFfmpegBin(): string {
  if (fs.existsSync('/usr/bin/ffmpeg')) return '/usr/bin/ffmpeg';
  return 'ffmpeg';
}

export function resolvePython3Bin(): string {
  if (fs.existsSync('/usr/bin/python3')) return '/usr/bin/python3';
  return 'python3';
}

export function resolveCopilotPythonRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', '..', '..', '..', '..', 'services', 'copilot'),
    path.resolve(process.cwd(), 'services', 'copilot'),
    path.join(os.homedir(), '.local', 'share', 'ttrpg-copilot'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'adstratica_copilot', 'batch_audio.py'))) {
      return dir;
    }
  }
  return candidates[0]!;
}

function isSupportedAudioCodec(codecName: string): boolean {
  const clean = codecName.trim().toLowerCase();
  if (!clean) return false;
  if (ALLOWED_EXACT_CODECS.has(clean)) return true;
  return ALLOWED_CODEC_PREFIXES.some((p) => clean.startsWith(p));
}

export async function probeAudioFileWithFfprobe(filePath: string): Promise<ProbedAudioMetadata> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new AudioUploadValidationError('Uploaded audio file does not exist');
  }
  if (!stat.isFile() || stat.size <= 0) {
    throw new AudioUploadValidationError('Uploaded audio file is empty');
  }

  const ffprobeBin = resolveFfprobeBin();
  const ffmpegBin = resolveFfmpegBin();

  let stdoutStr = '';
  try {
    const res = await execFileAsync(
      ffprobeBin,
      [
        '-v',
        'error',
        '-show_entries',
        'format=format_name,duration',
        '-show_entries',
        'stream=index,codec_type,codec_name,sample_rate,channels,duration:stream_disposition=attached_pic',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
    );
    stdoutStr = res.stdout;
  } catch (err) {
    const stderr = (err as { stderr?: string })?.stderr ?? '';
    const firstLine = String(stderr).trim().split('\n')[0] || 'unrecognized or corrupted media container';
    throw new AudioUploadValidationError(`Invalid or corrupted audio file: ${firstLine}`);
  }

  let parsed: {
    format?: { format_name?: string; duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      sample_rate?: string | number;
      channels?: number;
      duration?: string;
      disposition?: { attached_pic?: number };
    }>;
  };
  try {
    parsed = JSON.parse(stdoutStr) as typeof parsed;
  } catch {
    throw new AudioUploadValidationError('ffprobe returned malformed metadata');
  }

  const formatName = String(parsed.format?.format_name ?? '').trim().toLowerCase();
  const formatTokens = formatName
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!formatTokens.some((tok) => ALLOWED_FORMAT_TOKENS.has(tok))) {
    throw new AudioUploadValidationError(
      `Unsupported container format '${formatName || 'unknown'}'. Accepted: MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WebM.`,
    );
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audioStreams = [];
  for (const s of streams) {
    const ctype = String(s.codec_type ?? '').trim().toLowerCase();
    if (ctype === 'video') {
      if (Number(s.disposition?.attached_pic ?? 0) !== 1) {
        throw new AudioUploadValidationError(
          'Video files are not accepted; please upload an audio-only file.',
        );
      }
    } else if (ctype === 'audio') {
      audioStreams.push(s);
    }
  }

  if (audioStreams.length === 0) {
    throw new AudioUploadValidationError('File does not contain an audio stream');
  }

  const primary = audioStreams[0]!;
  const codecName = String(primary.codec_name ?? '').trim().toLowerCase();
  if (!isSupportedAudioCodec(codecName)) {
    throw new AudioUploadValidationError(
      `Unsupported audio codec '${codecName || 'unknown'}'. Accepted: MP3, WAV/PCM, AAC/M4A, OGG/Vorbis, OPUS, FLAC, WebM.`,
    );
  }

  const sampleRate = Number(primary.sample_rate ?? 0);
  const channels = Number(primary.channels ?? 0);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(channels) || channels <= 0) {
    throw new AudioUploadValidationError('Invalid audio stream parameters (sample_rate/channels)');
  }

  let durationSec = 0;
  for (const rawDur of [primary.duration, parsed.format?.duration]) {
    if (rawDur !== undefined && rawDur !== null) {
      const num = Number(rawDur);
      if (Number.isFinite(num) && num > 0) {
        durationSec = Math.round(num * 1000) / 1000;
        break;
      }
    }
  }

  // Decode up to 1 second of 16 kHz mono PCM to verify the stream is genuinely decodable and non-corrupt
  try {
    const decRes = await execFileAsync(
      ffmpegBin,
      [
        '-v',
        'error',
        '-xerror',
        '-nostdin',
        '-i',
        filePath,
        '-vn',
        '-t',
        '1',
        '-f',
        's16le',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-',
      ],
      { encoding: 'buffer', timeout: 15_000, maxBuffer: 512 * 1024 },
    );
    if (!decRes.stdout || decRes.stdout.byteLength < 2) {
      throw new AudioUploadValidationError('Corrupted or empty audio stream: zero decodable samples');
    }
  } catch (err) {
    if (err instanceof AudioUploadValidationError) throw err;
    const stderrBuf = (err as { stderr?: Buffer | string })?.stderr;
    const stderrText = Buffer.isBuffer(stderrBuf)
      ? stderrBuf.toString('utf8')
      : String(stderrBuf ?? '');
    const firstLine = stderrText.trim().split('\n')[0] || 'failed to decode audio frames';
    throw new AudioUploadValidationError(`Corrupted or undecodable audio stream: ${firstLine}`);
  }

  return {
    formatName,
    codecName,
    durationSec,
    sampleRate,
    channels,
  };
}

export interface StreamedMultipartUpload {
  tempDir: string;
  tempFilePath: string;
  filename: string;
  mimetype: string;
  byteLength: number;
  fields: Record<string, string[]>;
  cleanup: () => void;
}

function sanitizeExt(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(ext)) {
    return ext;
  }
  return '.audio';
}

export async function receiveMultipartAudioStream(
  request: FastifyRequest,
): Promise<StreamedMultipartUpload> {
  if (!request.isMultipart()) {
    throw new AudioUploadValidationError(
      'Content-Type must be multipart/form-data',
      400,
      'INVALID_MULTIPART',
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-copilot-upload-'));
  fs.chmodSync(tempDir, 0o700);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore rm error
    }
  };

  const fields: Record<string, string[]> = {};
  let tempFilePath = '';
  let filename = '';
  let mimetype = '';
  let byteLength = 0;
  let receivedFile = false;

  try {
    for await (const part of request.parts()) {
      if (part.type === 'field') {
        const key = part.fieldname;
        const val = typeof part.value === 'string' ? part.value : String(part.value ?? '');
        if (!fields[key]) fields[key] = [];
        fields[key]!.push(val);
      } else if (part.type === 'file') {
        if (receivedFile) {
          part.file.resume();
          throw new AudioUploadValidationError('Only one audio file may be uploaded per request');
        }
        receivedFile = true;
        filename = path.basename(part.filename || 'upload.audio') || 'upload.audio';
        mimetype = part.mimetype || 'application/octet-stream';
        tempFilePath = path.join(tempDir, `input_${crypto.randomUUID().slice(0, 8)}${sanitizeExt(filename)}`);

        const outStream = fs.createWriteStream(tempFilePath, { mode: 0o600 });
        await pipeline(part.file, outStream);

        if (part.file.truncated) {
          throw new AudioUploadValidationError(
            'Audio file exceeds 500 MiB upload limit',
            413,
            'PAYLOAD_TOO_LARGE',
          );
        }
        byteLength = fs.statSync(tempFilePath).size;
      }
    }

    if (!receivedFile || !tempFilePath) {
      throw new AudioUploadValidationError('Missing audio file field in multipart upload');
    }
    if (byteLength <= 0) {
      throw new AudioUploadValidationError('Uploaded audio file is empty');
    }
    if (byteLength > MAX_AUDIO_UPLOAD_BYTES) {
      throw new AudioUploadValidationError(
        'Audio file exceeds 500 MiB upload limit',
        413,
        'PAYLOAD_TOO_LARGE',
      );
    }

    return {
      tempDir,
      tempFilePath,
      filename,
      mimetype,
      byteLength,
      fields,
      cleanup,
    };
  } catch (err) {
    cleanup();
    const errCode = (err as { code?: string })?.code;
    const statusCode = (err as { statusCode?: number })?.statusCode;
    if (err instanceof AudioUploadValidationError) {
      throw err;
    }
    if (errCode === 'FST_REQ_FILE_TOO_LARGE' || statusCode === 413) {
      throw new AudioUploadValidationError(
        'Audio file exceeds 500 MiB upload limit',
        413,
        'PAYLOAD_TOO_LARGE',
      );
    }
    if (errCode === 'FST_FILES_LIMIT') {
      throw new AudioUploadValidationError('Only one audio file may be uploaded per request');
    }
    throw err;
  }
}

export interface ManagedBatchJob {
  jobId: string;
  sessionId: string;
  daemonSessionId: string | null;
  progress: CopilotAudioJobProgress;
  cleanupTemp: () => void;
  childProc: ChildProcess | null;
  donePromise: Promise<void>;
  resolveDone: () => void;
  cancelRequested: boolean;
}

export interface PythonBatchRunnerOptions {
  job: ManagedBatchJob;
  tempDir: string;
  tempFilePath: string;
  filename: string;
  language: string;
  maxChunkSec: number;
  profile: CopilotProfile;
  contextText: string;
  whisperUrl: string | null;
  agyBin: string | null;
  onEvent: (eventName: string, data: Record<string, unknown>) => Promise<void> | void;
}

export function startPythonBatchSubprocess(opts: PythonBatchRunnerOptions): void {
  const { job, tempDir, tempFilePath } = opts;
  const pythonBin = resolvePython3Bin();
  const copilotRoot = resolveCopilotPythonRoot();

  const ctxFile = path.join(tempDir, 'context.txt');
  if (opts.contextText) {
    fs.writeFileSync(ctxFile, opts.contextText, { encoding: 'utf8', mode: 0o600 });
  }

  const args = [
    '-B',
    '-m',
    'adstratica_copilot.batch_audio',
    '--input',
    tempFilePath,
    '--job-id',
    job.jobId,
    '--session-id',
    job.sessionId,
    '--filename',
    opts.filename,
    '--language',
    opts.language || 'auto',
    '--profile-json',
    JSON.stringify({
      id: opts.profile.id,
      name: opts.profile.name,
      promptInstructions: opts.profile.promptInstructions,
      outputSections: opts.profile.outputSections,
      entityTypes: opts.profile.entityTypes,
      speakerLabels: opts.profile.speakerLabels,
      defaultModel: opts.profile.defaultModel,
      recapModel: opts.profile.recapModel,
    }),
    '--max-chunk-sec',
    String(opts.maxChunkSec),
    '--delete-input',
  ];

  if (opts.contextText) {
    args.push('--context-file', ctxFile, '--delete-context-file');
  }
  if (opts.whisperUrl) {
    args.push('--whisper-url', opts.whisperUrl);
  }
  if (opts.agyBin) {
    args.push('--agy-bin', opts.agyBin);
  }

  const child = spawn(pythonBin, args, {
    cwd: copilotRoot,
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: copilotRoot,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  job.childProc = child;

  let stdoutBuf = '';
  let stderrBuf = '';
  let eventChain: Promise<void> = Promise.resolve();
  let deferredDonePayload: Record<string, unknown> | null = null;

  const enqueueLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let parsed: { event?: string; data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(trimmed) as typeof parsed;
    } catch {
      return;
    }
    const evName = String(parsed.event ?? '');
    const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
    if (!evName) return;

    if (evName === 'progress' && data.stage === 'done' && data.status === 'done') {
      // Defer final 'done' SSE emission until all vault writes and finally temp cleanup complete
      deferredDonePayload = data;
      return;
    }

    eventChain = eventChain
      .then(async () => {
        await opts.onEvent(evName, data);
      })
      .catch(() => {
        // individual handler resilience
      });
  };

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk;
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() ?? '';
    for (const line of lines) {
      enqueueLine(line);
    }
  });

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    if (stderrBuf.length < 16_384) {
      stderrBuf += chunk;
    }
  });

  child.on('error', (err) => {
    eventChain = eventChain.then(async () => {
      try {
        job.cleanupTemp();
      } finally {
        await opts.onEvent('error', {
          message: `Failed to spawn Python batch audio worker: ${err.message}`,
          statusCode: 500,
          jobId: job.jobId,
        });
        job.resolveDone();
      }
    });
  });

  child.on('close', (code) => {
    if (stdoutBuf.trim()) {
      enqueueLine(stdoutBuf);
      stdoutBuf = '';
    }
    void (async () => {
      try {
        await eventChain;
      } finally {
        job.childProc = null;
        // Guarantee temporary directory & audio files are deleted in finally before terminal status resolves
        job.cleanupTemp();

        if (job.cancelRequested && job.progress.status === 'running') {
          await opts.onEvent('progress', {
            ...job.progress,
            status: 'cancelled' satisfies CopilotAudioJobStatus,
          });
        } else if (deferredDonePayload) {
          await opts.onEvent('progress', deferredDonePayload);
        } else if (code !== 0 && !job.cancelRequested && job.progress.status === 'running') {
          const msg = stderrBuf.trim() || `Batch audio worker exited with code ${code}`;
          await opts.onEvent('error', {
            message: msg,
            statusCode: 502,
            stage: job.progress.stage,
            jobId: job.jobId,
          });
        }
        job.resolveDone();
      }
    })();
  });
}

export function normalizeStage(raw: unknown): CopilotAudioUploadStage {
  const s = String(raw ?? '').trim();
  if (
    s === 'decoding' ||
    s === 'transcribing' ||
    s === 'analyzing' ||
    s === 'recapping' ||
    s === 'done'
  ) {
    return s;
  }
  return 'decoding';
}

export function normalizeJobStatus(raw: unknown): CopilotAudioJobStatus {
  const s = String(raw ?? '').trim();
  if (s === 'running' || s === 'done' || s === 'cancelled' || s === 'failed') {
    return s;
  }
  return 'running';
}
