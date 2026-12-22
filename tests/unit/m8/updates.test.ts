import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  compareSemver,
  isNewerSemver,
  isValidSemver,
  isVersionAllowedForChannel,
  parseSemver,
  type AndroidUpdateManifest,
  type FirefoxUpdatesManifest,
  type ReleaseManifest,
  type TauriUpdaterManifest,
  type UpdateHistoryResponse,
  type UpdateStatusResponse,
} from '../../../packages/shared/dist/index.js';
import { buildServer } from '../../../apps/server/dist/index.js';
import { runReleaseSignerCli } from '../../../apps/server/dist/modules/updates/releaseSignerCli.js';
import {
  FIREFOX_EXTENSION_ID,
  buildAndroidUpdateManifest,
  buildFirefoxUpdatesManifest,
  buildTauriUpdaterManifest,
  computeSha256Hex,
  generateEd25519KeyPair,
  signEd25519,
  signReleaseManifest,
  signTauriMinisign,
  verifyArtifactBuffer,
  verifyEd25519,
  verifyReleaseManifest,
  verifySha256,
  verifyTauriMinisign,
} from '../../../apps/server/dist/modules/updates/service.js';

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../..');
const OTA_APPLY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'ota-apply.sh');

function makeTempDirs(prefix = 'adstratica-updates-test-') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(base, 'data');
  const releasesDir = path.join(dataDir, 'releases');
  const vaultDir = path.join(base, 'vault');
  const ttrpgDir = path.join(base, 'ttrpg');
  fs.mkdirSync(releasesDir, { recursive: true });
  return {
    base,
    dataDir,
    releasesDir,
    vaultDir,
    ttrpgDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function createRealServerTarball(
  outArchivePath: string,
  version: string,
  copilotMarker: string,
): Promise<Buffer> {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-tar-stage-'));
  try {
    fs.mkdirSync(path.join(stageDir, 'apps', 'server', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(stageDir, 'apps', 'web', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(stageDir, 'packages', 'shared', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(stageDir, 'services', 'copilot', 'adstratica_copilot'), {
      recursive: true,
    });

    fs.writeFileSync(path.join(stageDir, 'RELEASE_VERSION'), `${version}\n`, 'utf8');
    fs.writeFileSync(
      path.join(stageDir, 'apps', 'server', 'dist', 'index.js'),
      `// Adstratica Server ${version}\nexport const VERSION = '${version}';\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(stageDir, 'apps', 'web', 'dist', 'index.html'),
      `<!doctype html><html><body>Adstratica Web ${version}</body></html>\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(stageDir, 'services', 'copilot', 'adstratica_copilot', '__init__.py'),
      `__version__ = "${version}"\nMARKER = "${copilotMarker}"\n`,
      'utf8',
    );

    fs.mkdirSync(path.dirname(outArchivePath), { recursive: true });
    await execFileAsync('tar', ['-czf', outArchivePath, '-C', stageDir, '.']);
    return fs.readFileSync(outArchivePath);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

test('Ed25519 + SHA-256 + Minisign Verification: accepts valid signatures across key formats and rejects unsigned or tampered payloads', () => {
  const kp1 = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));
  const kp2 = generateEd25519KeyPair(Buffer.from('ADSTRAT2', 'ascii'));

  const payload = Buffer.from('adstratica-ota-signed-binary-payload-v0.2.0', 'utf8');
  const sha = computeSha256Hex(payload);
  const sig = signEd25519(payload, kp1.privateKeyBase64);

  // Valid across raw 32-byte base64, SPKI PEM, and Tauri minisign public key formats
  assert.equal(verifySha256(payload, sha), true);
  assert.equal(verifyEd25519(payload, sig, kp1.publicKeyBase64), true);
  assert.equal(verifyEd25519(payload, sig, kp1.publicKeyPem), true);
  assert.equal(verifyEd25519(payload, sig, kp1.tauriPubkeyBase64), true);
  assert.deepEqual(
    verifyArtifactBuffer(payload, { sha256: sha, ed25519Signature: sig }, kp1.publicKeyBase64),
    { valid: true },
  );

  // Rejects tampered payload bytes
  const tamperedPayload = Buffer.from(payload);
  tamperedPayload[0]! ^= 0x01;
  assert.equal(verifySha256(tamperedPayload, sha), false);
  assert.equal(verifyEd25519(tamperedPayload, sig, kp1.publicKeyBase64), false);
  const badChecksumRes = verifyArtifactBuffer(
    tamperedPayload,
    { sha256: sha, ed25519Signature: sig },
    kp1.publicKeyBase64,
  );
  assert.equal(badChecksumRes.valid, false);
  assert.equal(badChecksumRes.code, 'CHECKSUM_MISMATCH');

  // Even if attacker recomputes SHA-256 for tampered payload, Ed25519 signature MUST reject
  const attackerSha = computeSha256Hex(tamperedPayload);
  const badSigRes = verifyArtifactBuffer(
    tamperedPayload,
    { sha256: attackerSha, ed25519Signature: sig },
    kp1.publicKeyBase64,
  );
  assert.equal(badSigRes.valid, false);
  assert.equal(badSigRes.code, 'INVALID_SIGNATURE');

  // Rejects flipped bit in signature, wrong public key, and missing/unsigned signature
  const sigBytes = Buffer.from(sig, 'base64');
  sigBytes[17]! ^= 0x80;
  assert.equal(verifyEd25519(payload, sigBytes.toString('base64'), kp1.publicKeyBase64), false);
  assert.equal(verifyEd25519(payload, sig, kp2.publicKeyBase64), false);
  assert.equal(verifyEd25519(payload, '', kp1.publicKeyBase64), false);
  assert.equal(verifyEd25519(payload, null, kp1.publicKeyBase64), false);
  assert.equal(
    verifyArtifactBuffer(payload, { sha256: sha, ed25519Signature: '' }, kp1.publicKeyBase64).code,
    'UNSIGNED_ARTIFACT',
  );

  // Tauri v2 minisign (BLAKE2b-512 prehashed + signed trusted comment) verification
  const tauriSig = signTauriMinisign(payload, kp1.privateKeyBase64, 'adstratica_0.2.0_amd64.AppImage');
  assert.equal(verifyTauriMinisign(payload, tauriSig, kp1.tauriPubkeyBase64), true);
  assert.equal(verifyTauriMinisign(tamperedPayload, tauriSig, kp1.tauriPubkeyBase64), false);
  assert.equal(verifyTauriMinisign(payload, tauriSig, kp2.tauriPubkeyBase64), false);

  // ReleaseManifest canonical Ed25519 signing & tamper detection
  const manifest = signReleaseManifest(
    {
      schemaVersion: 1,
      version: '0.2.0',
      channel: 'stable',
      publishedAt: '2026-12-15T00:00:00.000Z',
      releaseNotes: 'Signed OTA Update',
      minNativeAndroidVersionCode: 1,
      nativeAndroidVersionCode: 2,
      artifacts: {
        server: {
          target: 'server',
          version: '0.2.0',
          filename: 'adstratica-server-0.2.0.tar.gz',
          url: 'https://adstratica.stellarica.local/api/v1/updates/artifacts/server/adstratica-server-0.2.0.tar.gz',
          sha256: sha,
          sizeBytes: payload.length,
          ed25519Signature: sig,
        },
      },
    },
    kp1.privateKeyBase64,
  );

  assert.equal(verifyReleaseManifest(manifest, kp1.publicKeyBase64).valid, true);

  // Tampering releaseNotes or version or stripping signature MUST fail
  assert.equal(
    verifyReleaseManifest({ ...manifest, version: '0.3.0' }, kp1.publicKeyBase64).code,
    'INVALID_SIGNATURE',
  );
  assert.equal(
    verifyReleaseManifest({ ...manifest, manifestSignature: undefined }, kp1.publicKeyBase64).code,
    'UNSIGNED_MANIFEST',
  );
});

test('SemVer 2.0 Comparison & Channel Filtering: handles prereleases, numeric identifiers, build metadata, and invalid versions', () => {
  assert.equal(isValidSemver('0.1.0'), true);
  assert.equal(isValidSemver('v1.2.3-beta.1+sha.deadbeef'), true);
  assert.equal(isValidSemver('01.1.0'), false);
  assert.equal(isValidSemver('1.2'), false);
  assert.equal(isValidSemver('latest'), false);
  assert.equal(parseSemver('not-a-version'), null);

  const ordered = [
    '0.1.0',
    '0.1.1',
    '0.2.0-alpha.1',
    '0.2.0-alpha.2',
    '0.2.0-alpha.10',
    '0.2.0-beta.1',
    '0.2.0-beta.2',
    '0.2.0-rc.1',
    '0.2.0',
    '1.0.0',
  ];

  for (let i = 0; i < ordered.length; i += 1) {
    assert.equal(compareSemver(ordered[i]!, ordered[i]!), 0);
    for (let j = i + 1; j < ordered.length; j += 1) {
      assert.equal(
        compareSemver(ordered[i]!, ordered[j]!),
        -1,
        `Expected ${ordered[i]} < ${ordered[j]}`,
      );
      assert.equal(
        compareSemver(ordered[j]!, ordered[i]!),
        1,
        `Expected ${ordered[j]} > ${ordered[i]}`,
      );
      assert.equal(isNewerSemver(ordered[j]!, ordered[i]!), true);
      assert.equal(isNewerSemver(ordered[i]!, ordered[j]!), false);
    }
  }

  // Build metadata does not affect version precedence
  assert.equal(compareSemver('0.2.0+build.1', '0.2.0+build.99'), 0);
  assert.equal(compareSemver('v0.2.0', '0.2.0'), 0);

  // Channel gating: stable rejects pre-releases, beta accepts both
  assert.equal(isVersionAllowedForChannel('0.2.0-beta.1', 'stable'), false);
  assert.equal(isVersionAllowedForChannel('0.2.0', 'stable'), true);
  assert.equal(isVersionAllowedForChannel('0.2.0-beta.1', 'beta'), true);
  assert.equal(isVersionAllowedForChannel('0.2.0', 'beta'), true);

  assert.throws(() => compareSemver('invalid', '0.1.0'), TypeError);
});

test('Manifest Generators & Authenticated Feed Endpoints: serves signed Tauri v2, Android two-tier, and Firefox updates.json feeds', async () => {
  const tmp = makeTempDirs('adstratica-feeds-test-');
  const kp = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));

  // Stage signed release v0.2.0 artifacts using releaseSignerCli
  const channelOutDir = path.join(tmp.releasesDir, 'stable');
  fs.mkdirSync(path.join(channelOutDir, 'artifacts', 'server'), { recursive: true });
  fs.mkdirSync(path.join(channelOutDir, 'artifacts', 'desktop'), { recursive: true });
  fs.mkdirSync(path.join(channelOutDir, 'artifacts', 'android'), { recursive: true });
  fs.mkdirSync(path.join(channelOutDir, 'artifacts', 'firefox'), { recursive: true });

  await createRealServerTarball(
    path.join(channelOutDir, 'artifacts', 'server', 'adstratica-server-0.2.0.tar.gz'),
    '0.2.0',
    'copilot-v0.2.0',
  );
  fs.writeFileSync(
    path.join(channelOutDir, 'artifacts', 'desktop', 'adstratica_0.2.0_amd64.AppImage'),
    Buffer.from('FAKE_ELF_APPIMAGE_BINARY_PAYLOAD_0.2.0', 'utf8'),
  );
  const webBundlePayload = Buffer.from('PK_SIMULATED_WEB_DIST_ZIP_0.2.0', 'utf8');
  fs.writeFileSync(path.join(channelOutDir, 'artifacts', 'android', 'web-dist.zip'), webBundlePayload);
  fs.writeFileSync(
    path.join(channelOutDir, 'artifacts', 'android', 'adstratica-0.2.0.apk'),
    Buffer.from('FAKE_SIGNED_ANDROID_APK_PAYLOAD_0.2.0', 'utf8'),
  );
  fs.writeFileSync(
    path.join(channelOutDir, 'artifacts', 'firefox', 'adstratica-discord-bridge-0.2.0.xpi'),
    Buffer.from('FAKE_FIREFOX_XPI_PAYLOAD_0.2.0', 'utf8'),
  );

  runReleaseSignerCli([
    'manifest',
    '--out-dir',
    channelOutDir,
    '--version',
    '0.2.0',
    '--channel',
    'stable',
    '--signing-key',
    kp.privateKeyBase64,
    '--base-url',
    'https://hub.stellarica.local',
    '--release-notes',
    '- Phase 2 Full-Stack OTA\n- Ed25519 verification',
    '--android-version-code',
    '2',
    '--min-android-version-code',
    '1',
  ]);

  // Verify unit-level manifest generators directly
  const generatedManifest = JSON.parse(
    fs.readFileSync(path.join(channelOutDir, 'release-manifest.json'), 'utf8'),
  ) as ReleaseManifest;
  assert.equal(verifyReleaseManifest(generatedManifest, kp.publicKeyBase64).valid, true);

  const unitTauri = buildTauriUpdaterManifest(
    generatedManifest,
    'https://hub.stellarica.local',
    'ufeed_test',
  );
  assert.ok(unitTauri);
  assert.equal(unitTauri.version, '0.2.0');
  assert.ok(unitTauri.platforms['linux-x86_64']?.url.includes('token=ufeed_test'));
  assert.equal(
    verifyTauriMinisign(
      Buffer.from('FAKE_ELF_APPIMAGE_BINARY_PAYLOAD_0.2.0', 'utf8'),
      unitTauri.platforms['linux-x86_64']!.signature,
      kp.tauriPubkeyBase64,
    ),
    true,
  );

  const unitAndroid = buildAndroidUpdateManifest(
    generatedManifest,
    'https://hub.stellarica.local',
    kp.publicKeyBase64,
    'ufeed_test',
    kp.privateKeyBase64,
  );
  assert.equal(unitAndroid.webBundle?.version, '0.2.0');
  assert.equal(unitAndroid.webBundle?.minNativeVersionCode, 1);
  assert.equal(unitAndroid.nativeApk?.versionCode, 2);
  assert.ok(unitAndroid.manifestSignature);

  const unitFirefox = buildFirefoxUpdatesManifest(
    generatedManifest,
    'https://hub.stellarica.local',
    'ufeed_test',
  );
  assert.equal(unitFirefox.addons[FIREFOX_EXTENSION_ID]?.updates[0]?.version, '0.2.0');
  assert.match(
    unitFirefox.addons[FIREFOX_EXTENSION_ID]!.updates[0]!.update_hash,
    /^sha256:[0-9a-f]{64}$/,
  );

  // Boot Fastify server and test HTTP routes + auth + signed feed tokens
  const ctx = await buildServer({
    dbPath: path.join(tmp.dataDir, 'adstratica.db'),
    dataDir: tmp.dataDir,
    releasesDir: tmp.releasesDir,
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    serverVersion: '0.1.0',
    enableWatcher: false,
  });

  try {
    // 1. Owner admin endpoints reject unauthenticated requests with 401
    for (const ep of [
      { method: 'GET' as const, url: '/api/v1/updates/status' },
      { method: 'POST' as const, url: '/api/v1/updates/check' },
      { method: 'POST' as const, url: '/api/v1/updates/server/apply' },
      { method: 'GET' as const, url: '/api/v1/updates/history' },
    ]) {
      const unauth = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(unauth.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }

    // 1b. Client feeds & artifacts are public (signed artifacts; AMO-signed update_url has no token)
    for (const url of [
      '/api/v1/updates/feeds/tauri',
      '/api/v1/updates/feeds/tauri/linux/x86_64/0.1.0',
      '/api/v1/updates/feeds/android',
      '/api/v1/updates/feeds/firefox/updates.json',
      '/api/v1/updates/artifacts/android/web-dist.zip',
    ]) {
      const anon = await ctx.app.inject({ method: 'GET', url });
      assert.notEqual(anon.statusCode, 401, `Expected public access on GET ${url}`);
    }

    // 2. Setup owner account & configure public key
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
    const ownerToken = setupRes.json().token as string;
    const authHeaders = { authorization: `Bearer ${ownerToken}` };

    // Configure upstream only; the server still holds the default (placeholder) verification key
    const cfgRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/updates/config',
      headers: authHeaders,
      payload: { channel: 'stable', upstreamUrl: 'local://releases' },
    });
    assert.equal(cfgRes.statusCode, 200);
    assert.notEqual(cfgRes.json().publicKeyBase64, kp.publicKeyBase64);

    // Check with the wrong key rejects the manifest
    const wrongKeyCheck = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/check',
      headers: authHeaders,
      payload: {},
    });
    assert.notEqual(wrongKeyCheck.statusCode, 200);
    assert.match(wrongKeyCheck.body, /INVALID_SIGNATURE/);

    // 3. Regression: a key sent with POST /check (Settings "Check" with an edited key) is saved
    //    before verifying, not silently dropped -> detects signed v0.2.0
    const checkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/check',
      headers: authHeaders,
      payload: { channel: 'stable', upstreamUrl: 'local://releases', publicKeyBase64: kp.publicKeyBase64 },
    });
    assert.equal(checkRes.statusCode, 200);
    const checkBody = checkRes.json() as UpdateStatusResponse;
    assert.equal(checkBody.updateAvailable, true);
    assert.equal(checkBody.latestVersion, '0.2.0');
    assert.equal(checkBody.publicKeyBase64, kp.publicKeyBase64);
    assert.ok(checkBody.feedToken.startsWith('ufeed_'));
    const feedToken = checkBody.feedToken;

    // 4. Scoped feed token CANNOT access owner admin endpoints (must return 401)
    const feedOnOwner = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: { authorization: `Bearer ${feedToken}` },
      payload: { confirm: true, createBackup: true },
    });
    assert.equal(feedOnOwner.statusCode, 401);

    // Tampered/expired feed tokens are treated as anonymous on public feeds (never 401),
    // and are never echoed back into served artifact URLs
    const tamperedFeedTok = `${feedToken.slice(0, -2)}AA`;
    const badFeedRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/updates/feeds/android?token=${encodeURIComponent(tamperedFeedTok)}`,
    });
    assert.notEqual(badFeedRes.statusCode, 401);
    assert.equal(badFeedRes.body.includes(encodeURIComponent(tamperedFeedTok)), false);

    // 5. Tauri dynamic feed returns 200 when 0.1.0 < 0.2.0, and 204 when 0.2.0 >= 0.2.0
    const tauriNewerRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/updates/feeds/tauri/linux/x86_64/0.1.0?token=${encodeURIComponent(feedToken)}`,
    });
    assert.equal(tauriNewerRes.statusCode, 200);
    const tauriJson = tauriNewerRes.json() as TauriUpdaterManifest;
    assert.equal(tauriJson.version, '0.2.0');
    assert.ok(tauriJson.platforms['linux-x86_64']?.signature);
    // AppImage artifact: advertised for AppImage installs, never for .deb installs
    assert.equal(tauriJson.platforms['linux-x86_64-appimage']?.url, tauriJson.platforms['linux-x86_64']?.url);
    assert.equal(tauriJson.platforms['linux-x86_64-deb'], undefined);

    const tauriCurrentRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/updates/feeds/tauri/linux/x86_64/0.2.0?token=${encodeURIComponent(feedToken)}`,
    });
    assert.equal(tauriCurrentRes.statusCode, 204);

    // 6. Android feed & verified artifact download (plus tamper rejection on download!)
    const androidFeedRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/updates/feeds/android?token=${encodeURIComponent(feedToken)}`,
    });
    assert.equal(androidFeedRes.statusCode, 200);
    const androidJson = androidFeedRes.json() as AndroidUpdateManifest;
    assert.equal(androidJson.webBundle?.version, '0.2.0');
    assert.equal(androidJson.nativeApk?.versionCode, 2);

    const dlUrl = new URL(androidJson.webBundle!.url);
    const dlRes = await ctx.app.inject({
      method: 'GET',
      url: `${dlUrl.pathname}${dlUrl.search}`,
    });
    assert.equal(dlRes.statusCode, 200);
    assert.deepEqual(dlRes.rawPayload, webBundlePayload);

    // Corrupt web-dist.zip on disk -> server MUST refuse to serve tampered artifact (422)
    fs.writeFileSync(
      path.join(channelOutDir, 'artifacts', 'android', 'web-dist.zip'),
      Buffer.from('CORRUPTED_TAMPERED_ZIP_BYTES', 'utf8'),
    );
    const corruptedDlRes = await ctx.app.inject({
      method: 'GET',
      url: `${dlUrl.pathname}${dlUrl.search}`,
    });
    assert.equal(corruptedDlRes.statusCode, 422);

    // 7. Firefox updates.json feed
    const fxRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/updates/feeds/firefox/updates.json?token=${encodeURIComponent(feedToken)}`,
    });
    assert.equal(fxRes.statusCode, 200);
    const fxJson = fxRes.json() as FirefoxUpdatesManifest;
    assert.equal(fxJson.addons[FIREFOX_EXTENSION_ID]?.updates[0]?.version, '0.2.0');
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Server + Copilot OTA Apply & Rollback Simulation: enforces confirmation + VACUUM INTO backup, rejects tampered archives, auto-rolls back via ota-apply.sh on health failure, and deploys cleanly on healthy boot', async () => {
  const tmp = makeTempDirs('adstratica-ota-rollback-');
  const kp = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));

  const installDir = path.join(tmp.base, 'deployments');
  const copilotSyncDir = path.join(tmp.base, 'copilot-live');
  const prevReleaseDir = path.join(installDir, 'releases', 'release-0.1.0-initial');
  fs.mkdirSync(path.join(prevReleaseDir, 'apps', 'server', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(prevReleaseDir, 'services', 'copilot', 'adstratica_copilot'), {
    recursive: true,
  });
  fs.mkdirSync(path.join(copilotSyncDir, 'adstratica_copilot'), { recursive: true });

  fs.writeFileSync(path.join(prevReleaseDir, 'RELEASE_VERSION'), '0.1.0\n', 'utf8');
  fs.writeFileSync(
    path.join(prevReleaseDir, 'services', 'copilot', 'adstratica_copilot', '__init__.py'),
    '__version__ = "0.1.0"\nMARKER = "copilot-v0.1.0"\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(copilotSyncDir, 'adstratica_copilot', '__init__.py'),
    '__version__ = "0.1.0"\nMARKER = "copilot-v0.1.0"\n',
    'utf8',
  );
  fs.symlinkSync(prevReleaseDir, path.join(installDir, 'current'));

  // Mock systemctl binary recording invocations
  const systemctlLog = path.join(tmp.base, 'systemctl.log');
  const mockSystemctl = path.join(tmp.base, 'mock-systemctl');
  fs.writeFileSync(
    mockSystemctl,
    `#!/usr/bin/env bash
