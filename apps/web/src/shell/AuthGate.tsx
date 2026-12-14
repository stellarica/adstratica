import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { KeyRound, Lock, Server, ShieldCheck } from 'lucide-react';
import type { AuthStatusResponse, AuthUserDto } from '@adstratica/shared';
import { ApiClientError, authApi, onUnauthorized } from '../api/client';
import {
  clearAuthToken,
  getAuthToken,
  getServerOrigin,
  setAuthToken,
  setServerOrigin,
} from '../api/tokenStorage';

interface AuthContextValue {
  user: AuthUserDto;
  vaultDir: string;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthGate');
  }
  return ctx;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUserDto | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [originInput, setOriginInput] = useState(() => getServerOrigin());

  // Setup state
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Login / 2FA state
  const [totpStep, setTotpStep] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [backupCode, setBackupCode] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadBootState = useCallback(async () => {
    setLoading(true);
    setConnectionError(null);
    try {
      const s = await authApi.status();
      setStatus(s);
      if (s.initialized && getAuthToken()) {
        try {
          const me = await authApi.me();
          setUser(me);
        } catch {
          clearAuthToken();
          setUser(null);
        }
      } else {
        setUser(null);
      }
    } catch (err) {
      setConnectionError(
        err instanceof Error ? err.message : 'Unable to reach Adstratica backend server',
      );
      setStatus(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    onUnauthorized(() => {
      setUser(null);
      setTotpStep(false);
      setTotpCode('');
      setBackupCode('');
    });
    void loadBootState();
    return () => onUnauthorized(null);
  }, [loadBootState]);

  const refreshUser = useCallback(async () => {
    const me = await authApi.me();
    setUser(me);
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // ignore network error on logout
    }
    clearAuthToken();
    setUser(null);
    setPassword('');
    setTotpStep(false);
    setTotpCode('');
    setBackupCode('');
  }, []);

  async function handleSaveServerOrigin(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setServerOrigin(originInput);
    setShowServerConfig(false);
    await loadBootState();
  }

  async function handleSetup(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (password.length < 8) {
      setFormError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('Passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      const res = await authApi.setup({ username, displayName, password });
      setAuthToken(res.token);
      setUser(res.user);
      setStatus((prev) => (prev ? { ...prev, initialized: true } : prev));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await authApi.login({
        username,
        password,
        totpCode: totpStep && !useBackupCode ? totpCode : undefined,
        backupCode: totpStep && useBackupCode ? backupCode : undefined,
        label: 'web-client',
      });
      setAuthToken(res.token);
      setUser(res.user);
      setTotpStep(false);
      setTotpCode('');
      setBackupCode('');
    } catch (err) {
      if (err instanceof ApiClientError && err.totpRequired) {
        setTotpStep(true);
        setFormError(totpStep ? err.message : null);
      } else if (err instanceof ApiClientError && err.status === 429) {
        const wait = err.retryAfterSec ? ` Try again in ${err.retryAfterSec}s.` : '';
        setFormError(`${err.message}${wait}`);
      } else {
        setFormError(err instanceof Error ? err.message : 'Login failed');
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="text-sm" style={{ color: 'var(--text-muted)' }}>
          Connecting to Adstratica...
        </div>
      </div>
    );
  }

  if (user && status) {
    return (
      <AuthContext.Provider value={{ user, vaultDir: user.vaultDir ?? '', logout, refreshUser }}>
        {children}
      </AuthContext.Provider>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div
        className="w-full max-w-md rounded-2xl border p-6 shadow-xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-xl"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              {totpStep ? <ShieldCheck className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
            </div>
            <div>
              <h1 className="text-lg font-semibold">Adstratica</h1>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {connectionError || showServerConfig
                  ? 'Server Connection'
                  : status?.initialized
                    ? totpStep
                      ? 'Two-Factor Verification'
                      : 'Owner Sign In'
                    : 'Initial Owner Setup'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowServerConfig((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            <Server className="h-3.5 w-3.5" />
            Server
          </button>
        </div>

        {(connectionError || showServerConfig) && (
          <form onSubmit={handleSaveServerOrigin} className="space-y-4">
            {connectionError && (
              <div
                className="rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {connectionError}
              </div>
            )}
            <div>
              <label htmlFor="server-origin" className="mb-1 block text-xs font-medium">
                Server Origin (blank for same-origin Web)
              </label>
              <input
                id="server-origin"
                type="url"
                placeholder="https://adstratica.example.com or http://127.0.0.1:3000"
                value={originInput}
                onChange={(e) => setOriginInput(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg px-4 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save & Test Connection
            </button>
          </form>
        )}

        {!connectionError && !showServerConfig && status && !status.initialized && (
          <form onSubmit={handleSetup} className="space-y-4">
            {formError && (
              <div
                role="alert"
                className="rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {formError}
              </div>
            )}
            <div>
              <label htmlFor="setup-username" className="mb-1 block text-xs font-medium">
                Username
              </label>
              <input
                id="setup-username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </div>
            <div>
              <label htmlFor="setup-display-name" className="mb-1 block text-xs font-medium">
                Display Name
              </label>
              <input
                id="setup-display-name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </div>
            <div>
              <label htmlFor="setup-password" className="mb-1 block text-xs font-medium">
                Password (min 8 chars)
              </label>
              <input
                id="setup-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </div>
            <div>
              <label htmlFor="setup-confirm-password" className="mb-1 block text-xs font-medium">
                Confirm Password
              </label>
              <input
                id="setup-confirm-password"
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {submitting ? 'Creating Owner...' : 'Create Owner Account'}
            </button>
          </form>
        )}

        {!connectionError && !showServerConfig && status && status.initialized && (
          <form onSubmit={handleLogin} className="space-y-4">
            {formError && (
              <div
                role="alert"
                className="rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {formError}
              </div>
            )}
            {!totpStep ? (
              <>
                <div>
                  <label htmlFor="login-username" className="mb-1 block text-xs font-medium">
                    Username
                  </label>
                  <input
                    id="login-username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </div>
                <div>
                  <label htmlFor="login-password" className="mb-1 block text-xs font-medium">
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </div>
              </>
            ) : (
              <>
                {!useBackupCode ? (
                  <div>
                    <label htmlFor="login-totp" className="mb-1 block text-xs font-medium">
                      6-Digit Authenticator Code
                    </label>
                    <input
                      id="login-totp"
                      inputMode="numeric"
                      autoFocus
                      required
                      placeholder="123456"
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      className="w-full rounded-lg border px-3 py-2 text-sm tracking-widest outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    />
                  </div>
                ) : (
                  <div>
                    <label htmlFor="login-backup" className="mb-1 block text-xs font-medium">
                      Single-Use Backup Code
                    </label>
                    <input
                      id="login-backup"
                      autoFocus
                      required
                      placeholder="XXXX-XXXX"
                      value={backupCode}
                      onChange={(e) => setBackupCode(e.target.value)}
                      className="w-full rounded-lg border px-3 py-2 text-sm uppercase tracking-wider outline-none"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    />
                  </div>
                )}
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setUseBackupCode((v) => !v);
                      setFormError(null);
                    }}
                    className="inline-flex items-center gap-1 underline"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    {useBackupCode ? 'Use authenticator code instead' : 'Use a backup code instead'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTotpStep(false);
                      setFormError(null);
                    }}
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Back
                  </button>
                </div>
              </>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {submitting ? 'Signing In...' : totpStep ? 'Verify & Sign In' : 'Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
