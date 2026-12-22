import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  buildManimBwrapArgs,
  clearManimProbeCache,
  computeManimCacheKey,
  detectManimSceneName,
  ManimDiskCache,
  RESTRICTIVE_TEXMF_CNF,
} from '../../../apps/server/dist/modules/mindspace/manim.js';
import { buildMindspaceExportHtml } from '../../../apps/server/dist/modules/mindspace/pdfExport.js';
import { MindspaceService } from '../../../apps/server/dist/modules/mindspace/service.js';

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeTempEnv(prefix = 'adstratica-m8-manim-') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    base,
    dataDir: path.join(base, 'data'),
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

/**
 * Builds an isolated test Manim venv backed by real /usr/bin/python3 and /usr/bin/ffmpeg
 * so sandbox isolation, TeX restrictions, cancellation, Range streaming, and caching
 * are verified against real Linux bubblewrap namespaces even on hosts without pip manim.
 */
function createTestManimVenv(baseDir: string): string {
  const venvDir = path.join(baseDir, 'test-manim-venv');
  const binDir = path.join(venvDir, 'bin');
  const sitePackages = path.join(venvDir, 'lib', 'python3.14', 'site-packages', 'manim');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(sitePackages, { recursive: true });

  fs.symlinkSync('/usr/bin/python3', path.join(binDir, 'python3'));
  fs.symlinkSync('/usr/bin/python3', path.join(binDir, 'python'));
  fs.writeFileSync(
    path.join(venvDir, 'pyvenv.cfg'),
    'home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.14.0\n',
    'utf8',
  );

  // Minimal manim package shim that runs user scene.py inside the real bwrap sandbox
  // and produces a genuine MP4/GIF using real /usr/bin/ffmpeg.
  fs.writeFileSync(
    path.join(sitePackages, '__init__.py'),
    `class Scene:
    def construct(self):
        pass
    def play(self, *args, **kwargs):
        pass
    def wait(self, *args, **kwargs):
        pass

class Circle:
    def __init__(self, **kwargs):
        pass

class Square:
    def __init__(self, **kwargs):
        pass

def Create(obj):
    return obj

def Transform(a, b):
    return (a, b)

BLUE = "#58C4DD"
PURPLE = "#9A72AC"
`,
    'utf8',
  );

  fs.writeFileSync(
    path.join(sitePackages, '__main__.py'),
    `import importlib.util
import os
import subprocess
import sys

def main():
    args = sys.argv[1:]
    if "--version" in args:
        print("Manim Community v0.19.0-test")
        return 0

    media_dir = "/work/media"
    fmt = "mp4"
    quality = "ql"
    positional = []
    i = 0
    while i < len(args):
        a = args[i]
        if a == "render" or a == "--disable_caching":
            i += 1
            continue
        if a == "--media_dir" and i + 1 < len(args):
            media_dir = args[i + 1]
            i += 2
            continue
        if a.startswith("--format="):
            fmt = a.split("=", 1)[1]
            i += 1
            continue
        if a in ("-ql", "-qm", "-qh"):
            quality = a[1:]
            i += 1
            continue
        positional.append(a)
        i += 1

    if len(positional) < 2:
        sys.stderr.write("Missing scene file or scene name\\n")
        return 2

    scene_file, scene_name = positional[0], positional[1]
    spec = importlib.util.spec_from_file_location("user_scene", scene_file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    scene_cls = getattr(mod, scene_name, None)
    if scene_cls is None:
        sys.stderr.write(f"Scene {scene_name} not found\\n")
        return 1

    sys.stderr.write(f"Animation 0: {scene_name} 25%\\n")
    sys.stderr.flush()
    inst = scene_cls()
    inst.construct()
    sys.stderr.write(f"Animation 0: {scene_name} 75%\\n")
    sys.stderr.flush()

    out_dir = os.path.join(media_dir, "videos", "scene", quality)
    os.makedirs(out_dir, exist_ok=True)
    ext = "gif" if fmt == "gif" else "mp4"
    out_file = os.path.join(out_dir, f"{scene_name}.{ext}")

    if ext == "mp4":
        cmd = [
            "/usr/bin/ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "color=c=0x4f46e5:s=160x120:d=0.4:r=10",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_file,
        ]
    else:
        cmd = [
            "/usr/bin/ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "color=c=0x4f46e5:s=160x120:d=0.4:r=10",
            out_file,
        ]

    res = subprocess.run(cmd)
    if res.returncode != 0:
        sys.stderr.write("ffmpeg failed inside test manim shim\\n")
        return res.returncode

    sys.stderr.write(f"File ready at {out_file}\\n")
    sys.stderr.flush()
    return 0

if __name__ == "__main__":
    sys.exit(main())
`,
    'utf8',
  );

  return venvDir;
}

