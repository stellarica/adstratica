import { useCallback, useEffect, useState } from 'react';
import type { HomeSummaryDto, MihogarSyncStatus } from '@adstratica/shared';
import { ApiClientError } from '../../api/client';
import { mihogarApi } from './api';

export function MihogarSettingsPanel() {
  const [status, setStatus] = useState<MihogarSyncStatus | null>(null);
  const [homes, setHomes] = useState<HomeSummaryDto[]>([]);
  const [serverUrl, setServerUrl] = useState<string>('http://127.0.0.1:8080');
  const [username, setUsername] = useState<string>('');
  const [pin, setPin] = useState<string>('');
  const [homeId, setHomeId] = useState<string>('depto_principal');
  const [mustSetPin, setMustSetPin] = useState<boolean>(false);
  const [newPin, setNewPin] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    try {
      const [st, h] = await Promise.all([mihogarApi.getStatus(), mihogarApi.listHomes()]);
      setStatus(st);
      setHomes(h);
      if (st.serverUrl) setServerUrl(st.serverUrl);
      if (st.username) setUsername(st.username);
      if (st.homeId) setHomeId(st.homeId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await mihogarApi.connect({
        serverUrl: serverUrl.trim(),
        username: username.trim(),
        pin: pin.trim(),
        homeId: homeId.trim() || undefined,
      });
      if (res.status === 'MUST_SET_PIN' || res.code === 'MUST_SET_PIN') {
        setMustSetPin(true);
        setMessage(res.message || 'Please choose a 4-digit PIN to complete setup.');
        await loadState();
        return;
      }
      if (!res.connected) {
        setError(res.message || 'Failed to connect to MiHogar-Core');
        return;
      }
      setMustSetPin(false);
      setHomes(res.homes);
      if (res.activeHomeId) setHomeId(res.activeHomeId);
      setMessage(`Connected as ${res.displayName || res.username} (${res.homes.length} homes).`);
      await loadState();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'RATE_LIMITED') {
        setError(`Rate limited (429): ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await mihogarApi.setPin({
        serverUrl: serverUrl.trim(),
        username: username.trim(),
        newPin: newPin.trim(),
        homeId: homeId.trim() || undefined,
      });
      setMustSetPin(false);
      setPin(newPin.trim());
      setNewPin('');
      setHomes(res.homes);
      setMessage(`PIN set and connected as ${res.displayName || res.username}.`);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async (mode: 'two-way' | 'pull') => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await mihogarApi.sync(homeId.trim() || undefined, mode);
      setMessage(
        `Synced ${res.homeName} (${res.homeId}): pushed ${res.pushedCount}, pulled ${res.pulledCount}.`,
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await mihogarApi.disconnect();
      setMessage('Disconnected from MiHogar-Core Server.');
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold">MiHogar-Core Server Sync</h3>
        <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
          Two-way synchronization with MiHogar-Core v4.3.1 (LWW timestamps, tombstones, and
          PUBLIC / HIDDEN / CAMOUFLAGED privacy rules).
        </p>
      </div>

      <div
        className="rounded-lg border p-3 text-xs space-y-1"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          Status:{' '}
          <span className="font-semibold" style={{ color: status?.connected ? 'var(--success)' : 'var(--text-muted)' }}>
            {status?.connected ? `Connected (${status.username ?? 'user'})` : 'Not connected'}
          </span>
        </div>
        {status?.homeId && (
          <div>
            Active Home: <span className="font-medium">{status.homeName || status.homeId}</span>
          </div>
        )}
        {status?.lastSyncAtMs && (
          <div>Last Sync: {new Date(status.lastSyncAtMs).toLocaleString()}</div>
        )}
        {status?.lastError && (
          <div style={{ color: 'var(--danger)' }}>Last Error: {status.lastError}</div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)', backgroundColor: 'rgba(239,68,68,0.08)' }}
        >
          {error}
        </div>
      )}

      {message && (
        <div
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--success)', color: 'var(--success)', backgroundColor: 'rgba(16,185,129,0.08)' }}
        >
          {message}
        </div>
      )}

      <form onSubmit={handleConnect} className="space-y-3 text-sm">
        <label className="block space-y-1">
          <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            MiHogar Server URL
          </span>
          <input
            type="url"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="http://127.0.0.1:8080"
            required
            className="w-full rounded-lg border px-3 py-1.5 text-sm"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Username
            </span>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              required
              className="w-full rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              PIN (4 digits)
            </span>
            <input
              type="password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="1234"
              className="w-full rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Home ID
            </span>
            {homes.length > 0 ? (
              <select
                value={homeId}
                onChange={(e) => setHomeId(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                {homes.map((h) => (
                  <option key={h.homeId} value={h.homeId}>
                    {h.name} ({h.homeId})
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={homeId}
                onChange={(e) => setHomeId(e.target.value)}
                placeholder="depto_principal"
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            )}
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {busy ? 'Working...' : 'Connect'}
          </button>

          <button
            type="button"
            disabled={busy || !status?.connected}
            onClick={() => void handleSync('two-way')}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Sync Now
          </button>

          <button
            type="button"
            disabled={busy || !status?.connected}
            onClick={() => void handleSync('pull')}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Pull Only
          </button>

          {status?.connected && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              Disconnect
            </button>
          )}
        </div>
      </form>

      {mustSetPin && (
        <form
          onSubmit={handleSetPin}
          className="rounded-lg border p-3 space-y-2 text-sm"
          style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <p className="text-xs font-medium">Set Initial 4-Digit PIN for {username}</p>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              pattern="\d{4}"
              maxLength={4}
              placeholder="New 4-digit PIN"
              required
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Set PIN
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
