import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ReleaseManifest, UpdateArtifactEntry, UpdateChannel, UpdateTarget } from '@adstratica/shared';
import {
  buildAndroidUpdateManifest,
  buildFirefoxUpdatesManifest,
  buildTauriUpdaterManifest,
  computeFileSha256Hex,
  generateEd25519KeyPair,
  normalizeEd25519PublicKeyBase64,
  parseEd25519PrivateKey,
  signEd25519,
  signReleaseManifest,
  signTauriMinisign,
  verifyArtifactFile,
} from './service.js';
import crypto from 'node:crypto';

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function resolveKeyArg(raw: string): string {
  const trimmed = raw.trim();
  if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
    return fs.readFileSync(trimmed, 'utf8').trim();
  }
  return trimmed;
}

function derivePublicKeyBase64FromPrivate(privateKeyInput: string): string {
  const privObj = parseEd25519PrivateKey(privateKeyInput);
  const pubObj = crypto.createPublicKey(privObj);
  return normalizeEd25519PublicKeyBase64(pubObj);
}

function findFirstMatchingFile(dir: string, predicate: (name: string) => boolean): string | null {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir).sort();
  for (const name of entries) {
    if (name.endsWith('.sig') || name.endsWith('.sha256')) continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isFile() && predicate(name)) {
      return full;
    }
  }
  return null;
}

