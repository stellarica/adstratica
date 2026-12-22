import crypto from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ManimArtifact,
  ManimDependencyStatus,
  ManimJob,
  ManimJobStatus,
  ManimOutputFormat,
  ManimQuality,
  ManimRenderRequest,
  ManimRenderResponse,
  ManimStatusResponse,
} from '@adstratica/shared';
import { computeCodeHash, verifyCodeApproval } from './sandbox.js';

export const MANIM_CACHE_KEY_RE = /^[0-9a-f]{64}$/;
export const MANIM_SCENE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export const MANIM_DEFAULT_TIMEOUT_MS = 90_000;
export const MANIM_MIN_TIMEOUT_MS = 60_000;
export const MANIM_MAX_TIMEOUT_MS = 120_000;
export const MANIM_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024; // 64 MiB
export const MANIM_DEFAULT_AS_LIMIT_BYTES = 4_294_967_296; // 4 GiB virtual AS (OpenBLAS/ffmpeg threads)
export const MANIM_DEFAULT_FSIZE_LIMIT_BYTES = 67_108_864; // 64 MiB
const MAX_LOG_LINES = 250;
const MAX_STDERR_CHARS = 65_536;
const MAX_RETAINED_JOBS = 100;

export const RESTRICTIVE_TEXMF_CNF = [
  '% Adstratica sandboxed Manim TeX Live restrictions',
  'openin_any = p',
  'openout_any = p',
  'shell_escape = f',
  'shell_escape_commands =',
  'parse_first_line = f',
  '',
].join('\n');

const MANIM_SANDBOX_RUNNER_PY = `import glob
import os
import shutil
import subprocess
import sys

def main():
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: _adstratica_manim_runner.py <scene_name> <quality> <format>\\n")
        return 2
    scene_name = sys.argv[1]
    quality = sys.argv[2]
    fmt = sys.argv[3]

    for sp in glob.glob("/opt/manim-venv/lib/python*/site-packages"):
        if sp not in sys.path:
            sys.path.insert(0, sp)

    os.makedirs("/work/media", exist_ok=True)
    os.makedirs("/work/.texmf-var", exist_ok=True)
    os.makedirs("/tmp/cache", exist_ok=True)
    os.makedirs("/tmp/config", exist_ok=True)
    os.makedirs("/tmp/matplotlib", exist_ok=True)

    cmd = [
        sys.executable,
        "-u",
        "-s",
        "-B",
        "-m",
        "manim",
        "render",
        "--disable_caching",
        "--media_dir",
        "/work/media",
        f"-{quality}",
        f"--format={fmt}",
        "/work/scene.py",
        scene_name,
    ]
    proc = subprocess.run(cmd, cwd="/work")
    if proc.returncode != 0:
        return proc.returncode

    ext = ".gif" if fmt == "gif" else ".mp4"
    candidates = []
    for root, dirs, files in os.walk("/work/media"):
        dirs[:] = [d for d in dirs if d != "partial_movie_files"]
        for fname in files:
            if fname.lower().endswith(ext):
                fpath = os.path.join(root, fname)
                if os.path.isfile(fpath) and not os.path.islink(fpath):
                    candidates.append(fpath)

    if not candidates:
        sys.stderr.write(f"Manim completed but no {ext} output file was produced.\\n")
        return 1

    # Prefer exact <scene_name><ext>, otherwise newest matching artifact
    exact = [p for p in candidates if os.path.basename(p) == f"{scene_name}{ext}"]
    chosen = exact[0] if exact else max(candidates, key=lambda p: os.path.getmtime(p))

    size = os.path.getsize(chosen)
    if size <= 0 or size > 64 * 1024 * 1024:
        sys.stderr.write(f"Rendered output file size invalid ({size} bytes).\\n")
        return 1

    dest = os.path.join("/work/out", f"render{ext}")
    shutil.copyfile(chosen, dest)
    return 0

if __name__ == "__main__":
    sys.exit(main())
`;

export function resolveManimVenvPath(): string {
  const envVal = process.env.ADSTRATICA_MANIM_VENV?.trim();
  if (envVal) return path.resolve(envVal);
  return path.join(os.homedir(), '.local', 'share', 'adstratica', 'manim-venv');
}

export function resolveManimMaxConcurrency(): number {
  const raw = Number(process.env.ADSTRATICA_MANIM_MAX_CONCURRENCY ?? 2);
  if (!Number.isFinite(raw)) return 2;
  return Math.max(1, Math.min(2, Math.floor(raw)));
}

export function clampManimTimeoutMs(requestedMs?: number): number {
  const minOverride = Number(process.env.ADSTRATICA_MANIM_MIN_TIMEOUT_MS ?? MANIM_MIN_TIMEOUT_MS);
  const minMs = Number.isFinite(minOverride) ? Math.max(1_000, Math.min(MANIM_MIN_TIMEOUT_MS, minOverride)) : MANIM_MIN_TIMEOUT_MS;
  const maxMs = MANIM_MAX_TIMEOUT_MS;
  const val = requestedMs ?? MANIM_DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(val)) return MANIM_DEFAULT_TIMEOUT_MS;
  return Math.max(minMs, Math.min(maxMs, Math.floor(val)));
}

export function isValidManimCacheKey(cacheKey: string): boolean {
  return MANIM_CACHE_KEY_RE.test(cacheKey);
}

export function isValidSceneName(sceneName: string): boolean {
  return MANIM_SCENE_NAME_RE.test(sceneName);
}

export function computeManimCacheKey(
  code: string,
  sceneName: string,
  quality: ManimQuality,
  format: ManimOutputFormat,
): string {
  return crypto
    .createHash('sha256')
    .update(`manim-v1\0${code}\0${sceneName}\0${quality}\0${format}`, 'utf8')
    .digest('hex');
}

