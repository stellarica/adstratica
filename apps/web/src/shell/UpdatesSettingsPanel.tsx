import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  History,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Server,
  Smartphone,
} from 'lucide-react';
import {
  isNewerSemver,
  isValidSemver,
  type AndroidUpdateManifest,
  type UpdateChannel,
  type UpdateHistoryEntry,
  type UpdateStatusResponse,
} from '@adstratica/shared';
import { updatesApi } from '../api/client';
import {
  androidOtaUpdater,
  desktopUpdater,
  type AndroidNativeOtaStatus,
  type DesktopUpdateCheckDto,
} from '../api/nativeUpdaters';
import { isCapacitorShell, isTauriShell } from '../api/tokenStorage';

function emitHeaderStatusChange(status: UpdateStatusResponse | null, desktopAvailable = false, desktopVer?: string | null) {
  if (typeof window === 'undefined') return;
  const updateAvailable = Boolean(status?.updateAvailable || desktopAvailable);
  const latestVersion = desktopAvailable && desktopVer ? desktopVer : (status?.latestVersion ?? null);
  window.dispatchEvent(
    new CustomEvent('adstratica:updates-status-changed', {
      detail: { updateAvailable, latestVersion },
    }),
  );
}

export function UpdatesSettingsPanel() {
  const inTauri = isTauriShell();
  const inCapacitor = isCapacitorShell();

  const [status, setStatus] = useState<UpdateStatusResponse | null>(null);
  const [history, setHistory] = useState<UpdateHistoryEntry[]>([]);
  const [channelInput, setChannelInput] = useState<UpdateChannel>('stable');
  const [upstreamInput, setUpstreamInput] = useState<string>('local://releases');
  const [pubKeyInput, setPubKeyInput] = useState<string>('');
  const [showKeyEditor, setShowKeyEditor] = useState(false);

  const [confirmServerApply, setConfirmServerApply] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Desktop Tauri updater states
  const [desktopCheck, setDesktopCheck] = useState<DesktopUpdateCheckDto | null>(null);

  // Android Capacitor two-tier OTA states
  const [androidNativeStatus, setAndroidNativeStatus] = useState<AndroidNativeOtaStatus | null>(null);
  const [androidFeed, setAndroidFeed] = useState<AndroidUpdateManifest | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [statusRes, historyRes] = await Promise.all([
        updatesApi.status(),
        updatesApi.history(30),
      ]);
      if (statusRes && statusRes.currentVersions) {
        setStatus(statusRes);
        setChannelInput(statusRes.channel);
        setUpstreamInput(statusRes.upstreamUrl);
        setPubKeyInput(statusRes.publicKeyBase64);
        emitHeaderStatusChange(statusRes);
      }
      if (historyRes && Array.isArray(historyRes.history)) {
        setHistory(historyRes.history);
      }

      if (inCapacitor) {
        const [nativeSt, feedRes] = await Promise.all([
          androidOtaUpdater.getStatus(),
          updatesApi.androidFeed().catch(() => undefined),
        ]);
        setAndroidNativeStatus(nativeSt);
        setAndroidFeed(feedRes ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load OTA update status');
    } finally {
      setLoading(false);
    }
  }, [inCapacitor]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleSaveConfig(e: FormEvent) {
    e.preventDefault();
    setBusyAction('config');
    setError(null);
    setMessage(null);
    try {
      const updated = await updatesApi.updateConfig({
        channel: channelInput,
        upstreamUrl: upstreamInput,
        ...(showKeyEditor && pubKeyInput.trim() ? { publicKeyBase64: pubKeyInput.trim() } : {}),
      });
      setStatus(updated);
      setChannelInput(updated.channel);
      setUpstreamInput(updated.upstreamUrl);
      setPubKeyInput(updated.publicKeyBase64);
      emitHeaderStatusChange(updated, Boolean(desktopCheck?.available), desktopCheck?.version);
      setMessage(`Saved update channel (${updated.channel}) and upstream source.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save update configuration');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCheckUpdates() {
    setBusyAction('check');
    setError(null);
    setMessage(null);
    try {
      const keyEdited =
        showKeyEditor && pubKeyInput.trim() !== '' && pubKeyInput.trim() !== status?.publicKeyBase64;
      const checked = await updatesApi.check({
        channel: channelInput,
        upstreamUrl: upstreamInput,
        // Check also saves the form; include a key typed into the editor so it is not silently dropped
        ...(keyEdited ? { publicKeyBase64: pubKeyInput.trim() } : {}),
      });
      setStatus(checked);
      setPubKeyInput(checked.publicKeyBase64);

      let nextDesktop: DesktopUpdateCheckDto | null = desktopCheck;
      if (inTauri && desktopUpdater.isSupported()) {
        try {
          nextDesktop = await desktopUpdater.checkForUpdates();
          setDesktopCheck(nextDesktop);
        } catch {
          // Non-fatal if desktop feed returns 204 or placeholder pubkey differs
        }
      }

      if (inCapacitor) {
        const [nativeSt, feedRes] = await Promise.all([
          androidOtaUpdater.getStatus(),
          updatesApi.androidFeed().catch(() => undefined),
        ]);
        setAndroidNativeStatus(nativeSt);
        setAndroidFeed(feedRes ?? null);
      }

      const historyRes = await updatesApi.history(30);
      if (historyRes && Array.isArray(historyRes.history)) {
        setHistory(historyRes.history);
      }

      emitHeaderStatusChange(checked, Boolean(nextDesktop?.available), nextDesktop?.version);
      if (checked.updateAvailable || nextDesktop?.available) {
        setMessage(
          `Verified signed release v${checked.latestVersion ?? nextDesktop?.version ?? ''} is ready to install.`,
        );
      } else {
        setMessage('All components are up to date.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update check failed');
      const historyRes = await updatesApi.history(30).catch(() => null);
      if (historyRes?.history) setHistory(historyRes.history);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyServerUpdate() {
    if (!confirmServerApply) {
      setError('Please confirm the pre-update SQLite backup and service restart checkbox first.');
      return;
    }
    setBusyAction('apply-server');
    setError(null);
    setMessage(null);
    try {
      const res = await updatesApi.applyServer({
        confirm: true,
        createBackup: true,
        ...(status?.latestVersion ? { targetVersion: status.latestVersion } : {}),
      });
      setConfirmServerApply(false);
      await loadAll();
      setMessage(
        `Applied Server & Copilot update to v${res.toVersion}. SQLite snapshot saved at ${res.backupPath}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Server OTA apply failed');
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDesktopCheckOnly() {
    setBusyAction('desktop-check');
    setError(null);
    setMessage(null);
    try {
      const res = await desktopUpdater.checkForUpdates();
      setDesktopCheck(res);
      emitHeaderStatusChange(status, res.available, res.version);
      setMessage(
        res.available
          ? `Desktop update v${res.version} is available.`
          : `Linux desktop app (v${res.currentVersion}) is up to date.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Desktop update check failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDesktopDownloadAndRestart() {
    setBusyAction('desktop-install');
    setError(null);
    setMessage(null);
    try {
      await desktopUpdater.downloadAndRestart();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Desktop update installation failed');
      setBusyAction(null);
    }
  }

  async function handleAndroidApplyBundle() {
    if (!androidFeed?.webBundle) return;
    setBusyAction('android-bundle');
    setError(null);
    setMessage(null);
    try {
      const nextSt = await androidOtaUpdater.applyWebBundle(
        androidFeed.webBundle,
        androidFeed.publicKeyBase64 || status?.publicKeyBase64,
      );
      setAndroidNativeStatus(nextSt);
      setMessage(
        `Verified & staged Live Web Bundle v${androidFeed.webBundle.version}. Reloading shell with boot health watchdog...`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live Web Bundle OTA failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAndroidRollbackBundle() {
    setBusyAction('android-rollback');
    setError(null);
    setMessage(null);
    try {
      const nextSt = await androidOtaUpdater.rollbackWebBundle('Manual rollback from Settings');
      setAndroidNativeStatus(nextSt);
      setMessage('Rolled back to previous web bundle.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Web bundle rollback failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAndroidInstallApk() {
    if (!androidFeed?.nativeApk) return;
    setBusyAction('android-apk');
    setError(null);
    setMessage(null);
    try {
      const res = await androidOtaUpdater.downloadAndInstallApk(
        androidFeed.nativeApk,
        androidFeed.publicKeyBase64 || status?.publicKeyBase64,
      );
      if (res.status === 'permission_required') {
        setMessage(
          res.message ??
            "Grant 'Install unknown apps' permission in Android settings, then tap Install APK again.",
        );
      } else {
        setMessage(`Verified APK SHA-256 & Ed25519 signature; launched Android installer for v${androidFeed.nativeApk.version}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Native APK OTA failed');
    } finally {
      setBusyAction(null);
    }
  }

  const versions = status?.currentVersions;
  const serverTargetUpdate = status?.availableTargets?.server;
  const canApplyServer = Boolean(
    status?.latestRelease?.artifacts?.server &&
      (serverTargetUpdate?.updateAvailable || status.updateAvailable),
  );

  const currentAndroidBundleVer =
    androidNativeStatus?.activeBundleVersion ??
    androidNativeStatus?.nativeVersionName ??
    versions?.web ??
    '0.1.0';
  const androidBundleHasUpdate = Boolean(
    androidFeed?.webBundle &&
      isValidSemver(androidFeed.webBundle.version) &&
      isValidSemver(currentAndroidBundleVer) &&
      isNewerSemver(androidFeed.webBundle.version, currentAndroidBundleVer),
  );
  const androidApkHasUpdate = Boolean(
    androidFeed?.nativeApk &&
      androidFeed.nativeApk.versionCode >
        (androidNativeStatus?.nativeVersionCode ?? versions?.androidVersionCode ?? 1),
  );

  return (
    <div className="space-y-6" data-testid="settings-updates-panel">
      {message && (
        <div
          role="status"
          className="rounded-lg border px-4 py-2.5 text-sm"
          style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
        >
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border px-4 py-2.5 text-sm"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      {androidNativeStatus?.lastRollback && (
        <div
          role="alert"
          data-testid="android-rollback-alert"
          className="flex items-start gap-3 rounded-xl border p-4 text-xs"
          style={{ borderColor: 'var(--danger)', backgroundColor: 'var(--bg-surface)' }}
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
          <div>
            <p className="font-semibold" style={{ color: 'var(--danger)' }}>
              Automatic Web Bundle Rollback Triggered (from v{androidNativeStatus.lastRollback.version})
            </p>
            <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {androidNativeStatus.lastRollback.reason}
            </p>
          </div>
        </div>
      )}

      {/* 1. Component Versions Across Full Stack */}
      <div
        className="rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Full-Stack Component Versions</h3>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              All OTA packages require cryptographic Ed25519 signature + SHA-256 verification.
            </p>
          </div>
          <button
            type="button"
            data-testid="updates-check-btn"
            disabled={busyAction !== null}
            onClick={() => void handleCheckUpdates()}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <RefreshCw className={`h-4 w-4 ${busyAction === 'check' ? 'animate-spin' : ''}`} />
            {busyAction === 'check' ? 'Checking...' : 'Check for Updates'}
          </button>
        </div>

        {loading && !versions ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Loading version inventory...
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
            <div
              className="rounded-lg border p-3 space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>Server</div>
              <div className="font-mono text-sm font-semibold" data-testid="version-server">
                v{versions?.server ?? '0.1.0'}
              </div>
              {status?.availableTargets?.server?.updateAvailable && (
                <div style={{ color: 'var(--accent)' }}>
                  → v{status.availableTargets.server.latestVersion} available
                </div>
              )}
            </div>

            <div
              className="rounded-lg border p-3 space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>Web UI</div>
              <div className="font-mono text-sm font-semibold" data-testid="version-web">
                v{versions?.web ?? '0.1.0'}
              </div>
              {androidNativeStatus?.activeBundleVersion && (
                <div style={{ color: 'var(--success)' }}>
                  Live OTA: v{androidNativeStatus.activeBundleVersion}
                </div>
              )}
            </div>

            <div
              className="rounded-lg border p-3 space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>
                {inTauri ? 'Linux Desktop' : inCapacitor ? 'Android App' : 'Desktop / Mobile'}
              </div>
              <div className="font-mono text-sm font-semibold" data-testid="version-client-shell">
                {inTauri
                  ? `v${desktopCheck?.currentVersion ?? versions?.desktop ?? '0.1.0'}`
                  : inCapacitor
                    ? `v${androidNativeStatus?.nativeVersionName ?? versions?.android ?? '0.1.0'} (#${androidNativeStatus?.nativeVersionCode ?? versions?.androidVersionCode ?? 1})`
                    : `v${versions?.desktop ?? '0.1.0'} / v${versions?.android ?? '0.1.0'}`}
              </div>
              {!inTauri && !inCapacitor && (
                <div style={{ color: 'var(--text-muted)' }}>
                  APK code #{versions?.androidVersionCode ?? 1}
                </div>
              )}
            </div>

            <div
              className="rounded-lg border p-3 space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>Copilot Daemon</div>
              <div className="font-mono text-sm font-semibold" data-testid="version-copilot">
                v{versions?.copilot ?? '0.1.0'}
              </div>
              <div
                style={{
                  color: versions?.copilotReachable ? 'var(--success)' : 'var(--text-muted)',
                }}
              >
                {versions?.copilotReachable ? 'Daemon Online' : 'Daemon Offline'}
              </div>
            </div>

            <div
              className="rounded-lg border p-3 space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>Firefox Bridge</div>
              <div className="font-mono text-sm font-semibold" data-testid="version-firefox">
                v{versions?.firefoxExtension ?? '0.1.0'}
              </div>
              {status?.availableTargets?.firefox_extension?.updateAvailable && (
                <div style={{ color: 'var(--accent)' }}>
                  → v{status.availableTargets.firefox_extension.latestVersion}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 2. Channel & Upstream Source Configuration */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Release Channel & Upstream Source</h3>
          {status?.publicKeyFingerprint && (
            <button
              type="button"
              onClick={() => setShowKeyEditor((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-mono"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <KeyRound className="h-3.5 w-3.5" />
              Ed25519 Key: {status.publicKeyFingerprint}
            </button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span style={{ color: 'var(--text-muted)' }}>Release Channel</span>
            <select
              aria-label="Release Channel"
              data-testid="updates-channel-select"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value as UpdateChannel)}
              className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="stable">stable (Production)</option>
              <option value="beta">beta (Pre-release)</option>
            </select>
          </label>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span style={{ color: 'var(--text-muted)' }}>
              Upstream Manifest Source URL (or local://releases)
            </span>
            <input
              type="text"
              aria-label="Upstream Source URL"
              data-testid="updates-upstream-input"
              value={upstreamInput}
              onChange={(e) => setUpstreamInput(e.target.value)}
              placeholder="local://releases or https://updates.example.com/adstratica"
              className="w-full rounded-lg border px-3 py-2 text-sm outline-none font-mono"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            />
          </label>
        </div>

        {showKeyEditor && (
          <label className="block space-y-1 text-xs">
            <span style={{ color: 'var(--text-muted)' }}>
              Ed25519 Verification Public Key (32-byte raw Base64, SPKI, or Tauri minisign)
            </span>
            <input
              type="text"
              data-testid="updates-pubkey-input"
              value={pubKeyInput}
              onChange={(e) => setPubKeyInput(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-xs font-mono outline-none"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            />
          </label>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Last checked:{' '}
            {status?.lastCheckedAtMs
              ? new Date(status.lastCheckedAtMs).toLocaleString()
              : 'Never'}
          </div>
          <button
            type="submit"
            disabled={busyAction !== null}
            className="rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-60"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Save Channel & Source
          </button>
        </div>
      </form>

      {/* 3. Release Notes & One-Click Apply (Server / Desktop / Android) */}
      <div
        className="rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {status?.updateAvailable ? (
              <ArrowUpCircle className="h-5 w-5" style={{ color: 'var(--accent)' }} />
            ) : (
              <CheckCircle2 className="h-5 w-5" style={{ color: 'var(--success)' }} />
            )}
            <h3 className="text-base font-semibold">
              {status?.latestVersion
                ? status.updateAvailable
                  ? `Update Available: v${status.latestVersion} (${status.channel})`
                  : `Latest Verified Release: v${status.latestVersion}`
                : 'No Staged Release Manifest'}
            </h3>
          </div>
          {status?.latestRelease?.manifestSignature && (
            <span
              className="rounded-full border px-2.5 py-0.5 text-xs font-medium"
              style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
            >
              Ed25519 Signed & Verified
            </span>
          )}
        </div>

        {status?.releaseNotes && (
          <div
            data-testid="updates-release-notes"
            className="rounded-lg border p-3 text-xs whitespace-pre-wrap font-mono"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {status.releaseNotes}
          </div>
        )}

        {/* Server + Copilot Apply */}
        <div
          className="rounded-lg border p-4 space-y-3"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Server className="h-4 w-4" />
            <span>Server & Copilot Daemon OTA</span>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Verifies archive SHA-256 + Ed25519 signature, creates an online SQLite snapshot (
            <code>VACUUM INTO</code>), syncs <code>services/copilot</code>, restarts{' '}
            <code>systemd --user</code> units, verifies health, and auto-rolls back on failure.
          </p>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              data-testid="updates-confirm-backup-checkbox"
              checked={confirmServerApply}
              onChange={(e) => setConfirmServerApply(e.target.checked)}
            />
            <span>
              I confirm creating a pre-update SQLite backup and restarting server/copilot services.
            </span>
          </label>
          <button
            type="button"
            data-testid="updates-apply-server-btn"
            disabled={busyAction !== null || !canApplyServer || !confirmServerApply}
            onClick={() => void handleApplyServerUpdate()}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Download className="h-4 w-4" />
            {busyAction === 'apply-server'
              ? 'Backing up & Applying...'
              : 'Backup & Apply Server Update'}
          </button>
        </div>

        {/* Linux Desktop Tauri v2 Updater */}
        {inTauri && (
          <div
            className="rounded-lg border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-sm font-medium">Linux Desktop App (Tauri v2 Updater)</div>
            {desktopCheck?.body && (
              <p className="text-xs whitespace-pre-wrap" style={{ color: 'var(--text-muted)' }}>
                {desktopCheck.body}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="desktop-check-update-btn"
                disabled={busyAction !== null}
                onClick={() => void handleDesktopCheckOnly()}
                className="rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Check Desktop Update
              </button>
              <button
                type="button"
                data-testid="desktop-download-restart-btn"
                disabled={busyAction !== null || !desktopCheck?.available}
                onClick={() => void handleDesktopDownloadAndRestart()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Download className="h-3.5 w-3.5" />
                {busyAction === 'desktop-install' ? 'Downloading...' : 'Download & Restart'}
              </button>
            </div>
          </div>
        )}

        {/* Android Capacitor Two-Tier Self-Hosted OTA */}
        {inCapacitor && (
          <div
            className="rounded-lg border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              <Smartphone className="h-4 w-4" />
              <span>Android Two-Tier OTA (Live Web Bundle & Native APK)</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="android-apply-bundle-btn"
                disabled={busyAction !== null || !androidFeed?.webBundle || !androidBundleHasUpdate}
                onClick={() => void handleAndroidApplyBundle()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Download className="h-3.5 w-3.5" />
                {androidFeed?.webBundle
                  ? `Apply Live Web Bundle (v${androidFeed.webBundle.version})`
                  : 'No Web Bundle Update'}
              </button>

              <button
                type="button"
                data-testid="android-install-apk-btn"
                disabled={busyAction !== null || !androidFeed?.nativeApk || !androidApkHasUpdate}
                onClick={() => void handleAndroidInstallApk()}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{ borderColor: 'var(--accent)' }}
              >
                <Smartphone className="h-3.5 w-3.5" />
                {androidFeed?.nativeApk && androidApkHasUpdate
                  ? `Download & Install APK (v${androidFeed.nativeApk.version} #${androidFeed.nativeApk.versionCode})`
                  : 'Native APK Up to Date'}
              </button>

              {androidNativeStatus?.usingLiveBundle && (
                <button
                  type="button"
                  data-testid="android-rollback-bundle-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleAndroidRollbackBundle()}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                  style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Rollback Live Bundle
                </button>
              )}
            </div>
          </div>
        )}

        {/* Signed Client Feed Endpoints */}
        {status?.feedUrls && (
          <details className="text-xs">
            <summary className="cursor-pointer font-medium" style={{ color: 'var(--text-muted)' }}>
              Authenticated Client Updater Feed URLs (Tauri, Android, Firefox)
            </summary>
            <div
              className="mt-2 space-y-1.5 rounded-lg border p-3 font-mono break-all"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div>
                <strong>Tauri v2:</strong> {status.feedUrls.tauri}
              </div>
              <div>
                <strong>Android OTA:</strong> {status.feedUrls.android}
              </div>
              <div>
                <strong>Firefox updates.json:</strong> {status.feedUrls.firefox}
              </div>
            </div>
          </details>
        )}
      </div>

      {/* 4. Update & Rollback Audit History */}
      <div
        className="rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2">
          <History className="h-4 w-4" />
          <h3 className="text-base font-semibold">Update & Rollback History</h3>
        </div>

        {history.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            No update checks or deployments recorded yet.
          </p>
        ) : (
          <div className="space-y-2" data-testid="updates-history-list">
            {history.map((item) => {
              const statusColor =
                item.status === 'succeeded'
                  ? 'var(--success)'
                  : item.status === 'rolled_back' || item.status === 'failed'
                    ? 'var(--danger)'
                    : 'var(--accent)';
              return (
                <div
                  key={item.id}
                  className="rounded-lg border p-3 text-xs space-y-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium">
                      <span className="uppercase font-mono">{item.action}</span>
                      <span>•</span>
                      <span>{item.target}</span>
                      <span className="font-mono">
                        v{item.fromVersion} → v{item.toVersion}
                      </span>
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] uppercase"
                        style={{ backgroundColor: 'var(--bg-surface)' }}
                      >
                        {item.channel}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className="rounded-full border px-2 py-0.5 font-medium"
                        style={{ borderColor: statusColor, color: statusColor }}
                      >
                        {item.status}
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        {new Date(item.createdAtMs).toLocaleString()}
                      </span>
                    </div>
                  </div>
                  {item.details && (
                    <div style={{ color: 'var(--text-muted)' }}>{item.details}</div>
                  )}
                  {item.backupPath && (
                    <div className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Backup: {item.backupPath}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
