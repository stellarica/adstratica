import type {
  AndroidNativeApkDescriptor,
  AndroidWebBundleDescriptor,
} from '@adstratica/shared';
import { getAuthToken, getServerOrigin, isCapacitorShell, isTauriShell } from './tokenStorage';

export interface DesktopUpdateCheckDto {
  available: boolean;
  currentVersion: string;
  version: string | null;
  body: string | null;
  date: string | null;
}

interface TauriInternalsWindow {
  __TAURI_INTERNALS__?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

export interface AndroidNativeOtaStatus {
  nativeVersionName: string;
  nativeVersionCode: number;
  activeBundleVersion: string | null;
  pendingBundleVersion: string | null;
  usingLiveBundle: boolean;
  canInstallPackages: boolean;
  publicKeyBase64: string;
  lastRollback: {
    version: string;
    reason: string;
    timestampMs: number;
  } | null;
}

export interface AndroidApkInstallResult {
  status: 'installer_launched' | 'permission_required';
  version?: string;
  versionCode?: number;
  contentUri?: string;
  message?: string;
}

interface AdstraticaOtaCapacitorPlugin {
  getStatus: () => Promise<AndroidNativeOtaStatus>;
  confirmBundleHealthy: () => Promise<AndroidNativeOtaStatus & { promoted: boolean }>;
  applyWebBundle: (args: {
    url: string;
    version: string;
    sha256: string;
    ed25519Signature: string;
    publicKeyBase64?: string;
    minNativeVersionCode?: number;
    authHeader?: string;
  }) => Promise<AndroidNativeOtaStatus & { stagedVersion: string }>;
  rollbackWebBundle: (args?: { reason?: string }) => Promise<AndroidNativeOtaStatus>;
  downloadAndInstallApk: (args: {
    url: string;
    version: string;
    versionCode: number;
    sha256: string;
    ed25519Signature: string;
    publicKeyBase64?: string;
    authHeader?: string;
  }) => Promise<AndroidApkInstallResult>;
  openUnknownSourcesSettings: () => Promise<void>;
}

interface CapacitorPluginsWindow {
  Capacitor?: {
    Plugins?: {
      AdstraticaOta?: AdstraticaOtaCapacitorPlugin;
    };
  };
}

function getTauriInvoke(): (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null {
  if (typeof window === 'undefined' || !isTauriShell()) return null;
  const invoke = (window as unknown as TauriInternalsWindow).__TAURI_INTERNALS__?.invoke;
  return typeof invoke === 'function' ? invoke : null;
}

function getAndroidOtaPlugin(): AdstraticaOtaCapacitorPlugin | null {
  if (typeof window === 'undefined' || !isCapacitorShell()) return null;
  return (window as unknown as CapacitorPluginsWindow).Capacitor?.Plugins?.AdstraticaOta ?? null;
}

function buildDesktopUpdaterEndpoint(): string {
  const origin = (getServerOrigin() || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  return `${origin}/api/v1/updates/feeds/tauri/{{target}}/{{arch}}/{{current_version}}`;
}

export const desktopUpdater = {
  isSupported(): boolean {
    return getTauriInvoke() !== null;
  },

  async checkForUpdates(opts?: {
    endpoint?: string;
    pubkey?: string;
  }): Promise<DesktopUpdateCheckDto> {
    const invoke = getTauriInvoke();
    if (!invoke) {
      throw new Error('Tauri desktop updater is only available inside the Linux desktop app');
    }
    return invoke<DesktopUpdateCheckDto>('desktop_check_update', {
      endpoint: opts?.endpoint || buildDesktopUpdaterEndpoint(),
      bearerToken: getAuthToken() ?? undefined,
      pubkey: opts?.pubkey ?? undefined,
    });
  },

  async downloadAndRestart(opts?: { endpoint?: string; pubkey?: string }): Promise<void> {
    const invoke = getTauriInvoke();
    if (!invoke) {
      throw new Error('Tauri desktop updater is only available inside the Linux desktop app');
    }
    await invoke<void>('desktop_install_and_restart', {
      endpoint: opts?.endpoint || buildDesktopUpdaterEndpoint(),
      bearerToken: getAuthToken() ?? undefined,
      pubkey: opts?.pubkey ?? undefined,
    });
  },
};

export const androidOtaUpdater = {
  isSupported(): boolean {
    return getAndroidOtaPlugin() !== null;
  },

  async getStatus(): Promise<AndroidNativeOtaStatus | null> {
    const plugin = getAndroidOtaPlugin();
    if (!plugin) return null;
    try {
      return await plugin.getStatus();
    } catch {
      return null;
    }
  },

  async confirmBundleHealthy(): Promise<void> {
    const plugin = getAndroidOtaPlugin();
    if (!plugin) return;
    try {
      await plugin.confirmBundleHealthy();
    } catch {
      // ignore non-fatal bridge confirmation failure
    }
  },

  async applyWebBundle(
    bundle: AndroidWebBundleDescriptor,
    publicKeyBase64?: string,
  ): Promise<AndroidNativeOtaStatus> {
    const plugin = getAndroidOtaPlugin();
    if (!plugin) {
      throw new Error('Android Live Web Bundle OTA is only available inside the Android app');
    }
    const token = getAuthToken();
    return plugin.applyWebBundle({
      url: bundle.url,
      version: bundle.version,
      sha256: bundle.sha256,
      ed25519Signature: bundle.ed25519Signature,
      publicKeyBase64,
      minNativeVersionCode: bundle.minNativeVersionCode,
      ...(token ? { authHeader: `Bearer ${token}` } : {}),
    });
  },

  async rollbackWebBundle(reason?: string): Promise<AndroidNativeOtaStatus> {
    const plugin = getAndroidOtaPlugin();
    if (!plugin) {
      throw new Error('Android Live Web Bundle rollback is only available inside the Android app');
    }
    return plugin.rollbackWebBundle(reason ? { reason } : {});
  },

  async downloadAndInstallApk(
    apk: AndroidNativeApkDescriptor,
    publicKeyBase64?: string,
  ): Promise<AndroidApkInstallResult> {
    const plugin = getAndroidOtaPlugin();
    if (!plugin) {
      throw new Error('Android APK installer is only available inside the Android app');
    }
    const token = getAuthToken();
    return plugin.downloadAndInstallApk({
      url: apk.url,
      version: apk.version,
      versionCode: apk.versionCode,
      sha256: apk.sha256,
      ed25519Signature: apk.ed25519Signature,
      publicKeyBase64,
      ...(token ? { authHeader: `Bearer ${token}` } : {}),
    });
  },
};