export function runReleaseSignerCli(argv: string[]): void {
  const [subcmd, ...rest] = argv;

  if (subcmd === 'keygen') {
    const outDir = getArg(rest, '--out-dir');
    const kp = generateEd25519KeyPair(Buffer.from('ADSTRAT1', 'ascii'));
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(outDir, 'ed25519.key'), `${kp.privateKeyBase64}\n`, { mode: 0o600 });
      fs.writeFileSync(path.join(outDir, 'ed25519.pub'), `${kp.publicKeyBase64}\n`, { mode: 0o644 });
      fs.writeFileSync(path.join(outDir, 'tauri.pubkey.b64'), `${kp.tauriPubkeyBase64}\n`, {
        mode: 0o644,
      });
    }
    process.stdout.write(`${JSON.stringify(kp, null, 2)}\n`);
    return;
  }

  if (subcmd === 'verify-archive') {
    const archive = getArg(rest, '--archive');
    const sigArg = getArg(rest, '--signature');
    const shaArg = getArg(rest, '--sha256');
    const pubArg = getArg(rest, '--public-key');
    if (!archive || !sigArg || !shaArg || !pubArg) {
      throw new Error(
        'Usage: verify-archive --archive <file> --signature <b64|file> --sha256 <hex|file> --public-key <b64|file>',
      );
    }
    const ed25519Signature = resolveKeyArg(sigArg);
    const sha256 = resolveKeyArg(shaArg).split(/\s+/)[0]!;
    const pubKey = resolveKeyArg(pubArg);
    const res = verifyArtifactFile(archive, { sha256, ed25519Signature }, pubKey);
    if (!res.valid) {
      process.stderr.write(`[VERIFY_FAILED] ${res.code}: ${res.reason}\n`);
      process.exit(22);
    }
    process.stdout.write(`[VERIFY_OK] ${path.basename(archive)} sha256=${sha256}\n`);
    return;
  }

  if (subcmd === 'manifest') {
    const outDir = getArg(rest, '--out-dir');
    const version = getArg(rest, '--version');
    const rawChannel = getArg(rest, '--channel') ?? 'stable';
    const rawKey = getArg(rest, '--signing-key') ?? process.env.ADSTRATICA_SIGNING_PRIVATE_KEY;
    const baseUrl = (getArg(rest, '--base-url') ?? 'https://adstratica.stellarica.local').replace(
      /\/+$/,
      '',
    );
    // Optional flat download location for artifacts (e.g. a GitHub release:
    // https://github.com/<owner>/<repo>/releases/download/v<version>). When set, artifact URLs point
    // there directly instead of at this server's /api/v1/updates/artifacts/<platform>/ route.
    const rawArtifactBaseUrl =
      getArg(rest, '--artifact-base-url') ?? process.env.ADSTRATICA_ARTIFACT_BASE_URL ?? '';
    const artifactBaseUrl = rawArtifactBaseUrl.trim().replace(/\/+$/, '');
    if (artifactBaseUrl && !/^https:\/\//i.test(artifactBaseUrl)) {
      throw new Error('--artifact-base-url must be an https:// URL');
    }
    const releaseNotes =
      getArg(rest, '--release-notes') ?? `Adstratica v${version ?? '0.1.0'} full-stack OTA release.`;
    const androidVersionCode = Number(getArg(rest, '--android-version-code') ?? '1') || 1;
    const minAndroidVersionCode = Number(getArg(rest, '--min-android-version-code') ?? '1') || 1;

    if (!outDir || !version || !rawKey) {
      throw new Error(
        'Usage: manifest --out-dir <dir> --version <semver> --signing-key <b64|file> [--channel stable|beta] [--base-url <url>] [--artifact-base-url <https-url>]',
      );
    }
    const channel: UpdateChannel = rawChannel === 'beta' ? 'beta' : 'stable';
    const signingKey = resolveKeyArg(rawKey);
    const publicKeyBase64 = derivePublicKeyBase64FromPrivate(signingKey);
    const artifactsRoot = path.join(outDir, 'artifacts');

    const artifacts: Partial<Record<UpdateTarget, UpdateArtifactEntry>> = {};
    const sha256Lines: string[] = [];

    const signAndRegister = (
      target: UpdateTarget,
      platformFolder: 'server' | 'desktop' | 'android' | 'firefox',
      filePath: string,
      extra?: Partial<UpdateArtifactEntry>,
    ) => {
      const buf = fs.readFileSync(filePath);
      const filename = path.basename(filePath);
      const sha256 = computeFileSha256Hex(filePath);
      const ed25519Signature = signEd25519(buf, signingKey);

      fs.writeFileSync(`${filePath}.sha256`, `${sha256}  ${filename}\n`, 'utf8');
      fs.writeFileSync(`${filePath}.sig`, `${ed25519Signature}\n`, 'utf8');
      sha256Lines.push(`${sha256}  artifacts/${platformFolder}/${filename}`);

      let tauriSignature = extra?.tauriSignature;
      if (target === 'desktop' && !tauriSignature) {
        tauriSignature = signTauriMinisign(buf, signingKey, filename);
        fs.writeFileSync(`${filePath}.tauri.sig`, `${tauriSignature}\n`, 'utf8');
      }

      artifacts[target] = {
        target,
        version,
        filename,
        url: artifactBaseUrl
          ? `${artifactBaseUrl}/${encodeURIComponent(filename)}`
          : `${baseUrl}/api/v1/updates/artifacts/${platformFolder}/${encodeURIComponent(filename)}`,
        sha256,
        sizeBytes: buf.length,
        ed25519Signature,
        ...(tauriSignature ? { tauriSignature } : {}),
        ...extra,
      };
    };

    // 1. Server + Copilot archive
    const serverFile = findFirstMatchingFile(
      path.join(artifactsRoot, 'server'),
      (n) => n.endsWith('.tar.gz') || n.endsWith('.tgz'),
    );
    if (serverFile) {
      signAndRegister('server', 'server', serverFile);
      artifacts.copilot = {
        ...artifacts.server!,
        target: 'copilot',
      };
    }

    // 2. Android Live Web Bundle (web-dist.zip)
    const webBundleFile = findFirstMatchingFile(
      path.join(artifactsRoot, 'android'),
      (n) => n.endsWith('.zip'),
    );
    if (webBundleFile) {
      signAndRegister('android_bundle', 'android', webBundleFile, {
        minNativeVersionCode: minAndroidVersionCode,
      });
      artifacts.web = {
        ...artifacts.android_bundle!,
        target: 'web',
      };
    }

    // 3. Android Native APK
    const apkFile = findFirstMatchingFile(
      path.join(artifactsRoot, 'android'),
      (n) => n.endsWith('.apk'),
    );
    if (apkFile) {
      signAndRegister('android_apk', 'android', apkFile, {
        nativeVersionCode: androidVersionCode,
      });
    }

    // 4. Linux Desktop Tauri artifact
    const desktopFile = findFirstMatchingFile(
      path.join(artifactsRoot, 'desktop'),
      (n) =>
        n.endsWith('.AppImage') ||
        n.endsWith('.AppImage.tar.gz') ||
        n.endsWith('.deb') ||
        n.startsWith('adstratica'),
    );
    if (desktopFile) {
      signAndRegister('desktop', 'desktop', desktopFile, {
        platform: 'linux-x86_64',
      });
    }

    // 5. Firefox Extension (.xpi)
    const fxFile = findFirstMatchingFile(
      path.join(artifactsRoot, 'firefox'),
      (n) => n.endsWith('.xpi') || n.endsWith('.zip'),
    );
    if (fxFile) {
      signAndRegister('firefox_extension', 'firefox', fxFile);
    }

    // 6. Extra downloads (e.g. the .deb): not offered by any update feed, but covered by the signed
    // SHA256SUMS so manual downloads can be verified too.
    const extrasDir = path.join(artifactsRoot, 'extras');
    if (fs.existsSync(extrasDir)) {
      for (const name of fs.readdirSync(extrasDir).sort()) {
        const extraPath = path.join(extrasDir, name);
        if (!fs.statSync(extraPath).isFile() || /\.(sha256|sig)$/.test(name)) continue;
        const sha256 = computeFileSha256Hex(extraPath);
        fs.writeFileSync(`${extraPath}.sha256`, `${sha256}  ${name}\n`, 'utf8');
        sha256Lines.push(`${sha256}  artifacts/extras/${name}`);
      }
    }

    const publishedAt = new Date().toISOString();
    const signedManifest: ReleaseManifest = signReleaseManifest(
      {
        schemaVersion: 1,
        version,
        channel,
        publishedAt,
        releaseNotes,
        minNativeAndroidVersionCode: minAndroidVersionCode,
        nativeAndroidVersionCode: androidVersionCode,
        artifacts,
      },
      signingKey,
    );

    fs.writeFileSync(
      path.join(outDir, 'release-manifest.json'),
      `${JSON.stringify(signedManifest, null, 2)}\n`,
      'utf8',
    );

    if (sha256Lines.length > 0) {
      fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), `${sha256Lines.join('\n')}\n`, 'utf8');
      const sumsBuf = fs.readFileSync(path.join(outDir, 'SHA256SUMS'));
      fs.writeFileSync(
        path.join(outDir, 'SHA256SUMS.sig'),
        `${signEd25519(sumsBuf, signingKey)}\n`,
        'utf8',
      );
    }

    const tauriManifest = buildTauriUpdaterManifest(signedManifest, baseUrl);
    if (tauriManifest) {
      fs.writeFileSync(
        path.join(outDir, 'tauri-updater.json'),
        `${JSON.stringify(tauriManifest, null, 2)}\n`,
        'utf8',
      );
    }

    const androidManifest = buildAndroidUpdateManifest(
      signedManifest,
      baseUrl,
      publicKeyBase64,
      undefined,
      signingKey,
    );
    fs.writeFileSync(
      path.join(outDir, 'android-manifest.json'),
      `${JSON.stringify(androidManifest, null, 2)}\n`,
      'utf8',
    );

    const firefoxManifest = buildFirefoxUpdatesManifest(signedManifest, baseUrl);
    fs.writeFileSync(
      path.join(outDir, 'updates.json'),
      `${JSON.stringify(firefoxManifest, null, 2)}\n`,
      'utf8',
    );

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          version,
          channel,
          publicKeyBase64,
          outDir,
          artifacts: Object.keys(artifacts),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  throw new Error(`Unknown subcommand '${String(subcmd)}'. Expected: keygen | manifest | verify-archive`);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  try {
    runReleaseSignerCli(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
