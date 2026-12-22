import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  compareSemver,
  isNewerSemver,
  isValidSemver,
  isVersionAllowedForChannel,
  type AndroidNativeApkDescriptor,
  type AndroidUpdateManifest,
  type AndroidWebBundleDescriptor,
  type AvailableTargetUpdateDto,
  type ComponentVersionsDto,
  type FirefoxUpdatesManifest,
  type ReleaseManifest,
  type ServerApplyRequest,
  type ServerApplyResponse,
  type TauriUpdaterManifest,
  type UpdateArtifactEntry,
  type UpdateChannel,
  type UpdateCheckRequest,
  type UpdateConfigPatchRequest,
  type UpdateHistoryAction,
  type UpdateHistoryEntry,
  type UpdateHistoryStatus,
  type UpdateStatusResponse,
  type UpdateTarget,
} from '@adstratica/shared';
import type { ServerConfig } from '../../config.js';
import { UnsafeServerUrlError, validateSafeServerUrl } from '../../security/urlGuard.js';
import { CopilotDaemonBridge } from '../copilot/daemonClient.js';
import { DEFAULT_OFFICIAL_PUBLIC_KEY_BASE64 } from './schema.js';

const execFileAsync = promisify(execFile);

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..');

// Fixed ASN.1 DER prefixes for Ed25519 (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export const FIREFOX_EXTENSION_ID = 'adstratica-discord-bridge@stellarica.me';

export class UpdateError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'UpdateError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

// ==================== Cryptographic Helpers (Ed25519 + SHA-256) ====================

export function computeSha256Hex(data: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function computeFileSha256Hex(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return computeSha256Hex(buf);
}

export function verifySha256(data: Buffer | Uint8Array, expectedHex: string): boolean {
  if (typeof expectedHex !== 'string') return false;
  const clean = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return false;
  const actualHex = computeSha256Hex(data);
  return crypto.timingSafeEqual(Buffer.from(actualHex, 'hex'), Buffer.from(clean, 'hex'));
}

function tryExtractMinisignRawPubKey(text: string): Buffer | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (line.toLowerCase().startsWith('untrusted comment:')) continue;
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(line)) {
      const bin = Buffer.from(line, 'base64');
      // Minisign public key payload: 2 bytes "Ed" (0x45, 0x64) + 8 byte keynum + 32 byte raw Ed25519 pubkey = 42 bytes
      if (bin.length === 42 && bin[0] === 0x45 && bin[1] === 0x64) {
        return bin.subarray(10, 42);
      }
    }
  }
  return null;
}

export function extractRawEd25519PublicKey(publicKeyInput: string | crypto.KeyObject): Buffer {
  if (typeof publicKeyInput !== 'string') {
    const der = publicKeyInput.export({ format: 'der', type: 'spki' });
    if (
      der.length !== 44 ||
      !der.subarray(0, 12).equals(ED25519_SPKI_PREFIX)
    ) {
      throw new UpdateError(400, 'INVALID_PUBLIC_KEY', 'KeyObject is not an Ed25519 public key');
    }
    return Buffer.from(der.subarray(12));
  }

  const trimmed = publicKeyInput.trim();
  if (!trimmed) {
    throw new UpdateError(400, 'INVALID_PUBLIC_KEY', 'Ed25519 public key cannot be empty');
  }

  if (trimmed.includes('-----BEGIN PUBLIC KEY-----')) {
    try {
      const keyObj = crypto.createPublicKey(trimmed);
      return extractRawEd25519PublicKey(keyObj);
    } catch {
      throw new UpdateError(400, 'INVALID_PUBLIC_KEY', 'Malformed PEM Ed25519 public key');
    }
  }

  // Direct multi-line minisign public key text
  if (trimmed.toLowerCase().startsWith('untrusted comment:')) {
    const mini = tryExtractMinisignRawPubKey(trimmed);
    if (mini) return mini;
  }

  // 64-char hex raw 32-byte key
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  // Base64 input (32-byte raw, 44-byte SPKI DER, 42-byte minisign binary, or base64-wrapped minisign text)
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) {
    throw new UpdateError(400, 'INVALID_PUBLIC_KEY', 'Malformed Ed25519 public key encoding');
  }

  const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const decoded = Buffer.from(normalizedB64, 'base64');

  if (decoded.length === 32) {
    return decoded;
  }
  if (decoded.length === 44 && decoded.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    return decoded.subarray(12);
  }
  if (decoded.length === 42 && decoded[0] === 0x45 && decoded[1] === 0x64) {
    return decoded.subarray(10, 42);
  }
  const decodedText = decoded.toString('utf8');
  if (decodedText.toLowerCase().includes('untrusted comment:')) {
    const mini = tryExtractMinisignRawPubKey(decodedText);
    if (mini) return mini;
  }

  throw new UpdateError(
    400,
    'INVALID_PUBLIC_KEY',
    `Unsupported Ed25519 public key length (${decoded.length} bytes; expected 32-byte raw, SPKI, PEM, or minisign)`,
  );
}

export function parseEd25519PublicKey(publicKeyInput: string | crypto.KeyObject): crypto.KeyObject {
  const raw32 = extractRawEd25519PublicKey(publicKeyInput);
  const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
  try {
    return crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  } catch {
    throw new UpdateError(400, 'INVALID_PUBLIC_KEY', 'Invalid Ed25519 curve point');
  }
}

export function normalizeEd25519PublicKeyBase64(publicKeyInput: string | crypto.KeyObject): string {
  const keyObj = parseEd25519PublicKey(publicKeyInput);
  return extractRawEd25519PublicKey(keyObj).toString('base64');
}

export function computePublicKeyFingerprint(publicKeyInput: string | crypto.KeyObject): string {
  const raw = extractRawEd25519PublicKey(publicKeyInput);
  return computeSha256Hex(raw).slice(0, 16);
}

export function parseEd25519PrivateKey(privateKeyInput: string | crypto.KeyObject): crypto.KeyObject {
  if (typeof privateKeyInput !== 'string') {
    return privateKeyInput;
  }
  const trimmed = privateKeyInput.trim();
  if (!trimmed) {
    throw new UpdateError(400, 'INVALID_PRIVATE_KEY', 'Ed25519 private key cannot be empty');
  }

  if (trimmed.includes('-----BEGIN PRIVATE KEY-----')) {
    try {
      return crypto.createPrivateKey(trimmed);
    } catch {
      throw new UpdateError(400, 'INVALID_PRIVATE_KEY', 'Malformed PEM Ed25519 private key');
    }
  }

  let decoded: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'hex');
  } else {
    const normalizedB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    decoded = Buffer.from(normalizedB64, 'base64');
  }

  if (decoded.length === 32) {
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, decoded]);
    return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  }
  if (decoded.length === 64) {
    // 64-byte NaCl / libsodium seed || pubkey
    const seed = decoded.subarray(0, 32);
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
    return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  }
  if (decoded.length === 48 && decoded.subarray(0, 16).equals(ED25519_PKCS8_PREFIX)) {
    return crypto.createPrivateKey({ key: decoded, format: 'der', type: 'pkcs8' });
  }

  throw new UpdateError(
    400,
    'INVALID_PRIVATE_KEY',
    `Unsupported Ed25519 private key length (${decoded.length} bytes; expected 32-byte seed or PKCS#8)`,
  );
}

