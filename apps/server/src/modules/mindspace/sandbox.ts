import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CodeExecRequest, CodeExecResult } from '@adstratica/shared';

export interface LanguageRuntimeSpec {
  canonical: string;
  filename: string;
  asLimitBytes: number;
  command: string[];
}

export function resolveLanguageRuntime(languageInput: string): LanguageRuntimeSpec | null {
  const norm = languageInput.trim().toLowerCase();
  switch (norm) {
    case 'python':
    case 'python3':
    case 'py':
      return {
        canonical: 'python',
        filename: 'main.py',
        asLimitBytes: 536_870_912, // 512 MiB
        command: ['/usr/bin/python3', '-I', '/work/main.py'],
      };
    case 'node':
    case 'nodejs':
    case 'js':
    case 'javascript':
      return {
        canonical: 'node',
        filename: 'main.js',
        // Node v26 V8 PointerCompression / SegmentedTable reserves >1 GiB virtual AS;
        // enforce --max-old-space-size=256 and 1.5 GiB virtual AS cap.
        asLimitBytes: 1_610_612_736,
        command: ['/usr/bin/node', '--max-old-space-size=256', '/work/main.js'],
      };
    case 'bash':
    case 'sh':
      return {
        canonical: 'bash',
        filename: 'main.sh',
        asLimitBytes: 536_870_912,
        command: ['/usr/bin/bash', '/work/main.sh'],
      };
    case 'ruby':
    case 'rb':
      return {
        canonical: 'ruby',
        filename: 'main.rb',
        asLimitBytes: 536_870_912,
        command: ['/usr/bin/ruby', '/work/main.rb'],
      };
    case 'lua':
      return {
        canonical: 'lua',
        filename: 'main.lua',
        asLimitBytes: 536_870_912,
        command: ['/usr/bin/lua', '/work/main.lua'],
      };
    case 'c':
      return {
        canonical: 'c',
        filename: 'main.c',
        asLimitBytes: 536_870_912,
        command: ['/usr/bin/bash', '-c', '/usr/bin/gcc -O2 /work/main.c -o /work/a.out && /work/a.out'],
      };
    case 'cpp':
    case 'c++':
      return {
        canonical: 'cpp',
        filename: 'main.cpp',
        asLimitBytes: 536_870_912,
        command: ['/usr/bin/bash', '-c', '/usr/bin/g++ -O2 /work/main.cpp -o /work/a.out && /work/a.out'],
      };
    default:
      return null;
  }
}

export function computeCodeHash(code: string): string {
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

export function verifyCodeApproval(
  approved: unknown,
  code: string,
  codeHash: unknown,
): { ok: true } | { ok: false; statusCode: number; error: string; code: string } {
  if (approved !== true) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Explicit per-block Run approval required',
      code: 'APPROVAL_REQUIRED',
    };
  }

  if (typeof codeHash !== 'string' || !/^[0-9a-f]{64}$/i.test(codeHash)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Approval codeHash is missing or invalid; re-approve block',
      code: 'APPROVAL_HASH_MISMATCH',
    };
  }

  const expected = Buffer.from(computeCodeHash(code), 'hex');
  const provided = Buffer.from(codeHash.toLowerCase(), 'hex');
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Approval hash mismatch; code was modified or belongs to another block',
      code: 'APPROVAL_HASH_MISMATCH',
    };
  }

  return { ok: true };
}

export function buildBwrapSandboxArgs(
  hostSrcFile: string,
  spec: LanguageRuntimeSpec,
): string[] {
  return [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', '/work',
    '--setenv', 'PYTHONDONTWRITEBYTECODE', '1',
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib', '/lib64',
    '--proc', '/proc',
    '--dev', '/dev',
    '--size', '67108864', '--tmpfs', '/tmp',
    '--size', '67108864', '--tmpfs', '/work',
    '--ro-bind', hostSrcFile, `/work/${spec.filename}`,
    '--chdir', '/work',
    '--',
    '/usr/bin/prlimit',
    '--cpu=5',
    `--as=${spec.asLimitBytes}`,
    '--fsize=16777216',
    ...spec.command,
  ];
}

const MAX_STREAM_BYTES = 262_144; // 256 KiB per stream

export async function executeSandboxedCode(
  req: Partial<CodeExecRequest>,
): Promise<{ statusCode: number; body: CodeExecResult | { error: string; code: string } }> {
  const code = typeof req.code === 'string' ? req.code : '';
  const language = typeof req.language === 'string' ? req.language : '';

  const approval = verifyCodeApproval(req.approved, code, req.codeHash);
  if (!approval.ok) {
    return {
      statusCode: approval.statusCode,
      body: { error: approval.error, code: approval.code },
    };
  }

  const runtime = resolveLanguageRuntime(language);
  if (!runtime) {
    return {
      statusCode: 400,
      body: { error: `Unsupported language: ${language}`, code: 'UNSUPPORTED_LANGUAGE' },
    };
  }

  const timeoutMs = Math.max(500, Math.min(Number(req.timeoutMs ?? 8_000), 15_000));
  const tempHostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-bwrap-'));
  fs.chmodSync(tempHostDir, 0o700);
  const hostSrcFile = path.join(tempHostDir, runtime.filename);

  try {
    fs.writeFileSync(hostSrcFile, code, { encoding: 'utf8', mode: 0o644 });
    const bwrapArgs = buildBwrapSandboxArgs(hostSrcFile, runtime);
    const startedAt = Date.now();

    const result = await new Promise<CodeExecResult>((resolve) => {
      const child = spawn('/usr/bin/bwrap', bwrapArgs, {
        cwd: tempHostDir,
        env: { PATH: '/usr/bin:/bin' },
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const killGroup = () => {
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutBytes < MAX_STREAM_BYTES) {
          const remaining = MAX_STREAM_BYTES - stdoutBytes;
          const slice = chunk.subarray(0, remaining);
          stdoutChunks.push(slice);
          stdoutBytes += slice.length;
          if (chunk.length > remaining) {
            truncated = true;
            killGroup();
          }
        } else {
          truncated = true;
          killGroup();
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBytes < MAX_STREAM_BYTES) {
          const remaining = MAX_STREAM_BYTES - stderrBytes;
          const slice = chunk.subarray(0, remaining);
          stderrChunks.push(slice);
          stderrBytes += slice.length;
          if (chunk.length > remaining) {
            truncated = true;
            killGroup();
          }
        } else {
          truncated = true;
          killGroup();
        }
      });

      child.stdin?.on('error', () => {
        // Ignore EPIPE when sandboxed child exits before consuming stdin
      });
      if (typeof req.stdin === 'string' && req.stdin.length > 0) {
        child.stdin?.write(req.stdin);
      }
      child.stdin?.end();

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: null,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim(),
          timedOut,
          truncated,
          durationMs: Date.now() - startedAt,
        });
      });

      child.on('close', (codeVal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: codeVal,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          durationMs: Date.now() - startedAt,
        });
      });
    });

    return { statusCode: 200, body: result };
  } finally {
    fs.rmSync(tempHostDir, { recursive: true, force: true });
  }
}