echo "$*" >> "${systemctlLog}"
if [[ "$*" == *"is-active"* || "$*" == *"is-enabled"* ]]; then
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );

  // Mock health HTTP server covering both /api/v1/health and Copilot /health
  const copilotToken = 'secret_copilot_daemon_token_1234567890';
  const copilotTokenPath = path.join(tmp.base, 'copilot.token');
  fs.writeFileSync(copilotTokenPath, `${copilotToken}\n`, { mode: 0o600 });

  let serverHealthy = false;
  let copilotHealthy = true;

  const healthServer = http.createServer((req, res) => {
    if (req.url === '/api/v1/health') {
      if (serverHealthy) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', version: '0.2.0' }));
      } else {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error' }));
      }
      return;
    }
    if (req.url === '/copilot/health') {
      if (req.headers.authorization !== `Bearer ${copilotToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (copilotHealthy) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'OK', version: '0.2.0' }));
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'FAIL' }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => healthServer.listen(0, '127.0.0.1', () => resolve()));
  const healthAddr = healthServer.address();
  assert.ok(healthAddr && typeof healthAddr === 'object');
  const healthPort = healthAddr.port;

  // Stage signed release v0.2.0 in releasesDir/stable
  const channelOutDir = path.join(tmp.releasesDir, 'stable');
  const serverArchivePath = path.join(
    channelOutDir,
    'artifacts',
    'server',
    'adstratica-server-0.2.0.tar.gz',
  );
  const originalArchiveBytes = await createRealServerTarball(
    serverArchivePath,
    '0.2.0',
    'copilot-v0.2.0',
  );

  runReleaseSignerCli([
    'manifest',
    '--out-dir',
    channelOutDir,
    '--version',
    '0.2.0',
    '--channel',
    'stable',
    '--signing-key',
    kp.privateKeyBase64,
  ]);

  const dbPath = path.join(tmp.dataDir, 'adstratica.db');
  const ctx = await buildServer({
    dbPath,
    dataDir: tmp.dataDir,
    releasesDir: tmp.releasesDir,
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    serverVersion: '0.1.0',
    enableWatcher: false,
  });

  // Wire custom executor that invokes the REAL `scripts/ota-apply.sh` against our isolated temp paths
  ctx.updatesService.setApplyExecutor(async (execCtx) => {
    try {
      const { stdout } = await execFileAsync('/usr/bin/env', [
        'bash',
        OTA_APPLY_SCRIPT,
        '--archive',
        execCtx.archivePath,
        '--signature',
        execCtx.signatureBase64,
        '--sha256',
        execCtx.sha256,
        '--public-key',
        execCtx.publicKeyBase64,
        '--backup-path',
        execCtx.backupPath,
        '--install-dir',
        installDir,
        '--copilot-sync-dir',
        copilotSyncDir,
        '--data-dir',
        tmp.dataDir,
        '--db-path',
        dbPath,
        '--version',
        execCtx.toVersion,
        '--systemctl-bin',
        mockSystemctl,
        '--server-health-url',
        `http://127.0.0.1:${healthPort}/api/v1/health`,
        '--copilot-health-url',
        `http://127.0.0.1:${healthPort}/copilot/health`,
        '--copilot-token-path',
        copilotTokenPath,
        '--require-copilot-health',
        '--health-retries',
        '2',
        '--health-delay-sec',
        '0.05',
      ]);
      return { ok: true, rolledBack: false, details: stdout.trim() };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
      return {
        ok: false,
        rolledBack: e.code === 75 || output.includes('[ROLLBACK_COMPLETE]'),
        details: output,
      };
    }
  });

  try {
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
    const authHeaders = { authorization: `Bearer ${token}` };

    // Create a vault note so we can verify the VACUUM INTO SQLite backup preserves live user data
    const putNoteRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/vault/notes/pre-ota-note.md',
      headers: authHeaders,
      payload: { rawMarkdown: '# Pre-OTA Important Note\nMust survive rollback!' },
    });
    assert.equal(putNoteRes.statusCode, 200);

    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/updates/config',
      headers: authHeaders,
      payload: {
        channel: 'stable',
        upstreamUrl: 'local://releases',
        publicKeyBase64: kp.publicKeyBase64,
      },
    });

    const checkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/check',
      headers: authHeaders,
      payload: {},
    });
    assert.equal(checkRes.statusCode, 200);
    assert.equal(checkRes.json().updateAvailable, true);

    // 1. Explicit confirmation & backup flags are strictly required
    const noConfirmRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: false, createBackup: true },
    });
    assert.equal(noConfirmRes.statusCode, 400);
    assert.equal(noConfirmRes.json().code, 'CONFIRMATION_REQUIRED');

    const noBackupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: true, createBackup: false },
    });
    assert.equal(noBackupRes.statusCode, 400);
    assert.equal(noBackupRes.json().code, 'BACKUP_REQUIRED');

    // 2. Tampered archive on disk MUST be rejected BEFORE execution (422)
    fs.writeFileSync(serverArchivePath, Buffer.from('TAMPERED_SERVER_TARBALL_BYTES', 'utf8'));
    const tamperedApplyRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: true, createBackup: true },
    });
    assert.equal(tamperedApplyRes.statusCode, 422);

    // Also verify standalone ota-apply.sh directly rejects unsigned/tampered archive with exit code 22
    await assert.rejects(
      execFileAsync('/usr/bin/env', [
        'bash',
        OTA_APPLY_SCRIPT,
        '--archive',
        serverArchivePath,
        '--public-key',
        kp.publicKeyBase64,
      ]),
      (err: { code?: number }) => err.code === 22,
    );

    // Restore valid signed archive bytes
    fs.writeFileSync(serverArchivePath, originalArchiveBytes);

    // 3. ROLLBACK SIMULATION: server /api/v1/health returns 503 -> ota-apply.sh MUST auto-rollback!
    serverHealthy = false;
    copilotHealthy = true;

    const failedApplyRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: true, createBackup: true },
    });
    assert.equal(failedApplyRes.statusCode, 500);
    const failedBody = failedApplyRes.json();
    assert.equal(failedBody.rolledBack, true);
    assert.equal(failedBody.status, 'rolled_back');
    assert.ok(fs.existsSync(failedBody.backupPath));

    // Verify backup SQLite DB contains our pre-OTA vault note and passes integrity_check
    const backupDb = new DatabaseSync(failedBody.backupPath, { readOnly: true });
    try {
      const integrity = backupDb.prepare('PRAGMA integrity_check;').get() as {
        integrity_check: string;
      };
      assert.equal(integrity.integrity_check, 'ok');
      const noteRow = backupDb
        .prepare(`SELECT title FROM vault_notes WHERE rel_path = 'pre-ota-note.md'`)
        .get() as { title: string } | undefined;
      assert.equal(noteRow?.title, 'Pre-OTA Important Note');
    } finally {
      backupDb.close();
    }

    // Verify `current` symlink and `services/copilot` rolled back to v0.1.0!
    assert.equal(fs.realpathSync(path.join(installDir, 'current')), fs.realpathSync(prevReleaseDir));
    assert.equal(
      fs.readFileSync(path.join(installDir, 'current', 'RELEASE_VERSION'), 'utf8').trim(),
      '0.1.0',
    );
    assert.ok(
      fs
        .readFileSync(path.join(copilotSyncDir, 'adstratica_copilot', '__init__.py'), 'utf8')
        .includes('copilot-v0.1.0'),
    );

    // 4. HEALTHY DEPLOYMENT: both /api/v1/health and Copilot /health return 200 -> deploys v0.2.0 cleanly!
    serverHealthy = true;
    copilotHealthy = true;

    const okApplyRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: true, createBackup: true, targetVersion: '0.2.0' },
    });
    assert.equal(okApplyRes.statusCode, 200);
    const okBody = okApplyRes.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.status, 'succeeded');
    assert.equal(okBody.rolledBack, false);

    assert.equal(
      fs.readFileSync(path.join(installDir, 'current', 'RELEASE_VERSION'), 'utf8').trim(),
      '0.2.0',
    );
    assert.ok(
      fs
        .readFileSync(path.join(copilotSyncDir, 'adstratica_copilot', '__init__.py'), 'utf8')
        .includes('copilot-v0.2.0'),
    );

    // Verify systemd --user units were restarted
    const sysLogText = fs.readFileSync(systemctlLog, 'utf8');
    assert.ok(sysLogText.includes('--user restart adstratica-server.service'));
    assert.ok(sysLogText.includes('--user restart adstratica-copilot.service'));

    // 5. Verify GET /api/v1/updates/history recorded check, failed tamper block, rollback, and succeeded apply
    const historyRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/updates/history',
      headers: authHeaders,
    });
    assert.equal(historyRes.statusCode, 200);
    const { history } = historyRes.json() as UpdateHistoryResponse;
    assert.ok(history.some((h) => h.status === 'succeeded' && h.action === 'apply'));
    assert.ok(history.some((h) => h.status === 'rolled_back' && h.action === 'rollback'));
    assert.ok(history.some((h) => h.status === 'failed' && h.action === 'apply'));
  } finally {
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Gate 2 Regression: POST /updates/server/apply rejects SemVer downgrade when manifest version <= current serverVersion', async () => {
  const tmp = makeTempDirs('adstratica-ota-downgrade-');
  const kp = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));
  const channelOutDir = path.join(tmp.releasesDir, 'stable');
  const serverArchivePath = path.join(
    channelOutDir,
    'artifacts',
    'server',
    'adstratica-server-0.2.0.tar.gz',
  );
  await createRealServerTarball(serverArchivePath, '0.2.0', 'copilot-v0.2.0');
  runReleaseSignerCli([
    'manifest',
    '--out-dir',
    channelOutDir,
    '--version',
    '0.2.0',
    '--channel',
    'stable',
    '--signing-key',
    kp.privateKeyBase64,
  ]);

  const ctx = await buildServer({
    dbPath: path.join(tmp.dataDir, 'adstratica.db'),
    dataDir: tmp.dataDir,
    releasesDir: tmp.releasesDir,
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    serverVersion: '0.3.0',
    enableWatcher: false,
  });

  let executorCalled = false;
  ctx.updatesService.setApplyExecutor(async () => {
    executorCalled = true;
    return { ok: true, rolledBack: false, details: 'should not execute downgrade' };
  });

  try {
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
    const authHeaders = { authorization: `Bearer ${setupRes.json().token}` };

    await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/updates/config',
      headers: authHeaders,
      payload: {
        channel: 'stable',
        upstreamUrl: 'local://releases',
        publicKeyBase64: kp.publicKeyBase64,
      },
    });

    const checkRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/check',
      headers: authHeaders,
      payload: {},
    });
    assert.equal(checkRes.statusCode, 200);
    assert.equal(checkRes.json().availableTargets.server.updateAvailable, false);

    const applyRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/updates/server/apply',
      headers: authHeaders,
      payload: { confirm: true, createBackup: true, targetVersion: '0.2.0' },
    });
    assert.equal(
      executorCalled,
      false,
      'Apply executor must NOT run when manifest version (0.2.0) <= current serverVersion (0.3.0)',
    );
    assert.ok(
      applyRes.statusCode === 409 || applyRes.statusCode === 422 || applyRes.statusCode === 400,
      `Expected 4xx downgrade rejection, got ${applyRes.statusCode}`,
    );
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('GitHub Releases distribution: --artifact-base-url signs flat release-asset URLs that every client feed passes through untouched', () => {
  const tmp = makeTempDirs('adstratica-gh-release-test-');
  const kp = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));
  const outDir = path.join(tmp.releasesDir, 'stable');
  const files: Array<[string, string]> = [
    ['server', 'adstratica-server-0.3.0.tar.gz'],
    ['desktop', 'adstratica-desktop-0.3.0-linux-x86_64.tar.gz'],
    ['android', 'web-dist.zip'],
    ['android', 'adstratica-0.3.0.apk'],
    ['firefox', 'adstratica-discord-bridge-0.3.0.xpi'],
    ['extras', 'adstratica_0.3.0_amd64.deb'],
  ];
  for (const [folder, name] of files) {
    fs.mkdirSync(path.join(outDir, 'artifacts', folder), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'artifacts', folder, name), Buffer.from(`PAYLOAD_${name}`, 'utf8'));
  }

  const ghBase = 'https://github.com/stellarica/adstratica/releases/download/v0.3.0';
  try {
    runReleaseSignerCli([
      'manifest', '--out-dir', outDir, '--version', '0.3.0', '--channel', 'stable',
      '--signing-key', kp.privateKeyBase64, '--base-url', 'https://hub.example.test',
      '--artifact-base-url', `${ghBase}/`, '--android-version-code', '3',
    ]);
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'release-manifest.json'), 'utf8')) as ReleaseManifest;
    assert.equal(verifyReleaseManifest(manifest, kp.publicKeyBase64).valid, true);
    for (const art of Object.values(manifest.artifacts)) {
      assert.ok(art);
      assert.equal(art.url, `${ghBase}/${encodeURIComponent(art.filename)}`);
    }
    // extras (.deb) are never offered by a feed, but are covered by the signed SHA256SUMS
    assert.equal(Object.values(manifest.artifacts).some((a) => a?.filename.endsWith('.deb')), false);
    const sums = fs.readFileSync(path.join(outDir, 'SHA256SUMS'), 'utf8');
    assert.match(sums, /^[0-9a-f]{64} {2}artifacts\/extras\/adstratica_0\.3\.0_amd64\.deb$/m);
    assert.equal(sums.trim().split('\n').length, 6);

    const tauri = buildTauriUpdaterManifest(manifest, 'https://hub.example.test', 'ufeed_x');
    assert.equal(tauri?.platforms['linux-x86_64']?.url, `${ghBase}/adstratica-desktop-0.3.0-linux-x86_64.tar.gz`);
    // a plain binary tarball is not installable by the AppImage/deb installers: generic key only
    assert.equal(tauri?.platforms['linux-x86_64-appimage'], undefined);
    assert.equal(tauri?.platforms['linux-x86_64-deb'], undefined);
    const android = buildAndroidUpdateManifest(manifest, 'https://hub.example.test', kp.publicKeyBase64, 'ufeed_x');
    assert.equal(android.webBundle?.url, `${ghBase}/web-dist.zip`);
    assert.equal(android.nativeApk?.url, `${ghBase}/adstratica-0.3.0.apk`);
    const firefox = buildFirefoxUpdatesManifest(manifest, 'https://hub.example.test', 'ufeed_x');
    assert.equal(
      firefox.addons[FIREFOX_EXTENSION_ID]!.updates[0]!.update_link,
      `${ghBase}/adstratica-discord-bridge-0.3.0.xpi`,
    );

    assert.throws(
      () => runReleaseSignerCli([
        'manifest', '--out-dir', outDir, '--version', '0.3.0', '--signing-key', kp.privateKeyBase64,
        '--artifact-base-url', 'http://insecure.example.test/dl',
      ]),
      /must be an https:\/\/ URL/,
    );
  } finally {
    fs.rmSync(tmp.base, { recursive: true, force: true });
  }
});