async function setupAuthedServer(tmp: ReturnType<typeof makeTempEnv>) {
  const ctx = await buildServer({
    dbPath: ':memory:',
    dataDir: tmp.dataDir,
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
      password: 'ManimPhase5!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };
  return { ctx, token, authHeaders };
}

async function waitForJobTerminal(
  app: Awaited<ReturnType<typeof buildServer>>['app'],
  authHeaders: Record<string, string>,
  jobId: string,
  timeoutMs = 20_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/jobs/${jobId}`,
      headers: authHeaders,
    });
    assert.equal(res.statusCode, 200);
    const job = res.json().job as {
      status: string;
      artifact: {
        cacheKey: string;
        mimeType: string;
        sizeBytes: number;
        posterSizeBytes: number;
      } | null;
      error: string | null;
      errorCode: string | null;
      logs: string[];
      stderr: string;
    };
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for Manim job ${jobId}`);
}

function findHostProcessesContaining(marker: string): number[] {
  const matched: number[] = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (cmdline.includes(marker)) {
        matched.push(pid);
      }
    } catch {
      // process exited
    }
  }
  return matched;
}

test('Manim sandbox helpers: scene auto-detection, bwrap hardening flags, and restrictive texmf.cnf', () => {
  const code = `
from manim import *

# class CommentedOut(Scene):
class Helper:
    pass

class FourierDemo(MovingCameraScene):
    def construct(self):
        pass
`;
  assert.equal(detectManimSceneName(code), 'FourierDemo');

  const args = buildManimBwrapArgs({
    venvDir: '/home/test/.local/share/adstratica/manim-venv',
    hostSceneFile: '/tmp/scene.py',
    hostRunnerFile: '/tmp/runner.py',
    hostTexmfCnfFile: '/tmp/texmf.cnf',
    hostOutDir: '/tmp/out',
    sceneName: 'FourierDemo',
    quality: 'ql',
    format: 'mp4',
  });

  // Verify mandatory bubblewrap isolation flags
  assert.ok(args.includes('--unshare-all'));
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--disable-userns'));
  assert.ok(args.includes('--die-with-parent'));
  assert.ok(args.includes('--new-session'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(!args.includes('--share-net'));

  // Verify read-only binds of /usr + Manim venv + restrictive texmf.cnf
  const roBindPairs: Array<[string, string]> = [];
  for (let i = 0; i < args.length - 2; i++) {
    if (args[i] === '--ro-bind') {
      roBindPairs.push([args[i + 1]!, args[i + 2]!]);
    }
  }
  assert.ok(roBindPairs.some(([s, d]) => s === '/usr' && d === '/usr'));
  assert.ok(
    roBindPairs.some(
      ([s, d]) => s === '/home/test/.local/share/adstratica/manim-venv' && d === '/opt/manim-venv',
    ),
  );
  assert.ok(roBindPairs.some(([s, d]) => s === '/tmp/texmf.cnf' && d === '/work/texmf/texmf.cnf'));

  // Verify size-capped tmpfs for /tmp and /work
  assert.ok(
    args.some((a, i) => a === '--tmpfs' && args[i + 1] === '/tmp'),
    'Expected --tmpfs /tmp in bwrap args',
  );
  assert.ok(
    args.some((a, i) => a === '--tmpfs' && args[i + 1] === '/work'),
    'Expected --tmpfs /work in bwrap args',
  );

  // Verify prlimit CPU / AS / fsize caps
  assert.ok(args.includes('/usr/bin/prlimit'));
  assert.ok(args.some((a) => a.startsWith('--cpu=')));
  assert.ok(args.some((a) => a.startsWith('--as=')));
  assert.ok(args.some((a) => a.startsWith('--fsize=')));

  // Verify restrictive texmf.cnf settings
  assert.match(RESTRICTIVE_TEXMF_CNF, /openin_any\s*=\s*p/);
  assert.match(RESTRICTIVE_TEXMF_CNF, /openout_any\s*=\s*p/);
  assert.match(RESTRICTIVE_TEXMF_CNF, /shell_escape\s*=\s*f/);
});

test('Manim API: enforces 403 approval gate, path traversal protection, and clean MANIM_UNAVAILABLE when venv absent', async () => {
  const tmp = makeTempEnv();
  const prevVenv = process.env.ADSTRATICA_MANIM_VENV;
  process.env.ADSTRATICA_MANIM_VENV = path.join(tmp.base, 'nonexistent-venv');
  clearManimProbeCache();

  const { ctx, authHeaders } = await setupAuthedServer(tmp);
  try {
    const sampleCode = `from manim import *\nclass Demo(Scene):\n    def construct(self):\n        self.wait(0.1)\n`;
    const validHash = sha256(sampleCode);

    // 1. Status endpoint reports unavailable + missing deps
    const statusRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/mindspace/manim/status',
      headers: authHeaders,
    });
    assert.equal(statusRes.statusCode, 200);
    const statusBody = statusRes.json();
    assert.equal(statusBody.available, false);
    assert.equal(statusBody.manimVersion, null);
    assert.ok(Array.isArray(statusBody.missingDeps));
    assert.ok(statusBody.missingDeps.includes('manim-venv'));

    // 2. Unapproved requests ALWAYS return 403 (even when Manim venv is absent)
    const noApproval = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: sampleCode, codeHash: validHash },
    });
    assert.equal(noApproval.statusCode, 403);
    assert.equal(noApproval.json().code, 'APPROVAL_REQUIRED');

    const falseApproval = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: sampleCode, approved: false, codeHash: validHash },
    });
    assert.equal(falseApproval.statusCode, 403);
    assert.equal(falseApproval.json().code, 'APPROVAL_REQUIRED');

    // 3. Mismatched or invalid codeHash returns 403
    const badHash = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: sampleCode, approved: true, codeHash: sha256('different code') },
    });
    assert.equal(badHash.statusCode, 403);
    assert.equal(badHash.json().code, 'APPROVAL_HASH_MISMATCH');

    const malformedHash = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: sampleCode, approved: true, codeHash: 'not-a-sha256' },
    });
    assert.equal(malformedHash.statusCode, 403);
    assert.equal(malformedHash.json().code, 'APPROVAL_HASH_MISMATCH');

    // 4. Valid approval when Manim venv is absent returns clean 503 MANIM_UNAVAILABLE
    const unavailable = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: sampleCode, approved: true, codeHash: validHash },
    });
    assert.equal(unavailable.statusCode, 503);
    assert.equal(unavailable.json().code, 'MANIM_UNAVAILABLE');

    // 5. Media endpoint authentication & strict cacheKey hex validation (path traversal blocked)
    const unauthMedia = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${validHash}`,
    });
    assert.equal(unauthMedia.statusCode, 401);

    const dotDotRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/mindspace/manim/media/..',
      headers: authHeaders,
    });
    assert.ok(
      dotDotRes.statusCode === 400 || dotDotRes.statusCode === 404,
      `Expected 400 or 404 for dot-dot traversal, got ${dotDotRes.statusCode}`,
    );

    for (const badKey of ['etc-passwd', `${validHash}.mp4`, validHash.toUpperCase(), '..%2F..%2Fetc%2Fpasswd']) {
      const badRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/mindspace/manim/media/${badKey}`,
        headers: authHeaders,
      });
      assert.equal(badRes.statusCode, 400, `Expected 400 for bad cacheKey: ${badKey}`);
      assert.equal(badRes.json().code, 'INVALID_CACHE_KEY');
    }

    const missingMedia = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${validHash}`,
      headers: authHeaders,
    });
    assert.equal(missingMedia.statusCode, 404);
  } finally {
    await ctx.app.close();
    if (prevVenv === undefined) delete process.env.ADSTRATICA_MANIM_VENV;
    else process.env.ADSTRATICA_MANIM_VENV = prevVenv;
    clearManimProbeCache();
    tmp.cleanup();
  }
});

test('Manim sandbox isolation: blocks network access, host filesystem reads, and TeX shell_escape/openin escape', async () => {
  const tmp = makeTempEnv();
  const testVenv = createTestManimVenv(tmp.base);
  const hostCanaryPath = path.join(tmp.base, 'host-secret-canary.txt');
  fs.writeFileSync(hostCanaryPath, 'TOP_SECRET_HOST_CANARY_999', 'utf8');

  const prevVenv = process.env.ADSTRATICA_MANIM_VENV;
  process.env.ADSTRATICA_MANIM_VENV = testVenv;
  clearManimProbeCache();

  const { ctx, authHeaders } = await setupAuthedServer(tmp);
  try {
    // 1. Network escape attempt must be blocked by --unshare-all (no network namespace)
    const netEscapeCode = `