export interface GeneratedEd25519KeyPair {
  publicKeyBase64: string;
  privateKeyBase64: string;
  publicKeyPem: string;
  privateKeyPem: string;
  tauriPubkeyBase64: string;
  keyIdHex: string;
}

export function generateEd25519KeyPair(keyIdInput?: Buffer): GeneratedEd25519KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPub = Buffer.from(spki.subarray(spki.length - 32));
  const rawPriv = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
  const keyId = keyIdInput && keyIdInput.length === 8 ? keyIdInput : crypto.randomBytes(8);
  const minisignPubBin = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPub]);
  const minisignPubText = `untrusted comment: adstratica minisign public key\n${minisignPubBin.toString('base64')}\n`;

  return {
    publicKeyBase64: rawPub.toString('base64'),
    privateKeyBase64: rawPriv.toString('base64'),
    publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    tauriPubkeyBase64: Buffer.from(minisignPubText, 'utf8').toString('base64'),
    keyIdHex: keyId.toString('hex'),
  };
}

export function signEd25519(
  data: Buffer | Uint8Array,
  privateKeyInput: string | crypto.KeyObject,
): string {
  const privKey = parseEd25519PrivateKey(privateKeyInput);
  const sig = crypto.sign(null, data, privKey);
  return sig.toString('base64');
}

/**
 * Strictly verifies a 64-byte raw Ed25519 signature over `data`.
 * Fail-closed: returns false if signature or publicKey is empty, malformed, unsigned, or mismatched.
 */
export function verifyEd25519(
  data: Buffer | Uint8Array,
  signatureBase64: string | undefined | null,
  publicKeyInput: string | crypto.KeyObject | undefined | null,
): boolean {
  if (!signatureBase64 || typeof signatureBase64 !== 'string') return false;
  if (!publicKeyInput) return false;

  const trimmedSig = signatureBase64.trim();
  if (!trimmedSig || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmedSig)) {
    return false;
  }

  let sigBuf: Buffer;
  try {
    const normalized = trimmedSig.replace(/-/g, '+').replace(/_/g, '/');
    sigBuf = Buffer.from(normalized, 'base64');
  } catch {
    return false;
  }

  if (sigBuf.length !== 64) {
    return false;
  }

  try {
    const pubKey = parseEd25519PublicKey(publicKeyInput);
    return crypto.verify(null, data, pubKey, sigBuf);
  } catch {
    return false;
  }
}

/**
 * Generates a Tauri v2 compatible base64-encoded minisign signature (BLAKE2b-512 prehashed "ED")
 * and verifies seamlessly with `minisign-verify` used by `tauri-plugin-updater`.
 */
export function signTauriMinisign(
  data: Buffer | Uint8Array,
  privateKeyInput: string | crypto.KeyObject,
  filename = 'adstratica-desktop',
  keyIdInput?: Buffer,
): string {
  const privKey = parseEd25519PrivateKey(privateKeyInput);
  const keyId = keyIdInput && keyIdInput.length === 8 ? keyIdInput : Buffer.from('ADSTRAT1', 'ascii');
  const blake2bDigest = crypto.createHash('blake2b512').update(data).digest();
  const dataSig = crypto.sign(null, blake2bDigest, privKey); // 64 bytes
  const sigLineBin = Buffer.concat([Buffer.from('ED', 'ascii'), keyId, dataSig]); // 74 bytes

  const trustedPayload = `timestamp:${Math.floor(Date.now() / 1000)}\tfile:${filename}`;
  const globalSig = crypto.sign(
    null,
    Buffer.concat([dataSig, Buffer.from(trustedPayload, 'utf8')]),
    privKey,
  );

  const minisignText = [
    'untrusted comment: signature from adstratica release key',
    sigLineBin.toString('base64'),
    `trusted comment: ${trustedPayload}`,
    globalSig.toString('base64'),
    '',
  ].join('\n');

  return Buffer.from(minisignText, 'utf8').toString('base64');
}

export function verifyTauriMinisign(
  data: Buffer | Uint8Array,
  tauriSigBase64: string,
  publicKeyInput: string | crypto.KeyObject,
): boolean {
  try {
    if (!tauriSigBase64 || typeof tauriSigBase64 !== 'string') return false;
    const pubKey = parseEd25519PublicKey(publicKeyInput);
    const decodedText = Buffer.from(tauriSigBase64.trim(), 'base64').toString('utf8');
    const lines = decodedText.split(/\r?\n/).filter((l) => l.length > 0);
    if (lines.length < 4) return false;
    if (!lines[0]!.startsWith('untrusted comment:')) return false;
    if (!lines[2]!.startsWith('trusted comment: ')) return false;

    const sigLineBin = Buffer.from(lines[1]!, 'base64');
    if (sigLineBin.length !== 74) return false;
    const alg = sigLineBin.subarray(0, 2).toString('ascii');
    const dataSig = sigLineBin.subarray(10, 74);

    const signedTarget =
      alg === 'ED'
        ? crypto.createHash('blake2b512').update(data).digest()
        : alg === 'Ed'
          ? data
          : null;
    if (!signedTarget) return false;

    if (!crypto.verify(null, signedTarget, pubKey, dataSig)) {
      return false;
    }

    const trustedSuffix = lines[2]!.slice('trusted comment: '.length);
    const globalSig = Buffer.from(lines[3]!, 'base64');
    if (globalSig.length !== 64) return false;

    return crypto.verify(
      null,
      Buffer.concat([dataSig, Buffer.from(trustedSuffix, 'utf8')]),
      pubKey,
      globalSig,
    );
  } catch {
    return false;
  }
}

// ==================== Canonical Manifest Signing & Verification ====================

function sortJsonDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonDeep);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = sortJsonDeep(v);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeForSignature<T extends object>(payload: T, excludeKey = 'manifestSignature'): Buffer {
  const clone: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  delete clone[excludeKey];
  return Buffer.from(JSON.stringify(sortJsonDeep(clone)), 'utf8');
}

export function signReleaseManifest(
  manifest: Omit<ReleaseManifest, 'manifestSignature'>,
  privateKeyInput: string | crypto.KeyObject,
): ReleaseManifest {
  const canonical = canonicalizeForSignature(manifest);
  const manifestSignature = signEd25519(canonical, privateKeyInput);
  return {
    ...manifest,
    manifestSignature,
  };
}

