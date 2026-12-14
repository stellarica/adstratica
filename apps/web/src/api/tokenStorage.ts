const AUTH_TOKEN_KEY = 'adstratica.auth.token';
const SERVER_ORIGIN_KEY = 'adstratica.serverOrigin';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // ignore storage failures
  }
}

export function clearAuthToken(): void {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function isTauriShell(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return (
    window.location.protocol === 'tauri:' ||
    window.location.hostname === 'tauri.localhost' ||
    Boolean(win.__TAURI_INTERNALS__)
  );
}

export function isCapacitorShell(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  return Boolean(win.Capacitor?.isNativePlatform?.());
}

export function isNativeShell(): boolean {
  return isTauriShell() || isCapacitorShell();
}

export function getServerOrigin(): string {
  try {
    const stored = localStorage.getItem(SERVER_ORIGIN_KEY);
    if (stored !== null && stored.trim() !== '') {
      return stored.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  if (isTauriShell()) {
    return 'http://127.0.0.1:3000';
  }
  return '';
}

export function setServerOrigin(origin: string): void {
  const normalized = origin.trim().replace(/\/+$/, '');
  try {
    if (!normalized) {
      localStorage.removeItem(SERVER_ORIGIN_KEY);
    } else {
      localStorage.setItem(SERVER_ORIGIN_KEY, normalized);
    }
  } catch {
    // ignore
  }
}
