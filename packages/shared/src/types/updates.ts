export type UpdateChannel = 'stable' | 'beta';

export type UpdateTarget =
  | 'server'
  | 'copilot'
  | 'web'
  | 'desktop'
  | 'android_bundle'
  | 'android_apk'
  | 'firefox_extension';

export type UpdateHistoryAction = 'check' | 'apply' | 'rollback';

export type UpdateHistoryStatus = 'succeeded' | 'failed' | 'rolled_back' | 'in_progress';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
  build: string[];
  raw: string;
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function parseSemver(version: string): ParsedSemver | null {
  const trimmed = version.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^(?:0|[1-9]\d*)$/.test(part) ? Number(part) : part))
    : [];
  const build = match[5] ? match[5].split('.') : [];

  return {
    major,
    minor,
    patch,
    prerelease,
    build,
    raw: `${major}.${minor}.${patch}${match[4] ? `-${match[4]}` : ''}${match[5] ? `+${match[5]}` : ''}`,
  };
}

export function isValidSemver(version: string): boolean {
  return parseSemver(version) !== null;
}

/**
 * Compares two SemVer 2.0.0 version strings.
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 * Throws TypeError if either version string is not valid SemVer.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  if (!pa) {
    throw new TypeError(`Invalid semantic version: '${a}'`);
  }
  const pb = parseSemver(b);
  if (!pb) {
    throw new TypeError(`Invalid semantic version: '${b}'`);
  }

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  // Normal release has higher precedence than a pre-release
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;

    const aNum = typeof ia === 'number';
    const bNum = typeof ib === 'number';
    if (aNum && bNum) {
      return ia > ib ? 1 : -1;
    }
    // Numeric identifiers always have lower precedence than non-numeric identifiers
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return String(ia) > String(ib) ? 1 : -1;
  }

  return 0;
}

export function isNewerSemver(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export function isVersionAllowedForChannel(version: string, channel: UpdateChannel): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  if (channel === 'stable') {
    return parsed.prerelease.length === 0;
  }
  return true;
}

export interface UpdateArtifactEntry {
  target: UpdateTarget;
  version: string;
  filename: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  ed25519Signature: string;
  tauriSignature?: string;
  platform?: string;
  nativeVersionCode?: number;
  minNativeVersionCode?: number;
}

export interface ReleaseManifest {
  schemaVersion: 1;
  version: string;
  channel: UpdateChannel;
  publishedAt: string;
  releaseNotes: string;
  minNativeAndroidVersionCode: number;
  nativeAndroidVersionCode: number;
  artifacts: Partial<Record<UpdateTarget, UpdateArtifactEntry>>;
  manifestSignature?: string;
}

export interface ComponentVersionsDto {
  server: string;
  web: string;
  copilot: string | null;
  copilotReachable: boolean;
  desktop: string;
  android: string;
  androidVersionCode: number;
  firefoxExtension: string;
}

export interface AvailableTargetUpdateDto {
  target: UpdateTarget;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  artifact: UpdateArtifactEntry;
}

export interface UpdateFeedUrlsDto {
  tauri: string;
  tauriStatic: string;
  android: string;
  firefox: string;
}

export interface UpdateStatusResponse {
  currentVersions: ComponentVersionsDto;
  channel: UpdateChannel;
  upstreamUrl: string;
  publicKeyBase64: string;
  publicKeyFingerprint: string;
  autoCheckEnabled: boolean;
  lastCheckedAtMs: number | null;
  updateAvailable: boolean;
  latestVersion: string | null;
  releaseNotes: string | null;
  latestRelease: ReleaseManifest | null;
  availableTargets: Partial<Record<UpdateTarget, AvailableTargetUpdateDto>>;
  feedToken: string;
  feedTokenExpiresAtMs: number;
  feedUrls: UpdateFeedUrlsDto;
}

export interface UpdateConfigPatchRequest {
  channel?: UpdateChannel;
  upstreamUrl?: string;
  publicKeyBase64?: string;
  autoCheckEnabled?: boolean;
}

export interface UpdateCheckRequest {
  channel?: UpdateChannel;
  upstreamUrl?: string;
  /** Saved before checking, like channel/upstreamUrl, so a key typed into Settings is never dropped. */
  publicKeyBase64?: string;
}

export interface ServerApplyRequest {
  confirm: boolean;
  createBackup: boolean;
  targetVersion?: string;
  archivePath?: string;
}

export interface UpdateHistoryEntry {
  id: string;
  action: UpdateHistoryAction;
  target: UpdateTarget | 'all';
  channel: UpdateChannel;
  fromVersion: string;
  toVersion: string;
  status: UpdateHistoryStatus;
  backupPath: string | null;
  artifactSha256: string | null;
  details: string;
  createdAtMs: number;
  completedAtMs: number | null;
}

export interface ServerApplyResponse {
  ok: boolean;
  status: UpdateHistoryStatus;
  fromVersion: string;
  toVersion: string;
  backupPath: string;
  rolledBack: boolean;
  historyEntry: UpdateHistoryEntry;
  error?: string;
}

export interface UpdateHistoryResponse {
  history: UpdateHistoryEntry[];
}

export interface TauriPlatformEntry {
  signature: string;
  url: string;
}

export interface TauriUpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, TauriPlatformEntry>;
}

export interface AndroidWebBundleDescriptor {
  version: string;
  minNativeVersionCode: number;
  url: string;
  sha256: string;
  sizeBytes: number;
  ed25519Signature: string;
}

export interface AndroidNativeApkDescriptor {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  sizeBytes: number;
  ed25519Signature: string;
}

export interface AndroidUpdateManifest {
  schemaVersion: 1;
  channel: UpdateChannel;
  publishedAt: string;
  releaseNotes: string;
  publicKeyBase64: string;
  webBundle: AndroidWebBundleDescriptor | null;
  nativeApk: AndroidNativeApkDescriptor | null;
  manifestSignature?: string;
}

export interface FirefoxUpdateEntry {
  version: string;
  update_link: string;
  update_hash: string;
  applications: {
    gecko: {
      strict_min_version: string;
    };
  };
}

export interface FirefoxUpdatesManifest {
  addons: Record<
    string,
    {
      updates: FirefoxUpdateEntry[];
    }
  >;
}