export function detectManimSceneName(code: string): string | null {
  const lines = code.split(/\r?\n/);
  let inTripleQuote: string | null = null;
  let fallbackClass: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (inTripleQuote) {
      if (trimmed.includes(inTripleQuote)) {
        inTripleQuote = null;
      }
      continue;
    }
    if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
      const q = trimmed.slice(0, 3);
      const rest = trimmed.slice(3);
      if (!rest.includes(q)) {
        inTripleQuote = q;
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Strip trailing inline comment before inspecting class declaration
    const noComment = rawLine.replace(/#.*$/, '');
    const m = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*:/.exec(noComment);
    if (!m) continue;

    const className = m[1]!;
    const bases = m[2]!
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean);

    const inheritsScene = bases.some((b) => {
      const leaf = b.split('.').pop()?.trim() ?? '';
      return leaf === 'Scene' || leaf.endsWith('Scene');
    });

    if (inheritsScene) {
      return className;
    }
    if (!fallbackClass) {
      fallbackClass = className;
    }
  }

  return fallbackClass;
}

function resolveVenvPythonRelative(venvDir: string): string | null {
  const py3 = path.join(venvDir, 'bin', 'python3');
  if (fs.existsSync(py3)) return 'bin/python3';
  const py = path.join(venvDir, 'bin', 'python');
  if (fs.existsSync(py)) return 'bin/python';
  return null;
}

function checkSharedLib(pkgName: string, libPattern: RegExp): boolean {
  try {
    execFileSync('/usr/bin/pkg-config', ['--exists', pkgName], {
      stdio: 'ignore',
      timeout: 3_000,
    });
    return true;
  } catch {
    // fallback to /usr/lib scan
  }
  for (const dir of ['/usr/lib', '/usr/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu']) {
    try {
      const entries = fs.readdirSync(dir);
      if (entries.some((e) => libPattern.test(e))) return true;
    } catch {
      // ignore missing dirs
    }
  }
  return false;
}

interface CachedVersionProbe {
  venvPath: string;
  mtimeMs: number;
  ok: boolean;
  version: string | null;
}

let cachedVersionProbe: CachedVersionProbe | null = null;