export function verifyReleaseManifest(
  manifest: unknown,
  publicKeyInput: string | crypto.KeyObject,
): { valid: boolean; code?: string; reason?: string } {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, code: 'MALFORMED_MANIFEST', reason: 'Manifest must be a JSON object' };
  }
  const m = manifest as Partial<ReleaseManifest>;
  if (m.schemaVersion !== 1) {
    return { valid: false, code: 'UNSUPPORTED_SCHEMA', reason: 'Unsupported manifest schemaVersion' };
  }
  if (!m.version || !isValidSemver(m.version)) {
    return { valid: false, code: 'INVALID_VERSION', reason: 'Manifest version is not valid SemVer' };
  }
  if (m.channel !== 'stable' && m.channel !== 'beta') {
    return { valid: false, code: 'INVALID_CHANNEL', reason: 'Manifest channel must be stable or beta' };
  }
  if (!m.manifestSignature || typeof m.manifestSignature !== 'string') {
    return {
      valid: false,
      code: 'UNSIGNED_MANIFEST',
      reason: 'Unsigned release manifest rejected (manifestSignature missing)',
    };
  }

  const canonical = canonicalizeForSignature(m);
  if (!verifyEd25519(canonical, m.manifestSignature, publicKeyInput)) {
    return {
      valid: false,
      code: 'INVALID_SIGNATURE',
      reason: 'Ed25519 signature verification failed for release manifest',
    };
  }

  if (!m.artifacts || typeof m.artifacts !== 'object' || Array.isArray(m.artifacts)) {
    return { valid: false, code: 'MALFORMED_MANIFEST', reason: 'Manifest artifacts map is missing' };
  }

  for (const [targetKey, entry] of Object.entries(m.artifacts)) {
    if (!entry) continue;
    if (!entry.version || !isValidSemver(entry.version)) {
      return {
        valid: false,
        code: 'INVALID_VERSION',
        reason: `Artifact '${targetKey}' has invalid SemVer '${String(entry.version)}'`,
      };
    }
    if (!entry.sha256 || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
      return {
        valid: false,
        code: 'MISSING_CHECKSUM',
        reason: `Artifact '${targetKey}' is missing a valid SHA-256 checksum`,
      };
    }
    if (!entry.ed25519Signature || typeof entry.ed25519Signature !== 'string') {
      return {
        valid: false,
        code: 'UNSIGNED_ARTIFACT',
        reason: `Artifact '${targetKey}' is unsigned (ed25519Signature missing)`,
      };
    }
  }

  return { valid: true };
}

export function verifyArtifactBuffer(
  data: Buffer | Uint8Array,
  artifact: Pick<UpdateArtifactEntry, 'sha256' | 'ed25519Signature'>,
  publicKeyInput: string | crypto.KeyObject,
): { valid: boolean; code?: string; reason?: string } {
  if (!artifact.ed25519Signature || !artifact.ed25519Signature.trim()) {
    return {
      valid: false,
      code: 'UNSIGNED_ARTIFACT',
      reason: 'Refusing to verify or install unsigned update artifact',
    };
  }
  if (!verifySha256(data, artifact.sha256)) {
    return {
      valid: false,
      code: 'CHECKSUM_MISMATCH',
      reason: 'Artifact SHA-256 digest does not match manifest checksum',
    };
  }
  if (!verifyEd25519(data, artifact.ed25519Signature, publicKeyInput)) {
    return {
      valid: false,
      code: 'INVALID_SIGNATURE',
      reason: 'Artifact Ed25519 cryptographic signature is invalid',
    };
  }
  return { valid: true };
}

export function verifyArtifactFile(
  filePath: string,
  artifact: Pick<UpdateArtifactEntry, 'sha256' | 'ed25519Signature'>,
  publicKeyInput: string | crypto.KeyObject,
): { valid: boolean; code?: string; reason?: string } {
  if (!fs.existsSync(filePath)) {
    return { valid: false, code: 'ARTIFACT_NOT_FOUND', reason: `Artifact file not found: ${filePath}` };
  }
  const buf = fs.readFileSync(filePath);
  return verifyArtifactBuffer(buf, artifact, publicKeyInput);
}

// ==================== Client Manifest Builders (Tauri v2, Android, Firefox) ====================