import socket
from manim import *

class NetEscape(Scene):
    def construct(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(2)
        s.connect(("1.1.1.1", 80))
        raise RuntimeError("NETWORK_SHOULD_NOT_CONNECT")
`;
    const netRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: netEscapeCode, approved: true, codeHash: sha256(netEscapeCode) },
    });
    assert.equal(netRes.statusCode, 202);
    const netJob = await waitForJobTerminal(ctx.app, authHeaders, netRes.json().jobId);
    assert.equal(netJob.status, 'failed');
    assert.doesNotMatch(netJob.stderr, /NETWORK_SHOULD_NOT_CONNECT/);
    assert.match(netJob.stderr, /OSError|Network is unreachable|Errno/i);

    // 2. Host filesystem escape attempt must be blocked
    const fsEscapeCode = `
from manim import *

class FsEscape(Scene):
    def construct(self):
        with open(${JSON.stringify(hostCanaryPath)}, "r") as f:
            data = f.read()
        raise RuntimeError("LEAKED:" + data)
`;
    const fsRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: { code: fsEscapeCode, approved: true, codeHash: sha256(fsEscapeCode) },
    });
    assert.equal(fsRes.statusCode, 202);
    const fsJob = await waitForJobTerminal(ctx.app, authHeaders, fsRes.json().jobId);
    assert.equal(fsJob.status, 'failed');
    assert.doesNotMatch(fsJob.stderr, /TOP_SECRET_HOST_CANARY_999/);
    assert.match(fsJob.stderr, /FileNotFoundError|PermissionError/i);

    // 3. TeX shell_escape / openin_any=p restriction inside sandbox
    if (fs.existsSync('/usr/bin/pdflatex')) {
      const texEscapeCode = `
import subprocess
from manim import *

class TexEscape(Scene):
    def construct(self):
        tex = r"""\\documentclass{article}
\\begin{document}
\\immediate\\write18{echo PWNED > /work/out/pwned.txt}
\\input{/etc/os-release}
\\end{document}
"""
        with open("/work/test_escape.tex", "w") as f:
            f.write(tex)
        p = subprocess.run(
            ["/usr/bin/pdflatex", "-interaction=nonstopmode", "-halt-on-error", "/work/test_escape.tex"],
            cwd="/work",
            capture_output=True,
            text=True,
        )
        assert not os.path.exists("/work/out/pwned.txt"), "shell_escape was NOT blocked!"
        assert p.returncode != 0, "openin_any=p did NOT block absolute /etc/os-release input!"
`;
      const texCodeFixed = `import os\n${texEscapeCode}`;
      const texRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/manim/render',
        headers: authHeaders,
        payload: { code: texCodeFixed, approved: true, codeHash: sha256(texCodeFixed) },
      });
      assert.equal(texRes.statusCode, 202);
      const texJob = await waitForJobTerminal(ctx.app, authHeaders, texRes.json().jobId);
      assert.equal(texJob.status, 'completed', `TeX restriction check failed: ${texJob.stderr}`);
    }
  } finally {
    await ctx.app.close();
    if (prevVenv === undefined) delete process.env.ADSTRATICA_MANIM_VENV;
    else process.env.ADSTRATICA_MANIM_VENV = prevVenv;
    clearManimProbeCache();
    tmp.cleanup();
  }
});

test('Manim render pipeline: MP4 + poster PNG, Range streaming, cache hit, PDF export poster snapshot, and cancel kills orphans', async () => {
  const tmp = makeTempEnv();
  const testVenv = createTestManimVenv(tmp.base);
  const prevVenv = process.env.ADSTRATICA_MANIM_VENV;
  process.env.ADSTRATICA_MANIM_VENV = testVenv;
  clearManimProbeCache();

  const { ctx, authHeaders } = await setupAuthedServer(tmp);
  try {
    const validScene = `from manim import *

class CircleDemo(Scene):
    def construct(self):
        c = Circle(color=BLUE)
        self.play(Create(c))
        self.wait(0.2)
`;
    const codeHash = sha256(validScene);

    // 1. Render valid Scene -> async 202 -> completed with MP4 + poster PNG
    const startRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: {
        code: validScene,
        quality: 'ql',
        format: 'mp4',
        approved: true,
        codeHash,
      },
    });
    assert.equal(startRes.statusCode, 202);
    const startBody = startRes.json();
    assert.equal(startBody.cached, false);
    assert.ok(typeof startBody.jobId === 'string');

    const completedJob = await waitForJobTerminal(ctx.app, authHeaders, startBody.jobId);
    assert.equal(completedJob.status, 'completed', `Unexpected failure: ${completedJob.stderr}`);
    assert.ok(completedJob.artifact);
    const { cacheKey } = completedJob.artifact;
    assert.equal(cacheKey, computeManimCacheKey(validScene, 'CircleDemo', 'ql', 'mp4'));
    assert.equal(completedJob.artifact.mimeType, 'video/mp4');
    assert.ok(completedJob.artifact.sizeBytes > 100);
    assert.ok(completedJob.artifact.posterSizeBytes > 50);

    // 2. Media streaming: full 200 + Range 206 + invalid Range 416 + poster PNG
    const fullMediaRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${cacheKey}`,
      headers: authHeaders,
    });
    assert.equal(fullMediaRes.statusCode, 200);
    assert.equal(fullMediaRes.headers['content-type'], 'video/mp4');
    assert.equal(fullMediaRes.headers['accept-ranges'], 'bytes');
    const fullBuf = fullMediaRes.rawPayload;
    assert.equal(fullBuf.length, completedJob.artifact.sizeBytes);
    assert.ok(fullBuf.subarray(4, 8).toString('ascii') === 'ftyp', 'Expected valid MP4 ftyp box');

    const rangeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${cacheKey}`,
      headers: { ...authHeaders, range: 'bytes=0-63' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-63/${fullBuf.length}`);
    assert.equal(rangeRes.rawPayload.length, 64);
    assert.ok(rangeRes.rawPayload.equals(fullBuf.subarray(0, 64)));

    const badRangeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${cacheKey}`,
      headers: { ...authHeaders, range: 'bytes=99999999-' },
    });
    assert.equal(badRangeRes.statusCode, 416);

    const posterRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/manim/media/${cacheKey}?variant=poster`,
      headers: authHeaders,
    });
    assert.equal(posterRes.statusCode, 200);
    assert.equal(posterRes.headers['content-type'], 'image/png');
    assert.ok(
      posterRes.rawPayload.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      'Expected valid PNG magic bytes',
    );

    // 3. Cache hit returns 200 immediately with cached: true and no new job
    const cachedRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: {
        code: validScene,
        quality: 'ql',
        format: 'mp4',
        approved: true,
        codeHash,
      },
    });
    assert.equal(cachedRes.statusCode, 200);
    const cachedBody = cachedRes.json();
    assert.equal(cachedBody.cached, true);
    assert.equal(cachedBody.jobId, null);
    assert.equal(cachedBody.status, 'completed');
    assert.equal(cachedBody.artifact.cacheKey, cacheKey);

    // 4. PDF export embeds cached poster PNG snapshot for both fenced ```manim and adstraticaKind='manim' nodes
    const mindspaceService = new MindspaceService(ctx.db, ctx.vaultService);
    const layer = await mindspaceService.createLayer({ name: 'Manim PDF Test Layer' });
    await mindspaceService.createNode({
      layerId: layer.id,
      type: 'text',
      label: 'Markdown Note With Manim',
      text: `# Animation Note\n\n\`\`\`manim\n${validScene}\`\`\`\n`,
      x: 40,
      y: 40,
      width: 320,
      height: 200,
    });
    await mindspaceService.createNode({
      layerId: layer.id,
      type: 'text',
      label: 'Dedicated Manim Node',
      text: validScene,
      x: 420,
      y: 40,
      width: 340,
      height: 220,
      extra: {
        adstraticaKind: 'manim',
        manimCacheKey: cacheKey,
        manimSceneName: 'CircleDemo',
      },
    });

    const exportHtml = await buildMindspaceExportHtml(
      ctx.db,
      mindspaceService,
      ctx.vaultService,
      { layerId: layer.id, mode: 'layer' },
      { dataDir: tmp.dataDir },
    );
    const pngImgMatches = exportHtml.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/g) ?? [];
    assert.ok(
      pngImgMatches.length >= 2,
      `Expected >=2 embedded Manim PNG poster snapshots in export HTML, got ${pngImgMatches.length}`,
    );
    assert.ok(exportHtml.includes('[MANIM] ANIMATION'));

    // 5. Cancel cleanly kills bubblewrap process group with ZERO orphan child processes
    const orphanMarker = `ADSTRATICA_CANCEL_MARKER_${crypto.randomBytes(6).toString('hex')}`;
    const slowScene = `import subprocess, time
from manim import *

class SlowCancelScene(Scene):
    def construct(self):
        subprocess.Popen(["/usr/bin/python3", "-c", "import time; time.sleep(60)", "${orphanMarker}"])
        time.sleep(60)
`;
    const slowRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: {
        code: slowScene,
        approved: true,
        codeHash: sha256(slowScene),
      },
    });
    assert.equal(slowRes.statusCode, 202);
    const slowJobId = slowRes.json().jobId as string;

    // Wait briefly for the sandboxed child process to spawn inside bwrap
    const spawnDeadline = Date.now() + 5_000;
    while (Date.now() < spawnDeadline) {
      if (findHostProcessesContaining(orphanMarker).length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(
      findHostProcessesContaining(orphanMarker).length > 0,
      'Expected slow child process to be running before cancel',
    );

    const cancelRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/mindspace/manim/jobs/${slowJobId}/cancel`,
      headers: authHeaders,
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(cancelRes.json().job.status, 'cancelled');

    // Wait briefly and verify zero orphan processes remain
    await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(
      findHostProcessesContaining(orphanMarker),
      [],
      'Expected zero orphan child processes after cancel',
    );
  } finally {
    await ctx.app.close();
    if (prevVenv === undefined) delete process.env.ADSTRATICA_MANIM_VENV;
    else process.env.ADSTRATICA_MANIM_VENV = prevVenv;
    clearManimProbeCache();
    tmp.cleanup();
  }
});

test('ManimDiskCache: bounded LRU eviction removes least-recently-accessed entries', () => {
  const tmp = makeTempEnv('adstratica-manim-lru-');
  try {
    const cache = new ManimDiskCache(tmp.dataDir, { maxEntries: 2, maxBytes: 10 * 1024 * 1024 });
    const srcMedia = path.join(tmp.base, 'sample.mp4');
    const srcPoster = path.join(tmp.base, 'sample.png');
    fs.writeFileSync(srcMedia, Buffer.alloc(128, 0x41));
    fs.writeFileSync(srcPoster, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]));

    const k1 = sha256('scene-1');
    const k2 = sha256('scene-2');
    const k3 = sha256('scene-3');

    cache.put({
      cacheKey: k1,
      codeHash: sha256('c1'),
      sceneName: 'S1',
      quality: 'ql',
      format: 'mp4',
      sourceMediaPath: srcMedia,
      sourcePosterPath: srcPoster,
    });
    // Ensure distinct timestamps
    const m1Path = path.join(cache.cacheDir, `${k1}.meta.json`);
    const m1 = JSON.parse(fs.readFileSync(m1Path, 'utf8'));
    m1.lastAccessedAtMs = 1000;
    fs.writeFileSync(m1Path, JSON.stringify(m1));

    cache.put({
      cacheKey: k2,
      codeHash: sha256('c2'),
      sceneName: 'S2',
      quality: 'ql',
      format: 'mp4',
      sourceMediaPath: srcMedia,
      sourcePosterPath: srcPoster,
    });
    const m2Path = path.join(cache.cacheDir, `${k2}.meta.json`);
    const m2 = JSON.parse(fs.readFileSync(m2Path, 'utf8'));
    m2.lastAccessedAtMs = 2000;
    fs.writeFileSync(m2Path, JSON.stringify(m2));

    // Touch k1 so k2 becomes least-recently used
    assert.ok(cache.get(k1));

    // Inserting k3 should evict k2 and retain k1 + k3
    cache.put({
      cacheKey: k3,
      codeHash: sha256('c3'),
      sceneName: 'S3',
      quality: 'ql',
      format: 'mp4',
      sourceMediaPath: srcMedia,
      sourcePosterPath: srcPoster,
    });

    assert.equal(cache.get(k2), null, 'Expected LRU entry k2 to be evicted');
    assert.ok(cache.get(k1), 'Expected recently accessed k1 to remain');
    assert.ok(cache.get(k3), 'Expected newly inserted k3 to remain');
  } finally {
    tmp.cleanup();
  }
});

test('Manim real CE venv end-to-end render (runs when isolated Manim CE venv is installed)', async (t) => {
  const defaultVenv =
    process.env.ADSTRATICA_MANIM_VENV?.trim() ||
    path.join(os.homedir(), '.local', 'share', 'adstratica', 'manim-venv');
  if (!fs.existsSync(path.join(defaultVenv, 'bin', 'manim'))) {
    t.skip(`Real Manim CE venv not installed at ${defaultVenv}; run scripts/setup-manim-venv.sh to enable`);
    return;
  }

  const tmp = makeTempEnv('adstratica-manim-real-');
  clearManimProbeCache();
  const { ctx, authHeaders } = await setupAuthedServer(tmp);
  try {
    const code = `from manim import *

class RealSmokeScene(Scene):
    def construct(self):
        dot = Dot(color=BLUE)
        self.add(dot)
        self.wait(0.2)
`;
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/manim/render',
      headers: authHeaders,
      payload: {
        code,
        quality: 'ql',
        format: 'mp4',
        approved: true,
        codeHash: sha256(code),
      },
    });
    assert.equal(res.statusCode, 202);
    const done = await waitForJobTerminal(ctx.app, authHeaders, res.json().jobId, 90_000);
    assert.equal(done.status, 'completed', `Real Manim render failed: ${done.stderr}`);
    assert.ok(done.artifact && done.artifact.sizeBytes > 0 && done.artifact.posterSizeBytes > 0);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