function probeManimInVenv(venvDir: string): { ok: boolean; version: string | null } {
  const pyRel = resolveVenvPythonRelative(venvDir);
  if (!pyRel) return { ok: false, version: null };

  const pyPath = path.join(venvDir, pyRel);
  const manimBin = path.join(venvDir, 'bin', 'manim');
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(fs.existsSync(manimBin) ? manimBin : pyPath).mtimeMs;
  } catch {
    return { ok: false, version: null };
  }

  if (
    cachedVersionProbe &&
    cachedVersionProbe.venvPath === venvDir &&
    cachedVersionProbe.mtimeMs === mtimeMs
  ) {
    return { ok: cachedVersionProbe.ok, version: cachedVersionProbe.version };
  }

  try {
    const stdout = execFileSync(pyPath, ['-s', '-B', '-m', 'manim', '--version'], {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        PATH: `${path.join(venvDir, 'bin')}:/usr/bin:/bin`,
        PYTHONNOUSERSITE: '1',
        PYTHONDONTWRITEBYTECODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? null;
    cachedVersionProbe = { venvPath: venvDir, mtimeMs, ok: true, version: firstLine };
    return { ok: true, version: firstLine };
  } catch {
    cachedVersionProbe = { venvPath: venvDir, mtimeMs, ok: false, version: null };
    return { ok: false, version: null };
  }
}

export function clearManimProbeCache(): void {
  cachedVersionProbe = null;
}

export function inspectManimEnvironment(): {
  available: boolean;
  manimVersion: string | null;
  venvPath: string;
  missingDeps: string[];
  deps: ManimDependencyStatus;
} {
  const venvPath = resolveManimVenvPath();
  const hasBwrap = fs.existsSync('/usr/bin/bwrap');
  const hasFfmpeg = fs.existsSync('/usr/bin/ffmpeg');
  const hasPdflatex = fs.existsSync('/usr/bin/pdflatex');
  const hasDvisvgm = fs.existsSync('/usr/bin/dvisvgm');
  const hasCairo = checkSharedLib('cairo', /^libcairo\.so/);
  const hasPango = checkSharedLib('pangocairo', /^libpangocairo-1\.0\.so/);
  const probe = probeManimInVenv(venvPath);

  const deps: ManimDependencyStatus = {
    bwrap: hasBwrap,
    ffmpeg: hasFfmpeg,
    pdflatex: hasPdflatex,
    dvisvgm: hasDvisvgm,
    cairo: hasCairo,
    pango: hasPango,
    manim: probe.ok,
  };

  const missingDeps: string[] = [];
  if (!hasBwrap) missingDeps.push('bwrap');
  if (!hasFfmpeg) missingDeps.push('ffmpeg');
  if (!hasPdflatex) missingDeps.push('pdflatex');
  if (!hasCairo) missingDeps.push('cairo');
  if (!hasPango) missingDeps.push('pango');
  if (!probe.ok) missingDeps.push('manim-venv');

  // Hard runtime requirements for executing Manim safely in sandbox
  const available = hasBwrap && hasFfmpeg && probe.ok;

  return {
    available,
    manimVersion: probe.version,
    venvPath,
    missingDeps,
    deps,
  };
}

export interface BuildManimBwrapArgsOptions {
  venvDir: string;
  venvPythonRel?: string;
  hostSceneFile: string;
  hostRunnerFile: string;
  hostTexmfCnfFile: string;
  hostOutDir: string;
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  cpuLimitSec?: number;
  asLimitBytes?: number;
  fsizeLimitBytes?: number;
}

export function buildManimBwrapArgs(opts: BuildManimBwrapArgsOptions): string[] {
  const cpuLimitSec = Math.max(5, Math.min(180, Math.floor(opts.cpuLimitSec ?? 95)));
  const asLimitBytes = Math.max(
    536_870_912,
    Math.floor(opts.asLimitBytes ?? MANIM_DEFAULT_AS_LIMIT_BYTES),
  );
  const fsizeLimitBytes = Math.max(
    1_048_576,
    Math.floor(opts.fsizeLimitBytes ?? MANIM_DEFAULT_FSIZE_LIMIT_BYTES),
  );
  const pyRel = opts.venvPythonRel ?? 'bin/python3';
  const sandboxPy = `/opt/manim-venv/${pyRel}`;

  return [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv', 'PATH', '/opt/manim-venv/bin:/usr/bin:/bin',
    '--setenv', 'HOME', '/work',
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'VIRTUAL_ENV', '/opt/manim-venv',
    '--setenv', 'PYTHONDONTWRITEBYTECODE', '1',
    '--setenv', 'PYTHONNOUSERSITE', '1',
    '--setenv', 'PYTHONUNBUFFERED', '1',
    '--setenv', 'TEXMFCNF', '/work/texmf:',
    '--setenv', 'TEXMFVAR', '/work/.texmf-var',
    '--setenv', 'openin_any', 'p',
    '--setenv', 'openout_any', 'p',
    '--setenv', 'shell_escape', 'f',
    '--setenv', 'XDG_CACHE_HOME', '/tmp/cache',
    '--setenv', 'XDG_CONFIG_HOME', '/tmp/config',
    '--setenv', 'MPLCONFIGDIR', '/tmp/matplotlib',
    '--setenv', 'OMP_NUM_THREADS', '1',
    '--setenv', 'OPENBLAS_NUM_THREADS', '1',
    '--setenv', 'MKL_NUM_THREADS', '1',
    '--setenv', 'NUMEXPR_NUM_THREADS', '1',
    '--setenv', 'NO_COLOR', '1',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', opts.venvDir, '/opt/manim-venv',
    '--ro-bind-try', '/etc/texmf', '/etc/texmf',
    '--ro-bind-try', '/var/lib/texmf', '/var/lib/texmf',
    '--ro-bind-try', '/etc/fonts', '/etc/fonts',
    '--ro-bind-try', '/var/cache/fontconfig', '/var/cache/fontconfig',
    '--ro-bind-try', '/etc/paperspecs', '/etc/paperspecs',
    '--ro-bind-try', '/etc/papersize', '/etc/papersize',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib', '/lib64',
    '--proc', '/proc',
    '--dev', '/dev',
    '--size', '134217728', '--tmpfs', '/tmp',
    '--size', '268435456', '--tmpfs', '/work',
    '--ro-bind', opts.hostSceneFile, '/work/scene.py',
    '--ro-bind', opts.hostRunnerFile, '/work/_adstratica_manim_runner.py',
    '--ro-bind', opts.hostTexmfCnfFile, '/work/texmf/texmf.cnf',
    '--bind', opts.hostOutDir, '/work/out',
    '--chdir', '/work',
    '--',
    '/usr/bin/prlimit',
    `--cpu=${cpuLimitSec}`,
    `--as=${asLimitBytes}`,
    `--fsize=${fsizeLimitBytes}`,
    '--',
    sandboxPy,
    '-u',
    '-s',
    '-B',
    '/work/_adstratica_manim_runner.py',
    opts.sceneName,
    opts.quality,
    opts.format,
  ];
}

function buildFfmpegPosterBwrapArgs(
  hostMediaPath: string,
  ext: 'mp4' | 'gif',
  hostOutDir: string,
  useThumbnailFilter: boolean,
): string[] {
  const ffmpegArgs = [
    '/usr/bin/ffmpeg',
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    `/work/input.${ext}`,
    ...(useThumbnailFilter ? ['-vf', 'thumbnail=30'] : []),
    '-frames:v',
    '1',
    '/work/out/poster.png',
  ];

  return [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', '/work',
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib', '/lib64',
    '--proc', '/proc',
    '--dev', '/dev',
    '--size', '33554432', '--tmpfs', '/tmp',
    '--size', '33554432', '--tmpfs', '/work',
    '--ro-bind', hostMediaPath, `/work/input.${ext}`,
    '--bind', hostOutDir, '/work/out',
    '--chdir', '/work',
    '--',
    '/usr/bin/prlimit',
    '--cpu=15',
    '--fsize=16777216',
    '--',
    ...ffmpegArgs,
  ];
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isValidPngFile(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.size < PNG_MAGIC.length) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(PNG_MAGIC.length);
      fs.readSync(fd, header, 0, PNG_MAGIC.length, 0);
      return header.equals(PNG_MAGIC);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function killProcessGroup(child: ChildProcess | null): void {
  if (!child || child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }
}

function runBwrapQuick(
  bwrapArgs: string[],
  cwd: string,
  timeoutMs: number,
  onChild?: (child: ChildProcess | null) => void,
): Promise<{ exitCode: number | null; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/bwrap', bwrapArgs, {
      cwd,
      env: { PATH: '/usr/bin:/bin' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    onChild?.(child);

    const stderrChunks: Buffer[] = [];
    let stderrLen = 0;
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrLen < 16_384) {
        stderrChunks.push(chunk.subarray(0, 16_384 - stderrLen));
        stderrLen += chunk.length;
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onChild?.(null);
      resolve({ exitCode: null, stderr: err.message, timedOut });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onChild?.(null);
      resolve({
        exitCode: code,
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      });
    });
  });
}

async function extractPosterPng(
  hostMediaPath: string,
  format: ManimOutputFormat,
  tempDir: string,
  onChild?: (child: ChildProcess | null) => void,
): Promise<string | null> {
  const posterOutDir = path.join(tempDir, 'poster-out');
  fs.mkdirSync(posterOutDir, { recursive: true, mode: 0o700 });
  const posterPath = path.join(posterOutDir, 'poster.png');

  // First try thumbnail filter to skip blank black opening frames
  await runBwrapQuick(
    buildFfmpegPosterBwrapArgs(hostMediaPath, format, posterOutDir, true),
    tempDir,
    15_000,
    onChild,
  );
  if (isValidPngFile(posterPath)) {
    return posterPath;
  }

  // Fallback to first frame (handles very short / single-frame animations)
  fs.rmSync(posterPath, { force: true });
  await runBwrapQuick(
    buildFfmpegPosterBwrapArgs(hostMediaPath, format, posterOutDir, false),
    tempDir,
    15_000,
    onChild,
  );
  if (isValidPngFile(posterPath)) {
    return posterPath;
  }

  return null;
}