test('Startup migration: the pre-0.2.0 placeholder verification key is replaced by the official key; custom keys and env pins are kept', async () => {
  const schema = await import('../../../apps/server/dist/modules/updates/schema.js');
  const prevEnv = process.env.ADSTRATICA_UPDATE_PUBLIC_KEY;
  delete process.env.ADSTRATICA_UPDATE_PUBLIC_KEY;
  const readRow = (db: DatabaseSync) =>
    db.prepare(`SELECT public_key_base64, cached_manifest_json, upstream_url FROM updates_config WHERE id = 1`).get() as {
      public_key_base64: string;
      cached_manifest_json: string | null;
      upstream_url: string;
    };
  try {
    // Legacy install still holding the placeholder key + a manifest cached under it
    const db = new DatabaseSync(':memory:');
    schema.initUpdatesSchema(db);
    db.prepare(
      `UPDATE updates_config SET public_key_base64 = ?, cached_manifest_json = '{"version":"0.1.0"}', upstream_url = 'local://releases' WHERE id = 1`,
    ).run(` ${schema.LEGACY_PLACEHOLDER_PUBLIC_KEY_BASE64}`);
    schema.initUpdatesSchema(db); // next startup
    const migrated = readRow(db);
    assert.equal(migrated.public_key_base64, schema.DEFAULT_OFFICIAL_PUBLIC_KEY_BASE64);
    assert.equal(migrated.cached_manifest_json, null);
    assert.equal(migrated.upstream_url, 'local://releases', 'upstream choice is never rewritten');
    assert.equal(schema.migrateLegacyPlaceholderKey(db), false, 'idempotent');

    // An operator-chosen key is left alone
    const custom = 'A'.repeat(43) + '=';
    db.prepare(`UPDATE updates_config SET public_key_base64 = ? WHERE id = 1`).run(custom);
    schema.initUpdatesSchema(db);
    assert.equal(readRow(db).public_key_base64, custom);

    // Explicitly pinning the placeholder via env keeps it
    process.env.ADSTRATICA_UPDATE_PUBLIC_KEY = schema.LEGACY_PLACEHOLDER_PUBLIC_KEY_BASE64;
    db.prepare(`UPDATE updates_config SET public_key_base64 = ? WHERE id = 1`).run(schema.LEGACY_PLACEHOLDER_PUBLIC_KEY_BASE64);
    schema.initUpdatesSchema(db);
    assert.equal(readRow(db).public_key_base64, schema.LEGACY_PLACEHOLDER_PUBLIC_KEY_BASE64);
    db.close();
  } finally {
    if (prevEnv === undefined) delete process.env.ADSTRATICA_UPDATE_PUBLIC_KEY;
    else process.env.ADSTRATICA_UPDATE_PUBLIC_KEY = prevEnv;
  }
});
