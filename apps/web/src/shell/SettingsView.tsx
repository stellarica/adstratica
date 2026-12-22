import { useEffect, useState, type FormEvent } from 'react';
import { FolderSync, Palette, RefreshCw, Shield, Sliders } from 'lucide-react';
import type { TotpEnrollResponse, VaultSyncReport } from '@adstratica/shared';
import { authApi, vaultApi } from '../api/client';
import { getServerOrigin, setServerOrigin } from '../api/tokenStorage';
import { MODULE_MANIFESTS } from '../modules/registry';
import { useAuth } from './AuthGate';
import { useTheme, type ThemeMode } from './Theme';
import { UpdatesSettingsPanel } from './UpdatesSettingsPanel';

export function SettingsView() {
  const { user, vaultDir, logout, refreshUser } = useAuth();
  const { theme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<string>(() => {
    const hash = window.location.hash;
    const qIdx = hash.indexOf('?');
    if (qIdx !== -1) {
      const tab = new URLSearchParams(hash.slice(qIdx + 1)).get('tab');
      if (tab) return tab;
    }
    return 'security';
  });

  useEffect(() => {
    const onOpenTab = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: string }>).detail;
      if (detail?.tab) {
        setActiveTab(detail.tab);
      }
    };
    window.addEventListener('adstratica:open-settings-tab', onOpenTab);
    return () => window.removeEventListener('adstratica:open-settings-tab', onOpenTab);
  }, []);

  // Security states
  const [enrollData, setEnrollData] = useState<TotpEnrollResponse | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [rotatePassword, setRotatePassword] = useState('');
  const [rotateCode, setRotateCode] = useState('');
  const [rotateUseBackupCode, setRotateUseBackupCode] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableUseBackupCode, setDisableUseBackupCode] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [originValue, setOriginValue] = useState(() => getServerOrigin());
  const [securityMessage, setSecurityMessage] = useState<string | null>(null);
  const [securityError, setSecurityError] = useState<string | null>(null);

  // Vault states
  const [noteCount, setNoteCount] = useState<number>(0);
  const [canvasCount, setCanvasCount] = useState<number>(0);
  const [resolvedVaultDir, setResolvedVaultDir] = useState<string>(vaultDir);
  const [syncReport, setSyncReport] = useState<VaultSyncReport | null>(null);
  const [ttrpgCount, setTtrpgCount] = useState<number | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const moduleSettingsPanels = MODULE_MANIFESTS.filter((m) => Boolean(m.settingsPanel));

  useEffect(() => {
    setResolvedVaultDir(vaultDir);
  }, [vaultDir]);

  useEffect(() => {
    if (activeTab !== 'vault') return;
    let active = true;
    setVaultError(null);
    Promise.all([vaultApi.listNotes(), vaultApi.listCanvases()])
      .then(([n, c]) => {
        if (!active) return;
        setNoteCount(n.notes.length);
        setCanvasCount(c.canvases.length);
        if (n.vaultDir) {
          setResolvedVaultDir(n.vaultDir);
        }
      })
      .catch((err) => {
        if (!active) return;
        setVaultError(err instanceof Error ? err.message : 'Failed to load vault summary');
      });
    return () => {
      active = false;
    };
  }, [activeTab]);

  async function handleEnrollTotp() {
    setSecurityError(null);
    setSecurityMessage(null);
    setBackupCodes(null);
    try {
      const data = await authApi.enrollTotp();
      setEnrollData(data);
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Failed to start TOTP enrollment');
    }
  }

  async function handleRotateTotp(e: FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    setSecurityMessage(null);
    setBackupCodes(null);
    try {
      const data = await authApi.enrollTotp({
        currentPassword: rotatePassword,
        ...(rotateUseBackupCode ? { backupCode: rotateCode } : { totpCode: rotateCode }),
      });
      setEnrollData(data);
      setRotatePassword('');
      setRotateCode('');
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Failed to rotate TOTP secret');
    }
  }

  async function handleConfirmTotp(e: FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    try {
      const res = await authApi.confirmTotp(confirmCode);
      setBackupCodes(res.backupCodes);
      setEnrollData(null);
      setConfirmCode('');
      setSecurityMessage('Two-factor authentication enabled. Save your backup codes securely.');
      await refreshUser();
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Invalid TOTP code');
    }
  }

  async function handleDisableTotp(e: FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    try {
      await authApi.disableTotp({
        password: disablePassword,
        ...(disableUseBackupCode ? { backupCode: disableCode } : { code: disableCode }),
      });
      setDisablePassword('');
      setDisableCode('');
      setBackupCodes(null);
      setSecurityMessage('Two-factor authentication disabled.');
      await refreshUser();
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Failed to disable 2FA');
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setSecurityError(null);
    try {
      await authApi.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setSecurityMessage('Password updated. Please sign in again.');
      await logout();
    } catch (err) {
      setSecurityError(err instanceof Error ? err.message : 'Password change failed');
    }
  }

  async function handleSyncVault() {
    setVaultBusy(true);
    setVaultError(null);
    try {
      const report = await vaultApi.sync();
      setSyncReport(report);
      const [n, c] = await Promise.all([vaultApi.listNotes(), vaultApi.listCanvases()]);
      setNoteCount(n.notes.length);
      setCanvasCount(c.canvases.length);
      if (n.vaultDir) {
        setResolvedVaultDir(n.vaultDir);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Vault sync failed');
    } finally {
      setVaultBusy(false);
    }
  }

  async function handleImportTtrpg() {
    setVaultBusy(true);
    setVaultError(null);
    try {
      const res = await vaultApi.importTtrpg();
      setTtrpgCount(res.imported);
      const n = await vaultApi.listNotes();
      setNoteCount(n.notes.length);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'TTRPG import failed');
    } finally {
      setVaultBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
        <button
          type="button"
          data-testid="settings-tab-security"
          onClick={() => setActiveTab('security')}
          className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: activeTab === 'security' ? 'var(--accent)' : 'var(--bg-surface)',
            color: activeTab === 'security' ? '#fff' : 'var(--text-primary)',
          }}
        >
          <Shield className="h-4 w-4" />
          Security
        </button>
        <button
          type="button"
          data-testid="settings-tab-vault"
          onClick={() => setActiveTab('vault')}
          className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: activeTab === 'vault' ? 'var(--accent)' : 'var(--bg-surface)',
            color: activeTab === 'vault' ? '#fff' : 'var(--text-primary)',
          }}
        >
          <FolderSync className="h-4 w-4" />
          Vault & Sync
        </button>
        <button
          type="button"
          data-testid="settings-tab-appearance"
          onClick={() => setActiveTab('appearance')}
          className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: activeTab === 'appearance' ? 'var(--accent)' : 'var(--bg-surface)',
            color: activeTab === 'appearance' ? '#fff' : 'var(--text-primary)',
          }}
        >
          <Palette className="h-4 w-4" />
          Appearance
        </button>
        <button
          type="button"
          data-testid="settings-tab-updates"
          onClick={() => setActiveTab('updates')}
          className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: activeTab === 'updates' ? 'var(--accent)' : 'var(--bg-surface)',
            color: activeTab === 'updates' ? '#fff' : 'var(--text-primary)',
          }}
        >
          <RefreshCw className="h-4 w-4" />
          Updates
        </button>
        {moduleSettingsPanels.map((mod) => {
          const panel = mod.settingsPanel!;
          return (
            <button
              key={panel.id}
              type="button"
              data-testid={`settings-tab-${panel.id}`}
              onClick={() => setActiveTab(panel.id)}
              className="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium"
              style={{
                backgroundColor: activeTab === panel.id ? 'var(--accent)' : 'var(--bg-surface)',
                color: activeTab === panel.id ? '#fff' : 'var(--text-primary)',
              }}
            >
              <Sliders className="h-4 w-4" />
              {panel.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'security' && (
        <div className="space-y-6">
          {securityMessage && (
            <div
              className="rounded-lg border px-4 py-2.5 text-sm"
              style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
            >
              {securityMessage}
            </div>
          )}
          {securityError && (
            <div
              className="rounded-lg border px-4 py-2.5 text-sm"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              {securityError}
            </div>
          )}

          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold">Two-Factor Authentication (TOTP)</h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Status: {user.totpEnabled ? 'Enabled' : 'Disabled'}
                </p>
              </div>
              {!user.totpEnabled && !enrollData && (
                <button
                  type="button"
                  onClick={handleEnrollTotp}
                  className="rounded-lg px-3 py-1.5 text-sm font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Enable 2FA
                </button>
              )}
            </div>

            {enrollData && (
              <form onSubmit={handleConfirmTotp} className="space-y-4 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex flex-col sm:flex-row gap-4 items-start">
                  <img
                    src={enrollData.qrDataUrl}
                    alt="TOTP QR Code"
                    className="h-40 w-40 rounded-lg bg-white p-2"
                  />
                  <div className="space-y-2 text-xs">
                    <p>Scan this QR code with your authenticator app, or enter the secret manually:</p>
                    <code
                      className="block rounded px-2 py-1 font-mono select-all"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      {enrollData.secret}
                    </code>
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    required
                    placeholder="Enter 6-digit code"
                    value={confirmCode}
                    onChange={(e) => setConfirmCode(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  />
                  <button
                    type="submit"
                    className="rounded-lg px-4 py-2 text-sm font-medium text-white"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    Confirm 2FA
                  </button>
                </div>
              </form>
            )}

            {backupCodes && (
              <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
                <p className="text-xs font-semibold">Single-Use Backup Codes (save now):</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
                  {backupCodes.map((c) => (
                    <span key={c} className="rounded px-2 py-1" style={{ backgroundColor: 'var(--bg-surface)' }}>
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {user.totpEnabled && !enrollData && (
              <form onSubmit={handleRotateTotp} className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium">Rotate 2FA Secret</p>
                  <button
                    type="button"
                    onClick={() => {
                      setRotateUseBackupCode((v) => !v);
                      setRotateCode('');
                    }}
                    className="text-xs underline"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    {rotateUseBackupCode ? 'Use authenticator code' : 'Use backup code'}
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="password"
                    required
                    placeholder="Current password for rotation"
                    value={rotatePassword}
                    onChange={(e) => setRotatePassword(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  />
                  <input
                    required
                    placeholder={rotateUseBackupCode ? 'Backup code (XXXX-XXXX)' : 'Current 6-digit TOTP code'}
                    value={rotateCode}
                    onChange={(e) => setRotateCode(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Rotate 2FA Secret
                </button>
              </form>
            )}

            {user.totpEnabled && (
              <form onSubmit={handleDisableTotp} className="space-y-3 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium">Disable 2FA</p>
                  <button
                    type="button"
                    onClick={() => {
                      setDisableUseBackupCode((v) => !v);
                      setDisableCode('');
                    }}
                    className="text-xs underline"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    {disableUseBackupCode ? 'Use authenticator code' : 'Use backup code'}
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="password"
                    required
                    placeholder="Current password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  />
                  <input
                    required
                    placeholder={disableUseBackupCode ? 'Backup code (XXXX-XXXX)' : '6-digit TOTP code'}
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--danger)' }}
                >
                  Disable 2FA
                </button>
              </form>
            )}
          </div>

          <form
            onSubmit={handleChangePassword}
            className="rounded-xl border p-5 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <h3 className="text-base font-semibold">Change Password</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="password"
                required
                placeholder="Current password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="rounded-lg border px-3 py-2 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <input
                type="password"
                required
                placeholder="New password (min 8 chars)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="rounded-lg border px-3 py-2 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
            <button
              type="submit"
              className="rounded-lg px-4 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Update Password
            </button>
          </form>

          <div
            className="rounded-xl border p-5 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <h3 className="text-base font-semibold">Server Origin & Session</h3>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                placeholder="Same-origin (Web) or http://127.0.0.1:3000"
                value={originValue}
                onChange={(e) => setOriginValue(e.target.value)}
                className="flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="button"
                onClick={() => {
                  setServerOrigin(originValue);
                  setSecurityMessage('Saved server origin.');
                }}
                className="rounded-lg border px-3 py-2 text-sm"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Save Origin
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="rounded-lg px-4 py-2 text-sm font-medium text-white"
                style={{ backgroundColor: 'var(--danger)' }}
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'vault' && (
        <div
          className="rounded-xl border p-5 space-y-4"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {vaultError && (
            <div
              role="alert"
              className="rounded-lg border px-4 py-2.5 text-sm"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              {vaultError}
            </div>
          )}
          <div>
            <h3 className="text-base font-semibold">Portable Markdown & JSON-Canvas Vault</h3>
            <p className="mt-1 text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
              {resolvedVaultDir || '(configured on server)'}
            </p>
          </div>
          <div className="flex gap-6 text-sm">
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Notes:</span> <strong>{noteCount}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Canvases:</span> <strong>{canvasCount}</strong>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={vaultBusy}
              onClick={() => void handleSyncVault()}
              className="rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Sync Vault Now
            </button>
            <button
              type="button"
              disabled={vaultBusy}
              onClick={() => void handleImportTtrpg()}
              className="rounded-lg border px-4 py-2 text-sm font-medium"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Import ~/TTRPG
            </button>
          </div>
          {syncReport && (
            <div className="rounded-lg p-3 text-xs space-y-1" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              <div>
                Imported: {syncReport.importedFromDisk} | Exported: {syncReport.exportedToDisk} | Updated
                from disk: {syncReport.updatedFromDisk} | Updated to disk: {syncReport.updatedToDisk}
              </div>
              <div>Conflicts: {syncReport.conflicts.length}</div>
            </div>
          )}
          {ttrpgCount !== null && (
            <div className="text-xs" style={{ color: 'var(--success)' }}>
              Imported/updated {ttrpgCount} TTRPG files.
            </div>
          )}
        </div>
      )}

      {activeTab === 'appearance' && (
        <div
          className="rounded-xl border p-5 space-y-4"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-base font-semibold">Theme</h3>
          <div className="flex flex-wrap gap-3">
            {(['dark', 'light', 'midnight'] as ThemeMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTheme(mode)}
                className="rounded-lg border px-4 py-2 text-sm font-medium capitalize"
                style={{
                  borderColor: theme === mode ? 'var(--accent)' : 'var(--border-subtle)',
                  backgroundColor: theme === mode ? 'var(--accent)' : 'var(--bg-elevated)',
                  color: theme === mode ? '#ffffff' : 'var(--text-primary)',
                }}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'updates' && <UpdatesSettingsPanel />}

      {moduleSettingsPanels.map((mod) => {
        const panel = mod.settingsPanel!;
        if (activeTab !== panel.id) return null;
        const PanelComponent = panel.component;
        return (
          <div
            key={panel.id}
            className="rounded-xl border p-5"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <PanelComponent />
          </div>
        );
      })}
    </div>
  );
}