// ============================================================================
// Content-Addressed Disk Cache with Bounded LRU Eviction
// ============================================================================

interface ManimCacheMeta {
  cacheKey: string;
  codeHash: string;
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  mimeType: string;
  sizeBytes: number;
  posterSizeBytes: number;
  createdAtMs: number;
  lastAccessedAtMs: number;
}

function metaToArtifact(meta: ManimCacheMeta): ManimArtifact {
  return {
    cacheKey: meta.cacheKey,
    codeHash: meta.codeHash,
    sceneName: meta.sceneName,
    quality: meta.quality,
    format: meta.format,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
    posterSizeBytes: meta.posterSizeBytes,
    mediaUrl: `/api/v1/mindspace/manim/media/${meta.cacheKey}`,
    posterUrl: `/api/v1/mindspace/manim/media/${meta.cacheKey}?variant=poster`,
    createdAtMs: meta.createdAtMs,
  };
}

export class ManimDiskCache {
  readonly cacheDir: string;
  readonly maxEntries: number;
  readonly maxBytes: number;

  constructor(
    dataDir: string,
    opts?: { maxEntries?: number; maxBytes?: number },
  ) {
    this.cacheDir = path.join(dataDir, 'manim_cache');
    const envMaxEntries = Number(process.env.ADSTRATICA_MANIM_CACHE_MAX_ENTRIES ?? 100);
    const envMaxBytes = Number(process.env.ADSTRATICA_MANIM_CACHE_MAX_BYTES ?? 512 * 1024 * 1024);
    this.maxEntries = Math.max(
      1,
      Math.floor(opts?.maxEntries ?? (Number.isFinite(envMaxEntries) ? envMaxEntries : 100)),
    );
    this.maxBytes = Math.max(
      1024,
      Math.floor(opts?.maxBytes ?? (Number.isFinite(envMaxBytes) ? envMaxBytes : 512 * 1024 * 1024)),
    );
  }

  private ensureDir(): void {
    fs.mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
  }

  private metaPath(cacheKey: string): string {
    return path.join(this.cacheDir, `${cacheKey}.meta.json`);
  }

  private mediaPath(cacheKey: string, format: ManimOutputFormat): string {
    return path.join(this.cacheDir, `${cacheKey}.${format}`);
  }

  private posterPath(cacheKey: string): string {
    return path.join(this.cacheDir, `${cacheKey}.png`);
  }