function appendTokenQuery(url: string, feedToken?: string): string {
  if (!feedToken) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(feedToken)}`;
}

function buildArtifactServeUrl(
  baseOrigin: string,
  platformFolder: 'desktop' | 'android' | 'firefox' | 'server',
  artifact: UpdateArtifactEntry,
  feedToken?: string,
): string {
  const cleanOrigin = baseOrigin.replace(/\/+$/, '');
  const rawUrl = artifact.url?.trim() ?? '';
  if (/^https?:\/\//i.test(rawUrl) && !rawUrl.includes('/api/v1/updates/artifacts/')) {
    return rawUrl;
  }
  const safeFilename = path.posix.basename(artifact.filename);
  const pathUrl = `${cleanOrigin}/api/v1/updates/artifacts/${platformFolder}/${encodeURIComponent(safeFilename)}`;
  return appendTokenQuery(pathUrl, feedToken);
}

export function buildTauriUpdaterManifest(
  release: ReleaseManifest,
  baseOrigin: string,
  feedToken?: string,
): TauriUpdaterManifest | null {
  const desktopArt = release.artifacts.desktop;
  if (!desktopArt) return null;

  const signature = desktopArt.tauriSignature || desktopArt.ed25519Signature;
  if (!signature) return null;

  const url = buildArtifactServeUrl(baseOrigin, 'desktop', desktopArt, feedToken);
  const platformKey = desktopArt.platform || 'linux-x86_64';

  // tauri-plugin-updater looks up `<target>-<installer>` (appimage/deb/rpm) before `<target>`, and
  // installs whatever it downloads with that installer: only advertise the file under the keys that
  // can actually install it (a .deb must never reach an AppImage client, or vice versa).
  const platforms: TauriUpdaterManifest['platforms'] = {};
  const lowerName = path.posix.basename(desktopArt.filename || '').toLowerCase();
  if (platformKey === 'linux-x86_64' && lowerName.endsWith('.deb')) {
    platforms['linux-x86_64-deb'] = { signature, url };
  } else {
    platforms[platformKey] = { signature, url };
    if (
      platformKey === 'linux-x86_64' &&
      (lowerName.endsWith('.appimage') || lowerName.endsWith('.appimage.tar.gz'))
    ) {
      platforms['linux-x86_64-appimage'] = { signature, url };
    }
  }

  return {
    version: desktopArt.version,
    notes: release.releaseNotes,
    pub_date: release.publishedAt,
    platforms,
  };
}

export function buildAndroidUpdateManifest(
  release: ReleaseManifest,
  baseOrigin: string,
  publicKeyBase64: string,
  feedToken?: string,
  signingPrivateKey?: string | crypto.KeyObject,
): AndroidUpdateManifest {
  const bundleArt = release.artifacts.android_bundle ?? release.artifacts.web ?? null;
  const apkArt = release.artifacts.android_apk ?? null;

  const webBundle: AndroidWebBundleDescriptor | null = bundleArt
    ? {
        version: bundleArt.version,
        minNativeVersionCode:
          bundleArt.minNativeVersionCode ?? release.minNativeAndroidVersionCode ?? 1,
        url: buildArtifactServeUrl(baseOrigin, 'android', bundleArt, feedToken),
        sha256: bundleArt.sha256,
        sizeBytes: bundleArt.sizeBytes,
        ed25519Signature: bundleArt.ed25519Signature,
      }
    : null;

  const nativeApk: AndroidNativeApkDescriptor | null = apkArt
    ? {
        version: apkArt.version,
        versionCode: apkArt.nativeVersionCode ?? release.nativeAndroidVersionCode ?? 1,
        url: buildArtifactServeUrl(baseOrigin, 'android', apkArt, feedToken),
        sha256: apkArt.sha256,
        sizeBytes: apkArt.sizeBytes,
        ed25519Signature: apkArt.ed25519Signature,
      }
    : null;

  const baseManifest: AndroidUpdateManifest = {
    schemaVersion: 1,
    channel: release.channel,
    publishedAt: release.publishedAt,
    releaseNotes: release.releaseNotes,
    publicKeyBase64: normalizeEd25519PublicKeyBase64(publicKeyBase64),
    webBundle,
    nativeApk,
  };

  if (signingPrivateKey) {
    const sig = signEd25519(canonicalizeForSignature(baseManifest), signingPrivateKey);
    return {
      ...baseManifest,
      manifestSignature: sig,
    };
  }

  return baseManifest;
}

export function buildFirefoxUpdatesManifest(
  release: ReleaseManifest,
  baseOrigin: string,
  feedToken?: string,
): FirefoxUpdatesManifest {
  const fxArt = release.artifacts.firefox_extension;
  if (!fxArt) {
    return {
      addons: {
        [FIREFOX_EXTENSION_ID]: { updates: [] },
      },
    };
  }

  return {
    addons: {
      [FIREFOX_EXTENSION_ID]: {
        updates: [
          {
            version: fxArt.version,
            update_link: buildArtifactServeUrl(baseOrigin, 'firefox', fxArt, feedToken),
            update_hash: `sha256:${fxArt.sha256.toLowerCase()}`,
            applications: {
              gecko: {
                strict_min_version: '121.0',
              },
            },
          },
        ],
      },
    },
  };
}

// ==================== Service Execution Types ====================

export interface ServerApplyExecutionContext {
  archivePath: string;
  signatureBase64: string;
  sha256: string;
  publicKeyBase64: string;
  backupPath: string;
  fromVersion: string;
  toVersion: string;
  channel: UpdateChannel;
  config: ServerConfig;
}

export interface ServerApplyExecutionResult {
  ok: boolean;
  rolledBack: boolean;
  details: string;
}

export type ServerApplyExecutor = (
  ctx: ServerApplyExecutionContext,
) => Promise<ServerApplyExecutionResult>;

interface UpdatesConfigRow {
  id: number;
  channel: string;
  upstream_url: string;
  public_key_base64: string;
  auto_check_enabled: number;
  feed_secret_hex: string;
  last_checked_at_ms: number | null;
  cached_manifest_json: string | null;
  updated_at_ms: number;
}

interface UpdatesHistoryRow {
  id: string;
  action: string;
  target: string;
  channel: string;
  from_version: string;
  to_version: string;
  status: string;
  backup_path: string | null;
  artifact_sha256: string | null;
  details: string;
  created_at_ms: number;
  completed_at_ms: number | null;
}

function mapHistoryRow(r: UpdatesHistoryRow): UpdateHistoryEntry {
  return {
    id: r.id,
    action: r.action as UpdateHistoryAction,
    target: r.target as UpdateTarget | 'all',
    channel: (r.channel === 'beta' ? 'beta' : 'stable') as UpdateChannel,
    fromVersion: r.from_version,
    toVersion: r.to_version,
    status: r.status as UpdateHistoryStatus,
    backupPath: r.backup_path,
    artifactSha256: r.artifact_sha256,
    details: r.details,
    createdAtMs: Number(r.created_at_ms),
    completedAtMs: r.completed_at_ms !== null ? Number(r.completed_at_ms) : null,
  };
}

function readJsonVersionSafe(relPathFromRepo: string, fallback: string): string {
  try {
    const abs = path.join(REPO_ROOT, relPathFromRepo);
    if (!fs.existsSync(abs)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as { version?: string };
    return typeof parsed.version === 'string' && isValidSemver(parsed.version)
      ? parsed.version
      : fallback;
  } catch {
    return fallback;
  }
}

function readAndroidBuildVersionsSafe(fallbackVersion: string): {
  versionName: string;
  versionCode: number;
} {
  try {
    const pkgVer = readJsonVersionSafe('apps/mobile/package.json', fallbackVersion);
    const gradlePath = path.join(REPO_ROOT, 'apps/mobile/android/app/build.gradle');
    if (!fs.existsSync(gradlePath)) {
      return { versionName: pkgVer, versionCode: 1 };
    }
    const text = fs.readFileSync(gradlePath, 'utf8');
    const codeMatch = /\bversionCode\s+(\d+)/.exec(text);
    const versionCode = codeMatch ? Number(codeMatch[1]) : 1;
    return {
      versionName: pkgVer,
      versionCode: Number.isSafeInteger(versionCode) && versionCode > 0 ? versionCode : 1,
    };
  } catch {
    return { versionName: fallbackVersion, versionCode: 1 };
  }
}

function readCopilotLocalPackageVersionSafe(fallback: string): string {
  try {
    const initPy = path.join(REPO_ROOT, 'services/copilot/adstratica_copilot/__init__.py');
    if (!fs.existsSync(initPy)) return fallback;
    const text = fs.readFileSync(initPy, 'utf8');
    const match = /__version__\s*=\s*["']([^"']+)["']/.exec(text);
    return match && isValidSemver(match[1]!) ? match[1]! : fallback;
  } catch {
    return fallback;
  }
}

// ==================== Main UpdatesService ====================

export class UpdatesService {
  private readonly db: DatabaseSync;
  private readonly config: ServerConfig;
  private readonly copilotBridge: CopilotDaemonBridge;
  private customApplyExecutor: ServerApplyExecutor | null = null;

  constructor(db: DatabaseSync, config: ServerConfig) {
    this.db = db;
    this.config = config;
    this.copilotBridge = new CopilotDaemonBridge(db);
  }

  setApplyExecutor(executor: ServerApplyExecutor | null): void {
    this.customApplyExecutor = executor;
  }

  private getConfigRow(): UpdatesConfigRow {
    const row = this.db
      .prepare(`SELECT * FROM updates_config WHERE id = 1`)
      .get() as UpdatesConfigRow | undefined;
    if (!row) {
      throw new UpdateError(500, 'CONFIG_MISSING', 'Updates configuration table not initialized');
    }
    return row;
  }

  issueFeedToken(ttlMs = 7 * 24 * 60 * 60 * 1000): { token: string; expiresAtMs: number } {
    const cfg = this.getConfigRow();
    const expiresAtMs = Date.now() + ttlMs;
    const payload = `feed:${expiresAtMs}`;
    const mac = crypto
      .createHmac('sha256', Buffer.from(cfg.feed_secret_hex, 'hex'))
      .update(payload, 'utf8')
      .digest('base64url');
    return {
      token: `ufeed_${expiresAtMs}.${mac}`,
      expiresAtMs,
    };
  }

  verifyFeedToken(token: string | undefined | null): boolean {
    if (!token || typeof token !== 'string') return false;
    const trimmed = token.trim();
    const match = /^ufeed_(\d{10,16})\.([A-Za-z0-9_-]{32,64})$/.exec(trimmed);
    if (!match) return false;
    const expiresAtMs = Number(match[1]);
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= Date.now()) {
      return false;
    }
    const providedMac = match[2]!;
    const cfg = this.getConfigRow();
    const expectedMac = crypto
      .createHmac('sha256', Buffer.from(cfg.feed_secret_hex, 'hex'))
      .update(`feed:${expiresAtMs}`, 'utf8')
      .digest('base64url');
    const a = Buffer.from(providedMac, 'utf8');
    const b = Buffer.from(expectedMac, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async resolveCurrentVersions(): Promise<ComponentVersionsDto> {
    const serverVer = this.config.serverVersion || '0.1.0';
    const webVer = readJsonVersionSafe('apps/web/package.json', serverVer);
    const desktopVer = readJsonVersionSafe('apps/desktop/src-tauri/tauri.conf.json', serverVer);
    const firefoxVer = readJsonVersionSafe('apps/firefox-extension/public/manifest.json', serverVer);
    const androidInfo = readAndroidBuildVersionsSafe(serverVer);
    const localCopilotVer = readCopilotLocalPackageVersionSafe(serverVer);

    const health = await this.copilotBridge.checkDaemonHealth();
    const daemonReportedVer =
      health.reachable && typeof health.payload?.version === 'string' && isValidSemver(health.payload.version)
        ? health.payload.version
        : localCopilotVer;

    return {
      server: serverVer,
      web: webVer,
      copilot: daemonReportedVer,
      copilotReachable: health.reachable,
      desktop: desktopVer,
      android: androidInfo.versionName,
      androidVersionCode: androidInfo.versionCode,
      firefoxExtension: firefoxVer,
    };
  }

  private getCurrentVersionForTarget(versions: ComponentVersionsDto, target: UpdateTarget): string {
    switch (target) {
      case 'server':
        return versions.server;
      case 'copilot':
        return versions.copilot ?? versions.server;
      case 'web':
      case 'android_bundle':
        return versions.web;
      case 'desktop':
        return versions.desktop;
      case 'android_apk':
        return versions.android;
      case 'firefox_extension':
        return versions.firefoxExtension;
    }
  }

  getVerifiedCachedManifest(): ReleaseManifest | null {
    const cfg = this.getConfigRow();
    if (!cfg.cached_manifest_json) {
      // Also check if a verified local manifest exists in releasesDir/<channel>/release-manifest.json
      const localPath = path.join(this.config.releasesDir, cfg.channel, 'release-manifest.json');
      if (fs.existsSync(localPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8')) as ReleaseManifest;
          const check = verifyReleaseManifest(parsed, cfg.public_key_base64);
          if (check.valid && isVersionAllowedForChannel(parsed.version, cfg.channel as UpdateChannel)) {
            return parsed;
          }
        } catch {
          return null;
        }
      }
      return null;
    }

    try {
      const parsed = JSON.parse(cfg.cached_manifest_json) as ReleaseManifest;
      const check = verifyReleaseManifest(parsed, cfg.public_key_base64);
      if (!check.valid) return null;
      if (!isVersionAllowedForChannel(parsed.version, cfg.channel as UpdateChannel)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private computeAvailableTargets(
    versions: ComponentVersionsDto,
    manifest: ReleaseManifest | null,
    channel: UpdateChannel,
  ): {
    updateAvailable: boolean;
    availableTargets: Partial<Record<UpdateTarget, AvailableTargetUpdateDto>>;
  } {
    const availableTargets: Partial<Record<UpdateTarget, AvailableTargetUpdateDto>> = {};
    let anyUpdate = false;

    if (!manifest || !isVersionAllowedForChannel(manifest.version, channel)) {
      return { updateAvailable: false, availableTargets };
    }

    for (const [key, artifact] of Object.entries(manifest.artifacts)) {
      if (!artifact) continue;
      const target = key as UpdateTarget;
      const currentVersion = this.getCurrentVersionForTarget(versions, target);
      let isNewer = isNewerSemver(artifact.version, currentVersion);
      if (target === 'android_apk' && artifact.nativeVersionCode !== undefined) {
        isNewer = isNewer || artifact.nativeVersionCode > versions.androidVersionCode;
      }
      if (isNewer) {
        anyUpdate = true;
      }
      availableTargets[target] = {
        target,
        currentVersion,
        latestVersion: artifact.version,
        updateAvailable: isNewer,
        artifact,
      };
    }

    if (isNewerSemver(manifest.version, versions.server)) {
      anyUpdate = true;
    }

    return { updateAvailable: anyUpdate, availableTargets };
  }

  async getStatus(baseOrigin = `http://${this.config.host}:${this.config.port}`): Promise<UpdateStatusResponse> {
    const cfg = this.getConfigRow();
    const channel: UpdateChannel = cfg.channel === 'beta' ? 'beta' : 'stable';
    const currentVersions = await this.resolveCurrentVersions();
    const manifest = this.getVerifiedCachedManifest();
    const { updateAvailable, availableTargets } = this.computeAvailableTargets(
      currentVersions,
      manifest,
      channel,
    );
    const { token: feedToken, expiresAtMs: feedTokenExpiresAtMs } = this.issueFeedToken();
    const cleanOrigin = baseOrigin.replace(/\/+$/, '');
    const normalizedPubKey = normalizeEd25519PublicKeyBase64(cfg.public_key_base64);

    return {
      currentVersions,
      channel,
      upstreamUrl: cfg.upstream_url,
      publicKeyBase64: normalizedPubKey,
      publicKeyFingerprint: computePublicKeyFingerprint(normalizedPubKey),
      autoCheckEnabled: Boolean(cfg.auto_check_enabled),
      lastCheckedAtMs: cfg.last_checked_at_ms !== null ? Number(cfg.last_checked_at_ms) : null,
      updateAvailable,
      latestVersion: manifest?.version ?? null,
      releaseNotes: manifest?.releaseNotes ?? null,
      latestRelease: manifest,
      availableTargets,
      feedToken,
      feedTokenExpiresAtMs,
      feedUrls: {
        tauri: `${cleanOrigin}/api/v1/updates/feeds/tauri/{{target}}/{{arch}}/{{current_version}}?token=${encodeURIComponent(feedToken)}`,
        tauriStatic: `${cleanOrigin}/api/v1/updates/feeds/tauri?token=${encodeURIComponent(feedToken)}`,
        android: `${cleanOrigin}/api/v1/updates/feeds/android?token=${encodeURIComponent(feedToken)}`,
        firefox: `${cleanOrigin}/api/v1/updates/feeds/firefox/updates.json?token=${encodeURIComponent(feedToken)}`,
      },
    };
  }

  private validateUpstreamUrl(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new UpdateError(400, 'INVALID_UPSTREAM_URL', 'Upstream source URL cannot be empty');
    }
    if (trimmed === 'local://releases') {
      return trimmed;
    }
    try {
      return validateSafeServerUrl(trimmed, 'update upstreamUrl');
    } catch (err) {
      throw new UpdateError(
        400,
        'INVALID_UPSTREAM_URL',
        err instanceof UnsafeServerUrlError ? err.message : 'Invalid upstream source URL',
      );
    }
  }

  async updateConfig(
    patch: UpdateConfigPatchRequest,
    baseOrigin?: string,
  ): Promise<UpdateStatusResponse> {
    const current = this.getConfigRow();
    const nextChannel: UpdateChannel =
      patch.channel !== undefined ? patch.channel : current.channel === 'beta' ? 'beta' : 'stable';
    if (nextChannel !== 'stable' && nextChannel !== 'beta') {
      throw new UpdateError(400, 'INVALID_CHANNEL', 'Channel must be stable or beta');
    }

    const nextUpstream =
      patch.upstreamUrl !== undefined
        ? this.validateUpstreamUrl(patch.upstreamUrl)
        : current.upstream_url;

    const nextPubKey =
      patch.publicKeyBase64 !== undefined
        ? normalizeEd25519PublicKeyBase64(patch.publicKeyBase64)
        : current.public_key_base64;

    const nextAutoCheck =
      patch.autoCheckEnabled !== undefined
        ? patch.autoCheckEnabled
          ? 1
          : 0
        : current.auto_check_enabled;

    // Clear cached manifest if channel, upstream, or verification key changed
    const invalidateCache =
      nextChannel !== current.channel ||
      nextUpstream !== current.upstream_url ||
      nextPubKey !== current.public_key_base64;

    this.db
      .prepare(
        `UPDATE updates_config
         SET channel = ?,
             upstream_url = ?,
             public_key_base64 = ?,
             auto_check_enabled = ?,
             cached_manifest_json = CASE WHEN ? = 1 THEN NULL ELSE cached_manifest_json END,
             updated_at_ms = ?
         WHERE id = 1`,
      )
      .run(
        nextChannel,
        nextUpstream,
        nextPubKey,
        nextAutoCheck,
        invalidateCache ? 1 : 0,
        Date.now(),
      );

    return this.getStatus(baseOrigin);
  }

  recordHistory(entry: {
    action: UpdateHistoryAction;
    target: UpdateTarget | 'all';
    channel: UpdateChannel;
    fromVersion: string;
    toVersion: string;
    status: UpdateHistoryStatus;
    backupPath?: string | null;
    artifactSha256?: string | null;
    details?: string;
    completedAtMs?: number | null;
  }): UpdateHistoryEntry {
    const id = `upd_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const now = Date.now();
    const completedAt =
      entry.completedAtMs !== undefined
        ? entry.completedAtMs
        : entry.status === 'in_progress'
          ? null
          : now;

    this.db
      .prepare(
        `INSERT INTO updates_history (
           id, action, target, channel, from_version, to_version, status,
           backup_path, artifact_sha256, details, created_at_ms, completed_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.action,
        entry.target,
        entry.channel,
        entry.fromVersion,
        entry.toVersion,
        entry.status,
        entry.backupPath ?? null,
        entry.artifactSha256 ?? null,
        entry.details ?? '',
        now,
        completedAt,
      );

    return this.getHistoryEntry(id)!;
  }

  getHistoryEntry(id: string): UpdateHistoryEntry | null {
    const row = this.db
      .prepare(`SELECT * FROM updates_history WHERE id = ?`)
      .get(id) as UpdatesHistoryRow | undefined;
    return row ? mapHistoryRow(row) : null;
  }

  getHistory(limit = 50): UpdateHistoryEntry[] {
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM updates_history ORDER BY created_at_ms DESC, rowid DESC LIMIT ?`)
      .all(clamped) as unknown as UpdatesHistoryRow[];
    return rows.map(mapHistoryRow);
  }

  private async fetchRawManifest(upstreamUrl: string, channel: UpdateChannel): Promise<unknown | null> {
    if (upstreamUrl === 'local://releases') {
      const candidates = [
        path.join(this.config.releasesDir, channel, 'release-manifest.json'),
        path.join(this.config.releasesDir, 'release-manifest.json'),
        path.join(REPO_ROOT, 'releases', channel, 'release-manifest.json'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          try {
            return JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
          } catch {
            throw new UpdateError(
              422,
              'MALFORMED_MANIFEST',
              `Failed to parse JSON in ${path.basename(candidate)}`,
            );
          }
        }
      }
      return null;
    }

    const safeBase = this.validateUpstreamUrl(upstreamUrl);
    const urlsToTry = safeBase.endsWith('.json')
      ? [safeBase]
      : [
          `${safeBase}/${channel}/release-manifest.json`,
          `${safeBase}/release-manifest.json?channel=${encodeURIComponent(channel)}`,
        ];

    let lastStatus = 0;
    for (const targetUrl of urlsToTry) {
      let res: Response;
      try {
        res = await fetch(targetUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        throw new UpdateError(
          502,
          'UPSTREAM_UNREACHABLE',
          `Failed to connect to update source: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (res.status === 404) {
        lastStatus = 404;
        continue;
      }
      if (!res.ok) {
        throw new UpdateError(
          502,
          'UPSTREAM_ERROR',
          `Upstream update server returned HTTP ${res.status}`,
        );
      }
      try {
        return (await res.json()) as unknown;
      } catch {
        throw new UpdateError(422, 'MALFORMED_MANIFEST', 'Upstream returned invalid JSON manifest');
      }
    }

    if (lastStatus === 404) {
      return null;
    }
    return null;
  }

  async checkForUpdates(
    req?: UpdateCheckRequest,
    baseOrigin?: string,
  ): Promise<UpdateStatusResponse> {
    if (
      req?.channel !== undefined ||
      req?.upstreamUrl !== undefined ||
      req?.publicKeyBase64 !== undefined
    ) {
      await this.updateConfig({
        ...(req.channel !== undefined ? { channel: req.channel } : {}),
        ...(req.upstreamUrl !== undefined ? { upstreamUrl: req.upstreamUrl } : {}),
        ...(req.publicKeyBase64 !== undefined ? { publicKeyBase64: req.publicKeyBase64 } : {}),
      });
    }

    const cfg = this.getConfigRow();
    const channel: UpdateChannel = cfg.channel === 'beta' ? 'beta' : 'stable';
    const currentVersions = await this.resolveCurrentVersions();
    const now = Date.now();

    const rawManifest = await this.fetchRawManifest(cfg.upstream_url, channel);
    if (!rawManifest) {
      this.db
        .prepare(
          `UPDATE updates_config SET last_checked_at_ms = ?, cached_manifest_json = NULL, updated_at_ms = ? WHERE id = 1`,
        )
        .run(now, now);

      this.recordHistory({
        action: 'check',
        target: 'all',
        channel,
        fromVersion: currentVersions.server,
        toVersion: currentVersions.server,
        status: 'succeeded',
        details: 'No staged or upstream release manifest found; up to date.',
      });
      return this.getStatus(baseOrigin);
    }

    const verification = verifyReleaseManifest(rawManifest, cfg.public_key_base64);
    if (!verification.valid) {
      const attemptedVersion =
        typeof (rawManifest as { version?: unknown })?.version === 'string'
          ? ((rawManifest as { version: string }).version)
          : 'unknown';
      this.recordHistory({
        action: 'check',
        target: 'all',
        channel,
        fromVersion: currentVersions.server,
        toVersion: attemptedVersion,
        status: 'failed',
        details: `Manifest rejected (${verification.code}): ${verification.reason}`,
      });
      throw new UpdateError(
        422,
        verification.code ?? 'INVALID_SIGNATURE',
        verification.reason ?? 'Release manifest verification failed',
      );
    }

    const verified = rawManifest as ReleaseManifest;
    if (!isVersionAllowedForChannel(verified.version, channel)) {
      this.db
        .prepare(
          `UPDATE updates_config SET last_checked_at_ms = ?, cached_manifest_json = NULL, updated_at_ms = ? WHERE id = 1`,
        )
        .run(now, now);
      this.recordHistory({
        action: 'check',
        target: 'all',
        channel,
        fromVersion: currentVersions.server,
        toVersion: currentVersions.server,
        status: 'succeeded',
        details: `Skipped prerelease ${verified.version} on stable channel.`,
      });
      return this.getStatus(baseOrigin);
    }

    this.db
      .prepare(
        `UPDATE updates_config
         SET last_checked_at_ms = ?, cached_manifest_json = ?, updated_at_ms = ?
         WHERE id = 1`,
      )
      .run(now, JSON.stringify(verified), now);

    this.recordHistory({
      action: 'check',
      target: 'all',
      channel,
      fromVersion: currentVersions.server,
      toVersion: verified.version,
      status: 'succeeded',
      details: isNewerSemver(verified.version, currentVersions.server)
        ? `Verified signed release v${verified.version} available.`
        : `Verified signed release v${verified.version} (already up to date).`,
    });

    return this.getStatus(baseOrigin);
  }

  /**
   * Performs an atomic online SQLite snapshot via `VACUUM INTO` and verifies integrity.
   */
  backupDatabaseVacuumInto(targetVersionLabel: string): string {
    const backupsDir = path.join(this.config.dataDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
    const safeVer = targetVersionLabel.replace(/[^0-9A-Za-z._-]/g, '_');
    const filename = `adstratica-pre-v${safeVer}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.db`;
    const backupPath = path.join(backupsDir, filename);

    // Escape single quotes in SQLite file literal
    const escapedPath = backupPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escapedPath}';`);
    try {
      fs.chmodSync(backupPath, 0o600);
    } catch {
      // ignore chmod on unsupported filesystems
    }

    // Verify snapshot integrity before trusting backup
    const verifyDb = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const check = verifyDb.prepare(`PRAGMA integrity_check;`).get() as
        | { integrity_check?: string }
        | undefined;
      if (check?.integrity_check !== 'ok') {
        throw new UpdateError(
          500,
          'BACKUP_CORRUPT',
          `SQLite backup integrity_check failed: ${String(check?.integrity_check)}`,
        );
      }
    } finally {
      verifyDb.close();
    }

    return backupPath;
  }

  private async resolveServerArchiveOnDisk(
    artifact: UpdateArtifactEntry,
    channel: UpdateChannel,
    explicitPath?: string,
  ): Promise<string> {
    if (explicitPath) {
      const resolved = path.resolve(explicitPath);
      const allowedRoots = [
        path.resolve(this.config.releasesDir),
        path.resolve(REPO_ROOT, 'releases'),
      ];
      if (!allowedRoots.some((root) => resolved.startsWith(`${root}${path.sep}`))) {
        throw new UpdateError(
          400,
          'INVALID_ARCHIVE_PATH',
          'Archive path must reside within the configured releases directory',
        );
      }
      if (!fs.existsSync(resolved)) {
        throw new UpdateError(404, 'ARTIFACT_NOT_FOUND', 'Specified server release archive not found');
      }
      return resolved;
    }

    const safeFilename = path.basename(artifact.filename);
    const localCandidates = [
      path.join(this.config.releasesDir, channel, 'artifacts', 'server', safeFilename),
      path.join(this.config.releasesDir, channel, safeFilename),
      path.join(REPO_ROOT, 'releases', channel, 'artifacts', 'server', safeFilename),
    ];
    for (const candidate of localCandidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    // Download from upstream URL if HTTP(S)
    if (/^https?:\/\//i.test(artifact.url)) {
      const safeUrl = validateSafeServerUrl(artifact.url, 'server artifact URL');
      const stagingDir = path.join(this.config.releasesDir, channel, 'artifacts', 'server');
      fs.mkdirSync(stagingDir, { recursive: true });
      const destPath = path.join(stagingDir, safeFilename);
      const tmpPath = `${destPath}.part-${process.pid}`;
      const res = await fetch(safeUrl, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) {
        throw new UpdateError(
          502,
          'ARTIFACT_DOWNLOAD_FAILED',
          `Failed to download server release archive (HTTP ${res.status})`,
        );
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(tmpPath, buf, { mode: 0o600 });
      fs.renameSync(tmpPath, destPath);
      return destPath;
    }

    throw new UpdateError(
      404,
      'ARTIFACT_NOT_FOUND',
      `Staged server archive '${safeFilename}' not found in releases directory`,
    );
  }

  private async defaultScriptApplyExecutor(
    ctx: ServerApplyExecutionContext,
  ): Promise<ServerApplyExecutionResult> {
    const scriptPath =
      process.env.ADSTRATICA_OTA_APPLY_SCRIPT || path.join(REPO_ROOT, 'scripts', 'ota-apply.sh');
    if (!fs.existsSync(scriptPath)) {
      throw new UpdateError(500, 'APPLY_SCRIPT_MISSING', `ota-apply.sh not found at ${scriptPath}`);
    }

    const installDir =
      process.env.ADSTRATICA_INSTALL_DIR || path.join(this.config.dataDir, 'deployments');

    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/env',
        [
          'bash',
          scriptPath,
          '--archive',
          ctx.archivePath,
          '--signature',
          ctx.signatureBase64,
          '--sha256',
          ctx.sha256,
          '--public-key',
          ctx.publicKeyBase64,
          '--backup-path',
          ctx.backupPath,
          '--install-dir',
          installDir,
          '--data-dir',
          this.config.dataDir,
          '--db-path',
          this.config.dbPath,
          '--version',
          ctx.toVersion,
        ],
        {
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return {
        ok: true,
        rolledBack: false,
        details: stdout.trim() || `Applied server release v${ctx.toVersion} cleanly.`,
      };
    } catch (err) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      const output = [execErr.stdout, execErr.stderr, execErr.message]
        .filter(Boolean)
        .join('\n')
        .trim();
      const rolledBack = execErr.code === 75 || output.includes('[ROLLBACK_COMPLETE]');
      return {
        ok: false,
        rolledBack,
        details: output || 'Server update failed during apply script execution',
      };
    }
  }

  async applyServerUpdate(req: ServerApplyRequest): Promise<ServerApplyResponse> {
    if (req.confirm !== true) {
      throw new UpdateError(
        400,
        'CONFIRMATION_REQUIRED',
        'Explicit confirmation (confirm: true) is required before applying a server update',
      );
    }
    if (req.createBackup !== true) {
      throw new UpdateError(
        400,
        'BACKUP_REQUIRED',
        'Explicit SQLite backup confirmation (createBackup: true) is required before applying a server update',
      );
    }

    const cfg = this.getConfigRow();
    const channel: UpdateChannel = cfg.channel === 'beta' ? 'beta' : 'stable';
    const fromVersion = this.config.serverVersion || '0.1.0';
    const manifest = this.getVerifiedCachedManifest();
    if (!manifest) {
      throw new UpdateError(
        409,
        'NO_VERIFIED_RELEASE',
        'No verified release manifest available. Run an update check first.',
      );
    }

    if (req.targetVersion !== undefined) {
      if (!isValidSemver(req.targetVersion)) {
        throw new UpdateError(
          400,
          'INVALID_VERSION',
          `Invalid semantic version for targetVersion: '${req.targetVersion}'`,
        );
      }
      if (compareSemver(req.targetVersion, manifest.version) !== 0) {
        throw new UpdateError(
          409,
          'VERSION_MISMATCH',
          `Requested targetVersion '${req.targetVersion}' does not match verified manifest '${manifest.version}'`,
        );
      }
    }

    const serverArtifact = manifest.artifacts.server;
    if (!serverArtifact) {
      throw new UpdateError(
        404,
        'SERVER_ARTIFACT_MISSING',
        `Verified release v${manifest.version} does not include a server artifact`,
      );
    }

    if (!isValidSemver(fromVersion) || !isValidSemver(serverArtifact.version)) {
      throw new UpdateError(
        422,
        'INVALID_VERSION',
        `Invalid semantic version detected (current='${fromVersion}', target='${serverArtifact.version}')`,
      );
    }

    const versionComparison = compareSemver(serverArtifact.version, fromVersion);
    if (versionComparison <= 0) {
      const isDowngrade = versionComparison < 0;
      throw new UpdateError(
        409,
        isDowngrade ? 'DOWNGRADE_NOT_ALLOWED' : 'ALREADY_UP_TO_DATE',
        isDowngrade
          ? `Refusing server downgrade from v${fromVersion} to v${serverArtifact.version}`
          : `Server is already running v${fromVersion} (release v${serverArtifact.version} is not newer)`,
      );
    }

    const archivePath = await this.resolveServerArchiveOnDisk(
      serverArtifact,
      channel,
      req.archivePath,
    );

    // CRITICAL SECURITY INVARIANT: Verify SHA-256 + Ed25519 signature BEFORE executing anything
    const fileVerification = verifyArtifactFile(archivePath, serverArtifact, cfg.public_key_base64);
    if (!fileVerification.valid) {
      this.recordHistory({
        action: 'apply',
        target: 'server',
        channel,
        fromVersion,
        toVersion: serverArtifact.version,
        status: 'failed',
        artifactSha256: serverArtifact.sha256,
        details: `Blocked before execution (${fileVerification.code}): ${fileVerification.reason}`,
      });
      throw new UpdateError(
        422,
        fileVerification.code ?? 'INVALID_SIGNATURE',
        fileVerification.reason ?? 'Server release archive failed cryptographic verification',
      );
    }

    // 1. Atomic online SQLite backup via VACUUM INTO
    const backupPath = this.backupDatabaseVacuumInto(serverArtifact.version);

    // 2. Execute update apply (with auto-rollback on service/health failure)
    const executor = this.customApplyExecutor ?? ((c) => this.defaultScriptApplyExecutor(c));
    const execResult = await executor({
      archivePath,
      signatureBase64: serverArtifact.ed25519Signature,
      sha256: serverArtifact.sha256,
      publicKeyBase64: normalizeEd25519PublicKeyBase64(cfg.public_key_base64),
      backupPath,
      fromVersion,
      toVersion: serverArtifact.version,
      channel,
      config: this.config,
    });

    if (execResult.ok) {
      const historyEntry = this.recordHistory({
        action: 'apply',
        target: 'server',
        channel,
        fromVersion,
        toVersion: serverArtifact.version,
        status: 'succeeded',
        backupPath,
        artifactSha256: serverArtifact.sha256,
        details: execResult.details,
      });
      return {
        ok: true,
        status: 'succeeded',
        fromVersion,
        toVersion: serverArtifact.version,
        backupPath,
        rolledBack: false,
        historyEntry,
      };
    }

    const finalStatus: UpdateHistoryStatus = execResult.rolledBack ? 'rolled_back' : 'failed';
    const historyEntry = this.recordHistory({
      action: execResult.rolledBack ? 'rollback' : 'apply',
      target: 'server',
      channel,
      fromVersion,
      toVersion: serverArtifact.version,
      status: finalStatus,
      backupPath,
      artifactSha256: serverArtifact.sha256,
      details: execResult.details,
    });

    return {
      ok: false,
      status: finalStatus,
      fromVersion,
      toVersion: serverArtifact.version,
      backupPath,
      rolledBack: execResult.rolledBack,
      historyEntry,
      error: execResult.details,
    };
  }

  // ==================== Feed & Artifact Serving ====================

  getTauriFeed(baseOrigin: string, currentVersion?: string, feedToken?: string): TauriUpdaterManifest | null {
    const manifest = this.getVerifiedCachedManifest();
    if (!manifest) return null;
    if (currentVersion && isValidSemver(currentVersion)) {
      const desktopVersion = manifest.artifacts.desktop?.version ?? manifest.version;
      if (!isNewerSemver(desktopVersion, currentVersion)) {
        return null;
      }
    }
    const token = feedToken || this.issueFeedToken().token;
    return buildTauriUpdaterManifest(manifest, baseOrigin, token);
  }

  getAndroidFeed(baseOrigin: string, feedToken?: string): AndroidUpdateManifest | null {
    const cfg = this.getConfigRow();
    const manifest = this.getVerifiedCachedManifest();
    if (!manifest) return null;
    const token = feedToken || this.issueFeedToken().token;
    return buildAndroidUpdateManifest(manifest, baseOrigin, cfg.public_key_base64, token);
  }

  getFirefoxFeed(baseOrigin: string, feedToken?: string): FirefoxUpdatesManifest {
    const manifest = this.getVerifiedCachedManifest();
    if (!manifest) {
      return {
        addons: {
          [FIREFOX_EXTENSION_ID]: { updates: [] },
        },
      };
    }
    const token = feedToken || this.issueFeedToken().token;
    return buildFirefoxUpdatesManifest(manifest, baseOrigin, token);
  }

  resolveVerifiedArtifactForDownload(
    platformFolder: string,
    filename: string,
  ): { filePath: string; contentType: string; artifact: UpdateArtifactEntry } {
    if (!['desktop', 'android', 'firefox', 'server'].includes(platformFolder)) {
      throw new UpdateError(404, 'NOT_FOUND', 'Unknown artifact platform category');
    }
    const cleanFilename = filename.trim();
    if (
      !cleanFilename ||
      cleanFilename.startsWith('.') ||
      cleanFilename.includes('..') ||
      cleanFilename.includes('/') ||
      cleanFilename.includes('\\') ||
      path.basename(cleanFilename) !== cleanFilename
    ) {
      throw new UpdateError(400, 'INVALID_FILENAME', 'Invalid artifact filename');
    }

    const cfg = this.getConfigRow();
    const channel: UpdateChannel = cfg.channel === 'beta' ? 'beta' : 'stable';
    const manifest = this.getVerifiedCachedManifest();
    if (!manifest) {
      throw new UpdateError(404, 'NOT_FOUND', 'No verified release manifest available');
    }

    const matchingArtifact = Object.values(manifest.artifacts).find(
      (a) => a && path.basename(a.filename) === cleanFilename,
    );
    if (!matchingArtifact) {
      throw new UpdateError(404, 'NOT_FOUND', 'Artifact is not listed in verified release manifest');
    }

    const candidates = [
      path.join(this.config.releasesDir, channel, 'artifacts', platformFolder, cleanFilename),
      path.join(this.config.releasesDir, channel, cleanFilename),
      path.join(REPO_ROOT, 'releases', channel, 'artifacts', platformFolder, cleanFilename),
    ];
    const foundPath = candidates.find((p) => fs.existsSync(p));
    if (!foundPath) {
      throw new UpdateError(404, 'ARTIFACT_NOT_FOUND', 'Staged artifact binary not found on server');
    }

    // Re-verify SHA-256 + Ed25519 signature before serving bytes to any client updater
    const verifyRes = verifyArtifactFile(foundPath, matchingArtifact, cfg.public_key_base64);
    if (!verifyRes.valid) {
      throw new UpdateError(
        422,
        verifyRes.code ?? 'INVALID_SIGNATURE',
        verifyRes.reason ?? 'Refusing to serve unverified artifact',
      );
    }

    const lower = cleanFilename.toLowerCase();
    let contentType = 'application/octet-stream';
    if (lower.endsWith('.apk')) contentType = 'application/vnd.android.package-archive';
    else if (lower.endsWith('.zip')) contentType = 'application/zip';
    else if (lower.endsWith('.xpi')) contentType = 'application/x-xpinstall';
    else if (lower.endsWith('.gz') || lower.endsWith('.tgz')) contentType = 'application/gzip';
    else if (lower.endsWith('.deb')) contentType = 'application/vnd.debian.binary-package';

    return { filePath: foundPath, contentType, artifact: matchingArtifact };
  }
}