  private readMeta(cacheKey: string): ManimCacheMeta | null {
    if (!isValidManimCacheKey(cacheKey)) return null;
    try {
      const raw = fs.readFileSync(this.metaPath(cacheKey), 'utf8');
      const parsed = JSON.parse(raw) as ManimCacheMeta;
      if (parsed.cacheKey !== cacheKey) return null;
      if (parsed.format !== 'mp4' && parsed.format !== 'gif') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private writeMetaAtomic(meta: ManimCacheMeta): void {
    this.ensureDir();
    const tmp = path.join(
      this.cacheDir,
      `.tmp-${meta.cacheKey}-${crypto.randomBytes(4).toString('hex')}.meta.json`,
    );
    fs.writeFileSync(tmp, JSON.stringify(meta), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.metaPath(meta.cacheKey));
  }

  get(cacheKey: string): ManimArtifact | null {
    if (!isValidManimCacheKey(cacheKey)) return null;
    const meta = this.readMeta(cacheKey);
    if (!meta) return null;
    const mPath = this.mediaPath(cacheKey, meta.format);
    if (!fs.existsSync(mPath)) return null;

    const now = Date.now();
    meta.lastAccessedAtMs = now;
    try {
      this.writeMetaAtomic(meta);
    } catch {
      // non-fatal touch error
    }
    return metaToArtifact(meta);
  }

  getMediaFile(
    cacheKey: string,
    variant: 'media' | 'poster',
  ): { filePath: string; mimeType: string; sizeBytes: number } | null {
    if (!isValidManimCacheKey(cacheKey)) return null;
    const meta = this.readMeta(cacheKey);

    if (variant === 'poster') {
      const pPath = this.posterPath(cacheKey);
      if (!fs.existsSync(pPath)) return null;
      const stat = fs.lstatSync(pPath);
      if (!stat.isFile()) return null;
      if (meta) {
        meta.lastAccessedAtMs = Date.now();
        try {
          this.writeMetaAtomic(meta);
        } catch {
          // ignore
        }
      }
      return { filePath: pPath, mimeType: 'image/png', sizeBytes: stat.size };
    }

    let targetPath: string | null = null;
    let mimeType = 'video/mp4';
    if (meta) {
      targetPath = this.mediaPath(cacheKey, meta.format);
      mimeType = meta.mimeType;
    } else {
      const mp4 = this.mediaPath(cacheKey, 'mp4');
      const gif = this.mediaPath(cacheKey, 'gif');
      if (fs.existsSync(mp4)) {
        targetPath = mp4;
        mimeType = 'video/mp4';
      } else if (fs.existsSync(gif)) {
        targetPath = gif;
        mimeType = 'image/gif';
      }
    }

    if (!targetPath || !fs.existsSync(targetPath)) return null;
    const stat = fs.lstatSync(targetPath);
    if (!stat.isFile()) return null;

    if (meta) {
      meta.lastAccessedAtMs = Date.now();
      try {
        this.writeMetaAtomic(meta);
      } catch {
        // ignore
      }
    }

    return { filePath: targetPath, mimeType, sizeBytes: stat.size };
  }

  findPosterForCodeHash(codeHash: string): {
    cacheKey: string;
    sceneName: string;
    quality: ManimQuality;
    format: ManimOutputFormat;
    posterPath: string;
  } | null {
    if (!MANIM_CACHE_KEY_RE.test(codeHash)) return null;
    if (!fs.existsSync(this.cacheDir)) return null;

    let best: { meta: ManimCacheMeta; posterPath: string } | null = null;
    try {
      for (const fname of fs.readdirSync(this.cacheDir)) {
        if (!fname.endsWith('.meta.json')) continue;
        const key = fname.slice(0, -'.meta.json'.length);
        const meta = this.readMeta(key);
        if (!meta || meta.codeHash !== codeHash) continue;
        const pPath = this.posterPath(key);
        if (!isValidPngFile(pPath)) continue;
        if (!best || meta.lastAccessedAtMs > best.meta.lastAccessedAtMs) {
          best = { meta, posterPath: pPath };
        }
      }
    } catch {
      return null;
    }

    if (!best) return null;
    return {
      cacheKey: best.meta.cacheKey,
      sceneName: best.meta.sceneName,
      quality: best.meta.quality,
      format: best.meta.format,
      posterPath: best.posterPath,
    };
  }

  getPosterByCacheKey(cacheKey: string): {
    cacheKey: string;
    sceneName: string;
    quality: ManimQuality;
    format: ManimOutputFormat;
    posterPath: string;
  } | null {
    if (!isValidManimCacheKey(cacheKey)) return null;
    const pPath = this.posterPath(cacheKey);
    if (!isValidPngFile(pPath)) return null;
    const meta = this.readMeta(cacheKey);
    return {
      cacheKey,
      sceneName: meta?.sceneName ?? 'Scene',
      quality: meta?.quality ?? 'ql',
      format: meta?.format ?? 'mp4',
      posterPath: pPath,
    };
  }

  put(params: {
    cacheKey: string;
    codeHash: string;
    sceneName: string;
    quality: ManimQuality;
    format: ManimOutputFormat;
    sourceMediaPath: string;
    sourcePosterPath: string | null;
  }): ManimArtifact {
    if (!isValidManimCacheKey(params.cacheKey)) {
      throw new Error('Invalid Manim cache key');
    }
    this.ensureDir();

    const tmpSuffix = crypto.randomBytes(4).toString('hex');
    const destMedia = this.mediaPath(params.cacheKey, params.format);
    const tmpMedia = path.join(this.cacheDir, `.tmp-${params.cacheKey}-${tmpSuffix}.${params.format}`);
    fs.copyFileSync(params.sourceMediaPath, tmpMedia);
    fs.chmodSync(tmpMedia, 0o600);
    fs.renameSync(tmpMedia, destMedia);
    const mediaStat = fs.statSync(destMedia);

    let posterSizeBytes = 0;
    if (params.sourcePosterPath && isValidPngFile(params.sourcePosterPath)) {
      const destPoster = this.posterPath(params.cacheKey);
      const tmpPoster = path.join(this.cacheDir, `.tmp-${params.cacheKey}-${tmpSuffix}.png`);
      fs.copyFileSync(params.sourcePosterPath, tmpPoster);
      fs.chmodSync(tmpPoster, 0o600);
      fs.renameSync(tmpPoster, destPoster);
      posterSizeBytes = fs.statSync(destPoster).size;
    }

    const now = Date.now();
    const meta: ManimCacheMeta = {
      cacheKey: params.cacheKey,
      codeHash: params.codeHash,
      sceneName: params.sceneName,
      quality: params.quality,
      format: params.format,
      mimeType: params.format === 'gif' ? 'image/gif' : 'video/mp4',
      sizeBytes: mediaStat.size,
      posterSizeBytes,
      createdAtMs: now,
      lastAccessedAtMs: now,
    };
    this.writeMetaAtomic(meta);

    this.evictLruIfNeeded(params.cacheKey);
    return metaToArtifact(meta);
  }

  private removeEntry(cacheKey: string): void {
    for (const ext of ['mp4', 'gif', 'png', 'meta.json']) {
      fs.rmSync(path.join(this.cacheDir, `${cacheKey}.${ext}`), { force: true });
    }
  }

  evictLruIfNeeded(protectedKey?: string): void {
    if (!fs.existsSync(this.cacheDir)) return;
    const entries: Array<{ meta: ManimCacheMeta; totalBytes: number }> = [];
    for (const fname of fs.readdirSync(this.cacheDir)) {
      if (!fname.endsWith('.meta.json')) continue;
      const key = fname.slice(0, -'.meta.json'.length);
      const meta = this.readMeta(key);
      if (!meta) continue;
      entries.push({
        meta,
        totalBytes: (meta.sizeBytes || 0) + (meta.posterSizeBytes || 0),
      });
    }

    let totalBytes = entries.reduce((sum, e) => sum + e.totalBytes, 0);
    if (entries.length <= this.maxEntries && totalBytes <= this.maxBytes) {
      return;
    }

    // Evict least-recently accessed entries first, keeping the just-inserted entry
    entries.sort((a, b) => a.meta.lastAccessedAtMs - b.meta.lastAccessedAtMs);
    let remainingCount = entries.length;

    for (const item of entries) {
      if (remainingCount <= this.maxEntries && totalBytes <= this.maxBytes) {
        break;
      }
      if (protectedKey && item.meta.cacheKey === protectedKey && remainingCount === 1) {
        continue;
      }
      this.removeEntry(item.meta.cacheKey);
      totalBytes -= item.totalBytes;
      remainingCount -= 1;
    }
  }
}

// ============================================================================
// Async Job Queue, Progress Parsing & SSE Event Broadcasting
// ============================================================================

export type ManimSseListener = (event: string, payload: unknown) => void;

interface InternalManimJob {
  job: ManimJob;
  code: string;
  codeHash: string;
  timeoutMs: number;
  activeChild: ChildProcess | null;
  cancelRequested: boolean;
  listeners: Set<ManimSseListener>;
}

function parseManimProgressLine(line: string, currentProgress: number): number | null {
  // Match percentage indicators such as "Animation 0: ... 45%" or "100%|"
  const pctMatches = [...line.matchAll(/(\d{1,3})%/g)];
  if (pctMatches.length > 0) {
    const raw = Number(pctMatches[pctMatches.length - 1]![1]);
    if (Number.isFinite(raw) && raw >= 0 && raw <= 100) {
      // Scale animation progress into 10..88 range so poster extraction finishes 90..100
      return Math.max(currentProgress, Math.min(88, Math.round(10 + raw * 0.78)));
    }
  }
  if (/Combining to Movie file|Writing to/i.test(line)) {
    return Math.max(currentProgress, 82);
  }
  if (/File ready at/i.test(line)) {
    return Math.max(currentProgress, 88);
  }
  return null;
}

export class ManimRenderManager {
  readonly cache: ManimDiskCache;
  private readonly jobs = new Map<string, InternalManimJob>();
  private readonly queue: string[] = [];
  private activeCount = 0;

  constructor(dataDir: string) {
    this.cache = new ManimDiskCache(dataDir);
  }

  getStatus(): ManimStatusResponse {
    const env = inspectManimEnvironment();
    return {
      ...env,
      maxConcurrentRenders: resolveManimMaxConcurrency(),
      activeRenders: this.activeCount,
      queuedRenders: this.queue.length,
      defaultTimeoutMs: MANIM_DEFAULT_TIMEOUT_MS,
    };
  }

  getJob(jobId: string): ManimJob | null {
    const entry = this.jobs.get(jobId);
    return entry ? this.cloneJob(entry.job) : null;
  }

  subscribe(jobId: string, listener: ManimSseListener): (() => void) | null {
    const entry = this.jobs.get(jobId);
    if (!entry) return null;
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  private cloneJob(job: ManimJob): ManimJob {
    return {
      ...job,
      logs: [...job.logs],
      artifact: job.artifact ? { ...job.artifact } : null,
    };
  }

  private emit(entry: InternalManimJob, event: string, extra?: Record<string, unknown>): void {
    const payload = { job: this.cloneJob(entry.job), ...extra };
    for (const listener of entry.listeners) {
      try {
        listener(event, payload);
      } catch {
        // ignore listener failure
      }
    }
  }

  private appendLog(entry: InternalManimJob, rawText: string, isStderr: boolean): void {
    const cleaned = rawText.replace(/\r/g, '\n');
    if (isStderr && entry.job.stderr.length < MAX_STDERR_CHARS) {
      const rem = MAX_STDERR_CHARS - entry.job.stderr.length;
      entry.job.stderr += cleaned.slice(0, rem);
    }

    const lines = cleaned
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) return;

    let progressChanged = false;
    for (const line of lines) {
      entry.job.logs.push(line.slice(0, 512));
      if (entry.job.logs.length > MAX_LOG_LINES) {
        entry.job.logs.shift();
      }
      const nextProgress = parseManimProgressLine(line, entry.job.progress);
      if (nextProgress !== null && nextProgress !== entry.job.progress) {
        entry.job.progress = nextProgress;
        progressChanged = true;
      }
    }

    this.emit(entry, 'log', { lines });
    if (progressChanged) {
      this.emit(entry, 'progress', { progress: entry.job.progress, stage: entry.job.stage });
    }
  }

  private pruneOldJobs(): void {
    if (this.jobs.size <= MAX_RETAINED_JOBS) return;
    const terminal = [...this.jobs.values()]
      .filter(
        (e) =>
          e.job.status === 'completed' ||
          e.job.status === 'failed' ||
          e.job.status === 'cancelled',
      )
      .sort((a, b) => a.job.createdAtMs - b.job.createdAtMs);
    const excess = this.jobs.size - MAX_RETAINED_JOBS;
    for (let i = 0; i < Math.min(excess, terminal.length); i++) {
      this.jobs.delete(terminal[i]!.job.jobId);
    }
  }

  submitRender(req: Partial<ManimRenderRequest>): {
    statusCode: number;
    body: ManimRenderResponse | { error: string; code: string; missingDeps?: string[] };
  } {
    const code = typeof req.code === 'string' ? req.code : '';

    // 1. ALWAYS enforce explicit per-block SHA-256 Run approval FIRST
    const approval = verifyCodeApproval(req.approved, code, req.codeHash);
    if (!approval.ok) {
      return {
        statusCode: approval.statusCode,
        body: { error: approval.error, code: approval.code },
      };
    }

    if (!code.trim()) {
      return {
        statusCode: 400,
        body: { error: 'Manim Python code is required', code: 'EMPTY_CODE' },
      };
    }

    const quality: ManimQuality =
      req.quality === 'qm' || req.quality === 'qh' ? req.quality : 'ql';
    const format: ManimOutputFormat = req.format === 'gif' ? 'gif' : 'mp4';

    const requestedScene = typeof req.sceneName === 'string' ? req.sceneName.trim() : '';
    const sceneName = requestedScene || detectManimSceneName(code) || '';
    if (!sceneName || !isValidSceneName(sceneName)) {
      return {
        statusCode: 400,
        body: {
          error: requestedScene
            ? `Invalid Manim scene name: ${requestedScene}`
            : 'Could not auto-detect a Manim Scene subclass; define `class MyScene(Scene):` or pass sceneName',
          code: 'SCENE_NOT_FOUND',
        },
      };
    }

    const codeHash = computeCodeHash(code);
    const cacheKey = computeManimCacheKey(code, sceneName, quality, format);

    // 2. Check disk cache first — instant cache hit avoids re-rendering
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return {
        statusCode: 200,
        body: {
          cached: true,
          jobId: null,
          status: 'completed',
          artifact: cached,
          job: null,
        },
      };
    }

    // 3. Check if an identical render job is already queued or running
    for (const existing of this.jobs.values()) {
      if (
        existing.job.cacheKey === cacheKey &&
        (existing.job.status === 'queued' || existing.job.status === 'running')
      ) {
        return {
          statusCode: 202,
          body: {
            cached: false,
            jobId: existing.job.jobId,
            status: existing.job.status,
            job: this.cloneJob(existing.job),
          },
        };
      }
    }

    // 4. Verify Manim CE venv + bwrap + ffmpeg availability
    const env = inspectManimEnvironment();
    if (!env.available) {
      return {
        statusCode: 503,
        body: {
          error: `Manim sandbox unavailable. Missing dependencies: ${env.missingDeps.join(', ')}. Run scripts/setup-manim-venv.sh to install isolated Manim CE.`,
          code: 'MANIM_UNAVAILABLE',
          missingDeps: env.missingDeps,
        },
      };
    }

    const jobId = `manim_${crypto.randomBytes(10).toString('hex')}`;
    const timeoutMs = clampManimTimeoutMs(req.timeoutMs);
    const job: ManimJob = {
      jobId,
      status: 'queued',
      cacheKey,
      sceneName,
      quality,
      format,
      progress: 0,
      stage: 'queued',
      logs: [],
      stderr: '',
      artifact: null,
      error: null,
      errorCode: null,
      createdAtMs: Date.now(),
      startedAtMs: null,
      completedAtMs: null,
      durationMs: null,
    };

    const internal: InternalManimJob = {
      job,
      code,
      codeHash,
      timeoutMs,
      activeChild: null,
      cancelRequested: false,
      listeners: new Set(),
    };

    this.jobs.set(jobId, internal);
    this.queue.push(jobId);
    this.pruneOldJobs();
    this.pumpQueue();

    return {
      statusCode: 202,
      body: {
        cached: false,
        jobId,
        status: internal.job.status,
        job: this.cloneJob(internal.job),
      },
    };
  }

  cancelJob(jobId: string): ManimJob | null {
    const entry = this.jobs.get(jobId);
    if (!entry) return null;

    if (
      entry.job.status === 'completed' ||
      entry.job.status === 'failed' ||
      entry.job.status === 'cancelled'
    ) {
      return this.cloneJob(entry.job);
    }

    entry.cancelRequested = true;

    if (entry.job.status === 'queued') {
      const idx = this.queue.indexOf(jobId);
      if (idx !== -1) this.queue.splice(idx, 1);
      const now = Date.now();
      entry.job.status = 'cancelled';
      entry.job.stage = 'cancelled';
      entry.job.completedAtMs = now;
      entry.job.durationMs = 0;
      entry.job.error = 'Render cancelled by user';
      entry.job.errorCode = 'MANIM_CANCELLED';
      this.emit(entry, 'cancelled');
      return this.cloneJob(entry.job);
    }

    // Running: kill entire detached bubblewrap process group immediately
    killProcessGroup(entry.activeChild);
    const now = Date.now();
    entry.job.status = 'cancelled';
    entry.job.stage = 'cancelled';
    entry.job.completedAtMs = now;
    entry.job.durationMs = entry.job.startedAtMs ? now - entry.job.startedAtMs : 0;
    entry.job.error = 'Render cancelled by user';
    entry.job.errorCode = 'MANIM_CANCELLED';
    this.emit(entry, 'cancelled');
    return this.cloneJob(entry.job);
  }

  shutdown(): void {
    for (const jobId of [...this.queue]) {
      this.cancelJob(jobId);
    }
    for (const entry of this.jobs.values()) {
      if (entry.activeChild) {
        entry.cancelRequested = true;
        killProcessGroup(entry.activeChild);
      }
    }
  }

  private pumpQueue(): void {
    const maxConcurrency = resolveManimMaxConcurrency();
    while (this.activeCount < maxConcurrency && this.queue.length > 0) {
      const nextId = this.queue.shift()!;
      const entry = this.jobs.get(nextId);
      if (!entry || entry.cancelRequested || entry.job.status !== 'queued') {
        continue;
      }
      this.activeCount += 1;
      void this.executeJob(entry).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.pumpQueue();
      });
    }
  }

  private async executeJob(entry: InternalManimJob): Promise<void> {
    const startedAt = Date.now();
    entry.job.status = 'running';
    entry.job.stage = 'rendering';
    entry.job.progress = 5;
    entry.job.startedAtMs = startedAt;
    this.emit(entry, 'progress', { progress: 5, stage: 'rendering' });

    const venvDir = resolveManimVenvPath();
    const pyRel = resolveVenvPythonRelative(venvDir);
    if (!pyRel) {
      this.finishFailed(entry, 'Manim virtual environment Python binary not found', 'MANIM_UNAVAILABLE');
      return;
    }

    const tempHostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-manim-'));
    fs.chmodSync(tempHostDir, 0o700);
    const hostOutDir = path.join(tempHostDir, 'out');
    fs.mkdirSync(hostOutDir, { recursive: true, mode: 0o700 });
    const hostSceneFile = path.join(tempHostDir, 'scene.py');
    const hostRunnerFile = path.join(tempHostDir, '_adstratica_manim_runner.py');
    const hostTexmfCnfFile = path.join(tempHostDir, 'texmf.cnf');

    try {
      fs.writeFileSync(hostSceneFile, entry.code, { encoding: 'utf8', mode: 0o644 });
      fs.writeFileSync(hostRunnerFile, MANIM_SANDBOX_RUNNER_PY, { encoding: 'utf8', mode: 0o644 });
      fs.writeFileSync(hostTexmfCnfFile, RESTRICTIVE_TEXMF_CNF, { encoding: 'utf8', mode: 0o644 });

      const cpuLimitSec = Math.max(10, Math.ceil(entry.timeoutMs / 1000));
      const bwrapArgs = buildManimBwrapArgs({
        venvDir,
        venvPythonRel: pyRel,
        hostSceneFile,
        hostRunnerFile,
        hostTexmfCnfFile,
        hostOutDir,
        sceneName: entry.job.sceneName,
        quality: entry.job.quality,
        format: entry.job.format,
        cpuLimitSec,
      });

      const runResult = await new Promise<{
        exitCode: number | null;
        signal: NodeJS.Signals | null;
        timedOut: boolean;
        spawnError: string | null;
      }>((resolve) => {
        const child = spawn('/usr/bin/bwrap', bwrapArgs, {
          cwd: tempHostDir,
          env: { PATH: '/usr/bin:/bin' },
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        entry.activeChild = child;

        let timedOut = false;
        let settled = false;

        const timer = setTimeout(() => {
          timedOut = true;
          killProcessGroup(child);
        }, entry.timeoutMs);

        child.stdout?.on('data', (chunk: Buffer) => {
          this.appendLog(entry, chunk.toString('utf8'), false);
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          this.appendLog(entry, chunk.toString('utf8'), true);
        });

        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          entry.activeChild = null;
          resolve({ exitCode: null, signal: null, timedOut, spawnError: err.message });
        });

        child.on('close', (code, signal) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          entry.activeChild = null;
          resolve({ exitCode: code, signal, timedOut, spawnError: null });
        });

        if (entry.cancelRequested) {
          killProcessGroup(child);
        }
      });

      if (entry.cancelRequested) {
        this.finishCancelled(entry, startedAt);
        return;
      }

      if (runResult.spawnError) {
        this.finishFailed(entry, `Failed to start bubblewrap: ${runResult.spawnError}`, 'SANDBOX_ERROR');
        return;
      }

      if (runResult.timedOut) {
        this.finishFailed(
          entry,
          `Manim render timed out after ${Math.round(entry.timeoutMs / 1000)}s`,
          'MANIM_TIMEOUT',
        );
        return;
      }

      const expectedFile = path.join(hostOutDir, `render.${entry.job.format}`);
      if (runResult.exitCode !== 0 || !fs.existsSync(expectedFile)) {
        const lastLog = entry.job.logs[entry.job.logs.length - 1] ?? '';
        this.finishFailed(
          entry,
          lastLog || `Manim exited with code ${runResult.exitCode ?? 'null'}`,
          'MANIM_RENDER_ERROR',
        );
        return;
      }

      const mediaStat = fs.lstatSync(expectedFile);
      if (!mediaStat.isFile() || mediaStat.size <= 0 || mediaStat.size > MANIM_MAX_ARTIFACT_BYTES) {
        this.finishFailed(entry, 'Rendered artifact is missing, invalid, or exceeds 64 MiB limit', 'MANIM_ARTIFACT_INVALID');
        return;
      }

      // Extract poster PNG thumbnail via sandboxed ffmpeg
      entry.job.stage = 'extracting_poster';
      entry.job.progress = Math.max(entry.job.progress, 90);
      this.emit(entry, 'progress', { progress: entry.job.progress, stage: 'extracting_poster' });

      const posterPath = await extractPosterPng(
        expectedFile,
        entry.job.format,
        tempHostDir,
        (c) => {
          entry.activeChild = c;
          if (c && entry.cancelRequested) {
            killProcessGroup(c);
          }
        },
      );

      if (entry.cancelRequested) {
        this.finishCancelled(entry, startedAt);
        return;
      }

      const artifact = this.cache.put({
        cacheKey: entry.job.cacheKey,
        codeHash: entry.codeHash,
        sceneName: entry.job.sceneName,
        quality: entry.job.quality,
        format: entry.job.format,
        sourceMediaPath: expectedFile,
        sourcePosterPath: posterPath,
      });

      const now = Date.now();
      entry.job.status = 'completed';
      entry.job.stage = 'completed';
      entry.job.progress = 100;
      entry.job.artifact = artifact;
      entry.job.completedAtMs = now;
      entry.job.durationMs = now - startedAt;
      this.emit(entry, 'completed', { artifact });
    } catch (err) {
      if (!entry.cancelRequested) {
        this.finishFailed(
          entry,
          err instanceof Error ? err.message : String(err),
          'MANIM_INTERNAL_ERROR',
        );
      }
    } finally {
      entry.activeChild = null;
      fs.rmSync(tempHostDir, { recursive: true, force: true });
    }
  }

  private finishCancelled(entry: InternalManimJob, startedAt: number): void {
    const currentStatus: ManimJobStatus = entry.job.status;
    if (currentStatus === 'cancelled') return;
    const now = Date.now();
    entry.job.status = 'cancelled';
    entry.job.stage = 'cancelled';
    entry.job.completedAtMs = now;
    entry.job.durationMs = now - startedAt;
    entry.job.error = 'Render cancelled by user';
    entry.job.errorCode = 'MANIM_CANCELLED';
    this.emit(entry, 'cancelled');
  }

  private finishFailed(entry: InternalManimJob, error: string, errorCode: string): void {
    const now = Date.now();
    entry.job.status = 'failed';
    entry.job.stage = 'failed';
    entry.job.error = error;
    entry.job.errorCode = errorCode;
    entry.job.completedAtMs = now;
    entry.job.durationMs = entry.job.startedAtMs ? now - entry.job.startedAtMs : 0;
    this.emit(entry, 'failed', { error, errorCode });
  }
}

export function resolveManimPosterSnapshot(
  dataDir: string,
  opts: { cacheKey?: string | null; code?: string | null },
): {
  cacheKey: string;
  sceneName: string;
  quality: ManimQuality;
  format: ManimOutputFormat;
  pngBase64: string;
} | null {
  const cache = new ManimDiskCache(dataDir);
  let found =
    opts.cacheKey && isValidManimCacheKey(opts.cacheKey)
      ? cache.getPosterByCacheKey(opts.cacheKey)
      : null;

  if (!found && typeof opts.code === 'string' && opts.code.trim()) {
    const codeHash = computeCodeHash(opts.code);
    found = cache.findPosterForCodeHash(codeHash);
  }

  if (!found) return null;
  try {
    const buf = fs.readFileSync(found.posterPath);
    if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      return null;
    }
    return {
      cacheKey: found.cacheKey,
      sceneName: found.sceneName,
      quality: found.quality,
      format: found.format,
      pngBase64: buf.toString('base64'),
    };
  } catch {
    return null;
  }
}
