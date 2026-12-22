import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from '../../App';
import { apiFetch, onUnauthorized, subscribeSse, vaultApi } from '../../api/client';
import { getAuthToken, setAuthToken } from '../../api/tokenStorage';
import { AuthGate } from '../AuthGate';
import { CommandPalette } from '../CommandPalette';
import { SettingsView } from '../SettingsView';
import { ThemeProvider } from '../Theme';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Adstratica Web Shell (M1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    window.location.hash = '';
    onUnauthorized(null);
  });

  it('apiFetch injects Bearer token and triggers onUnauthorized + clears token on 401', async () => {
    setAuthToken('ads_test_token_1234567890');
    const unauthSpy = vi.fn();
    onUnauthorized(unauthSpy);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: 'Authentication required' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    const okRes = await apiFetch<{ ok: boolean }>('/api/v1/auth/me');
    expect(okRes.ok).toBe(true);
    const firstHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(firstHeaders.get('Authorization')).toBe('Bearer ads_test_token_1234567890');

    await expect(apiFetch('/api/v1/vault/notes')).rejects.toMatchObject({ status: 401 });
    expect(unauthSpy).toHaveBeenCalledTimes(1);
    expect(getAuthToken()).toBeNull();
  });

  it('AuthGate renders Initial Owner Setup when uninitialized and logs in on submit', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/status')) {
        return jsonResponse({ initialized: false, totpEnabled: false });
      }
      if (url.endsWith('/api/v1/auth/setup')) {
        return jsonResponse(
          {
            token: 'ads_setup_token_0000000000000000000000000000000000',
            expiresAtMs: Date.now() + 86400000,
            user: {
              id: 'u1',
              username: 'prime',
              displayName: 'Prime',
              totpEnabled: false,
              createdAtMs: Date.now(),
            },
          },
          201,
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <AuthGate>
          <div>Protected App Content</div>
        </AuthGate>
      </ThemeProvider>,
    );

    await screen.findByText('Initial Owner Setup');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'prime' } });
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Prime' } });
    fireEvent.change(screen.getByLabelText('Password (min 8 chars)'), {
      target: { value: 'Password123!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'Password123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Owner Account' }));

    await screen.findByText('Protected App Content');
    expect(getAuthToken()).toContain('ads_setup_token_');
  });

  it('AuthGate transitions to 2FA + backup code challenge when login returns totpRequired', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/status')) {
        return jsonResponse({ initialized: true, totpEnabled: true });
      }
      if (url.endsWith('/api/v1/auth/login')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
        if (!body.totpCode && !body.backupCode) {
          return jsonResponse(
            { error: 'TOTP required', code: 'TOTP_REQUIRED', totpRequired: true },
            401,
          );
        }
        return jsonResponse({
          token: 'ads_2fa_token_000000000000000000000000000000000000',
          expiresAtMs: Date.now() + 86400000,
          user: {
            id: 'u1',
            username: 'prime',
            displayName: 'Prime',
            totpEnabled: true,
            createdAtMs: Date.now(),
          },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <AuthGate>
          <div>Authenticated Shell</div>
        </AuthGate>
      </ThemeProvider>,
    );

    await screen.findByText('Owner Sign In');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'prime' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Password123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await screen.findByText('Two-Factor Verification');
    fireEvent.click(screen.getByRole('button', { name: /Use a backup code instead/i }));
    fireEvent.change(screen.getByLabelText('Single-Use Backup Code'), {
      target: { value: 'ABCD-1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & Sign In' }));

    await screen.findByText('Authenticated Shell');
  });

  it('CommandPalette aggregates all 6 module manifests and filters commands', async () => {
    setAuthToken('ads_palette_token_0000000000000000000000000000000000');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/auth/status')) {
          return jsonResponse({ initialized: true, totpEnabled: false });
        }
        if (url.endsWith('/api/v1/auth/me')) {
          return jsonResponse({
            id: 'u1',
            username: 'prime',
            displayName: 'Prime',
            totpEnabled: false,
            createdAtMs: Date.now(),
            vaultDir: '/tmp/vault',
          });
        }
        return jsonResponse({ results: [] });
      }),
    );

    const navigateSpy = vi.fn();
    const closeSpy = vi.fn();

    render(
      <ThemeProvider>
        <AuthGate>
          <CommandPalette open={true} onClose={closeSpy} onNavigate={navigateSpy} />
        </AuthGate>
      </ThemeProvider>,
    );

    await screen.findByText('Go to Mind Space');
    expect(screen.getByText('Go to 3D Home & Inventory')).toBeInTheDocument();
    expect(screen.getByText('Go to Unified Calendar')).toBeInTheDocument();
    expect(screen.getByText('Go to DID System Manager')).toBeInTheDocument();
    expect(screen.getByText('Go to Personal Finance')).toBeInTheDocument();
    expect(screen.getByText('Go to Live Audio Copilot')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Type a command/i), {
      target: { value: 'Finance' },
    });
    expect(screen.getByText('Go to Personal Finance')).toBeInTheDocument();
    expect(screen.queryByText('Go to DID System Manager')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Go to Personal Finance'));
    expect(navigateSpy).toHaveBeenCalledWith('/finance');
    expect(closeSpy).toHaveBeenCalled();
  });

  it('SettingsView renders Security, Vault Sync, Appearance, and Module Settings tabs', async () => {
    setAuthToken('ads_settings_token_000000000000000000000000000000000');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/auth/status')) {
          return jsonResponse({ initialized: true, totpEnabled: false });
        }
        if (url.endsWith('/api/v1/auth/me')) {
          return jsonResponse({
            id: 'u1',
            username: 'prime',
            displayName: 'Prime',
            totpEnabled: false,
            createdAtMs: Date.now(),
            vaultDir: '/home/prime/Adstratica/vault',
          });
        }
        if (url.endsWith('/api/v1/auth/totp/enroll')) {
          return jsonResponse({
            secret: 'JBSWY3DPEHPK3PXP',
            otpauthUri: 'otpauth://totp/Adstratica:prime?secret=JBSWY3DPEHPK3PXP',
            qrDataUrl: 'data:image/png;base64,AA==',
          });
        }
        if (url.endsWith('/api/v1/vault/notes')) {
          return jsonResponse({ notes: [{ id: 1, relPath: 'a.md', title: 'A', tags: [], aliases: [], sourceOrigin: 'vault', updatedAtMs: 1 }] });
        }
        if (url.endsWith('/api/v1/vault/canvases')) {
          return jsonResponse({ canvases: [] });
        }
        return jsonResponse({});
      }),
    );

    render(
      <ThemeProvider>
        <AuthGate>
          <SettingsView />
        </AuthGate>
      </ThemeProvider>,
    );

    await screen.findByText('Two-Factor Authentication (TOTP)');
    expect(screen.getByRole('button', { name: 'MiHogar Sync' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copilot Profiles' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enable 2FA' }));
    await screen.findByAltText('TOTP QR Code');
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Vault & Sync' }));
    await waitFor(() => {
      expect(screen.getByText('/home/prime/Adstratica/vault')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.click(screen.getByRole('button', { name: 'midnight' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('midnight');
  });

  it('SettingsView displays vault sync/import error banners and supports backup-code disable + 2FA secret rotation', async () => {
    setAuthToken('ads_settings_2fa_token_0000000000000000000000000000000');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/status')) {
        return jsonResponse({ initialized: true, totpEnabled: true });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse({
          id: 'u1',
          username: 'prime',
          displayName: 'Prime',
          totpEnabled: true,
          createdAtMs: Date.now(),
          vaultDir: '/home/prime/Adstratica/vault',
        });
      }
      if (url.endsWith('/api/v1/auth/totp/enroll')) {
        return jsonResponse({
          secret: 'NEWROTATEDSECRET',
          otpauthUri: 'otpauth://totp/Adstratica:prime?secret=NEWROTATEDSECRET',
          qrDataUrl: 'data:image/png;base64,BB==',
        });
      }
      if (url.endsWith('/api/v1/auth/totp/disable')) {
        return jsonResponse({ enabled: false });
      }
      if (url.endsWith('/api/v1/vault/notes')) {
        return jsonResponse({ notes: [] });
      }
      if (url.endsWith('/api/v1/vault/canvases')) {
        return jsonResponse({ canvases: [] });
      }
      if (url.endsWith('/api/v1/vault/sync')) {
        return jsonResponse({ error: 'Disk full during sync' }, 500);
      }
      if (url.endsWith('/api/v1/vault/import-ttrpg')) {
        return jsonResponse({ error: 'TTRPG directory unreadable' }, 500);
      }
      return jsonResponse({}, init ? 200 : 200);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ThemeProvider>
        <AuthGate>
          <SettingsView />
        </AuthGate>
      </ThemeProvider>,
    );

    await screen.findByText('Status: Enabled');

    // Toggle Disable 2FA to backup code mode and submit
    const backupToggles = screen.getAllByRole('button', { name: 'Use backup code' });
    fireEvent.click(backupToggles[1]);
    fireEvent.change(screen.getAllByPlaceholderText('Current password')[0], {
      target: { value: 'Pass1234!' },
    });
    fireEvent.change(screen.getByPlaceholderText('Backup code (XXXX-XXXX)'), { target: { value: 'WXYZ-9876' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable 2FA' }));

    await screen.findByText('Two-factor authentication disabled.');
    const disableCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/api/v1/auth/totp/disable'));
    expect(JSON.parse(String(disableCall?.[1]?.body))).toEqual({
      password: 'Pass1234!',
      backupCode: 'WXYZ-9876',
    });

    // Rotate 2FA Secret sends currentPassword + totpCode
    fireEvent.change(screen.getByPlaceholderText('Current password for rotation'), {
      target: { value: 'Pass1234!' },
    });
    fireEvent.change(screen.getByPlaceholderText('Current 6-digit TOTP code'), {
      target: { value: '654321' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rotate 2FA Secret' }));

    await screen.findByText('NEWROTATEDSECRET');
    const rotateCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/api/v1/auth/totp/enroll'));
    expect(JSON.parse(String(rotateCall?.[1]?.body))).toEqual({
      currentPassword: 'Pass1234!',
      totpCode: '654321',
    });

    // Vault sync & TTRPG import errors render alert banners cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Vault & Sync' }));
    await screen.findByText('/home/prime/Adstratica/vault');
    fireEvent.click(screen.getByRole('button', { name: 'Sync Vault Now' }));
    await screen.findByText('Disk full during sync');

    fireEvent.click(screen.getByRole('button', { name: 'Import ~/TTRPG' }));
    await screen.findByText('TTRPG directory unreadable');
  });

  it('vaultApi encodes path segments with encodeURIComponent and subscribeSse parses chunked events', async () => {
    setAuthToken('ads_client_token_0000000000000000000000000000000000');
    const encoder = new TextEncoder();
    const sseChunks = [
      'event: transcript\ndata: {"text":"hel',
      'lo"}\n\nevent: cues\ndata: line1\ndata: line2\n\n',
    ];
    let chunkIndex = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/vault/notes/')) {
        return jsonResponse({ id: 1, relPath: 'notes/a#b?c.md' });
      }
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunkIndex < sseChunks.length) {
            controller.enqueue(encoder.encode(sseChunks[chunkIndex]));
            chunkIndex += 1;
          } else {
            controller.close();
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await vaultApi.getNote('notes/a#b?c.md');
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/v1/vault/notes/notes/a%23b%3Fc.md');

    const events: Array<{ event: string; data: string }> = [];
    const sub = subscribeSse('/api/v1/copilot/sessions/1/events', {
      onEvent: (ev) => events.push(ev),
    });

    await waitFor(() => {
      expect(events).toHaveLength(2);
    });
    sub.abort();

    expect(events[0]).toEqual({ event: 'transcript', data: '{"text":"hello"}' });
    expect(events[1]).toEqual({ event: 'cues', data: 'line1\nline2' });
  });

  it('App routes hash deep links with ?query parameters cleanly while preserving query params for subviews (ADV-01)', async () => {
    setAuthToken('ads_hash_route_token_000000000000000000000000000000');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/auth/status')) {
          return jsonResponse({ initialized: true, totpEnabled: false });
        }
        if (url.endsWith('/api/v1/auth/me')) {
          return jsonResponse({
            id: 'u1',
            username: 'prime',
            displayName: 'Prime',
            totpEnabled: false,
            createdAtMs: Date.now(),
            vaultDir: '/home/prime/Adstratica/vault',
          });
        }
        if (url.includes('/api/v1/copilot/profiles')) {
          return jsonResponse({ profiles: [] });
        }
        if (url.includes('/api/v1/copilot/config')) {
          return jsonResponse({
            daemonUrl: 'http://127.0.0.1:8765',
            tokenPath: '/tmp/token',
            whisperUrl: null,
            agyBin: null,
            hasToken: false,
          });
        }
        if (url.includes('/api/v1/calendar/')) {
          return jsonResponse({
            activities: [],
            daysOff: [],
            tasks: [],
            chores: [],
            days: {},
            financeDeadlines: [],
            didFrontHistory: [],
          });
        }
        return jsonResponse({
          layers: [],
          nodes: [],
          edges: [],
          links: [],
          drawings: [],
          zNotes: [],
          notes: [],
          canvases: [],
          sessions: [],
        });
      }),
    );

    window.location.hash = '#/settings?tab=copilot';
    const firstRender = render(<App />);
    await screen.findByRole('heading', { name: 'Settings' });
    expect(window.location.hash).toBe('#/settings?tab=copilot');
    firstRender.unmount();

    window.location.hash = '#/calendar?date=2026-12-01';
    const secondRender = render(<App />);
    await screen.findByRole('heading', { name: 'Calendar' });
    expect(window.location.hash).toBe('#/calendar?date=2026-12-01');
    secondRender.unmount();
  });

  it('SettingsView Updates tab renders full-stack versions, channel selector, check/apply workflow, and AppLayout renders header update badge', async () => {
    setAuthToken('ads_updates_ui_token_00000000000000000000000000000000');
    let serverApplied = false;

    const mockStatus = (updateAvailable: boolean) => ({
      currentVersions: {
        server: updateAvailable ? '0.1.0' : '0.2.0',
        web: '0.1.0',
        copilot: '0.1.0',
        copilotReachable: true,
        desktop: '0.1.0',
        android: '0.1.0',
        androidVersionCode: 1,
        firefoxExtension: '0.1.0',
      },
      channel: 'stable',
      upstreamUrl: 'local://releases',
      publicKeyBase64: 'uabfPg/yk9tIuaQqsZT6l8oDs0T3I31N0hBzpqlu9vw=',
      publicKeyFingerprint: '9f8e7d6c5b4a3210',
      autoCheckEnabled: true,
      lastCheckedAtMs: 1765800000000,
      updateAvailable,
      latestVersion: '0.2.0',
      releaseNotes: '### v0.2.0\n- Signed full-stack OTA',
      latestRelease: {
        schemaVersion: 1,
        version: '0.2.0',
        channel: 'stable',
        publishedAt: '2026-12-15T00:00:00Z',
        releaseNotes: '### v0.2.0\n- Signed full-stack OTA',
        minNativeAndroidVersionCode: 1,
        nativeAndroidVersionCode: 2,
        manifestSignature: 'valid_ed25519_sig_b64',
        artifacts: {
          server: {
            target: 'server',
            version: '0.2.0',
            filename: 'adstratica-server-0.2.0.tar.gz',
            url: '/api/v1/updates/artifacts/server/adstratica-server-0.2.0.tar.gz',
            sha256: 'a'.repeat(64),
            sizeBytes: 4096,
            ed25519Signature: 'b'.repeat(88),
          },
        },
      },
      availableTargets: {
        server: {
          target: 'server',
          currentVersion: updateAvailable ? '0.1.0' : '0.2.0',
          latestVersion: '0.2.0',
          updateAvailable,
          artifact: {
            target: 'server',
            version: '0.2.0',
            filename: 'adstratica-server-0.2.0.tar.gz',
            url: '/api/v1/updates/artifacts/server/adstratica-server-0.2.0.tar.gz',
            sha256: 'a'.repeat(64),
            sizeBytes: 4096,
            ed25519Signature: 'b'.repeat(88),
          },
        },
      },
      feedToken: 'ufeed_1800000000000.testmac',
      feedTokenExpiresAtMs: 1800000000000,
      feedUrls: {
        tauri: 'http://127.0.0.1:3000/api/v1/updates/feeds/tauri/{{target}}/{{arch}}/{{current_version}}?token=ufeed',
        tauriStatic: 'http://127.0.0.1:3000/api/v1/updates/feeds/tauri?token=ufeed',
        android: 'http://127.0.0.1:3000/api/v1/updates/feeds/android?token=ufeed',
        firefox: 'http://127.0.0.1:3000/api/v1/updates/feeds/firefox/updates.json?token=ufeed',
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/status')) {
        return jsonResponse({ initialized: true, totpEnabled: false });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse({
          id: 'u1',
          username: 'prime',
          displayName: 'Prime',
          totpEnabled: false,
          createdAtMs: Date.now(),
          vaultDir: '/home/prime/Adstratica/vault',
        });
      }
      if (url.endsWith('/api/v1/updates/status') || url.endsWith('/api/v1/updates/check')) {
        return jsonResponse(mockStatus(!serverApplied));
      }
      if (url.includes('/api/v1/updates/history')) {
        return jsonResponse({
          history: [
            {
              id: 'upd_1',
              action: serverApplied ? 'apply' : 'check',
              target: 'server',
              channel: 'stable',
              fromVersion: '0.1.0',
              toVersion: '0.2.0',
              status: 'succeeded',
              backupPath: serverApplied ? '/data/backups/pre-v0.2.0.db' : null,
              artifactSha256: 'a'.repeat(64),
              details: serverApplied ? 'Deployed v0.2.0 cleanly' : 'Verified signed release v0.2.0',
              createdAtMs: 1765800000000,
              completedAtMs: 1765800001000,
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/updates/server/apply')) {
        serverApplied = true;
        return jsonResponse({
          ok: true,
          status: 'succeeded',
          fromVersion: '0.1.0',
          toVersion: '0.2.0',
          backupPath: '/data/backups/pre-v0.2.0.db',
          rolledBack: false,
          historyEntry: {
            id: 'upd_2',
            action: 'apply',
            target: 'server',
            channel: 'stable',
            fromVersion: '0.1.0',
            toVersion: '0.2.0',
            status: 'succeeded',
            backupPath: '/data/backups/pre-v0.2.0.db',
            artifactSha256: 'a'.repeat(64),
            details: 'Deployed v0.2.0 cleanly',
            createdAtMs: 1765800002000,
            completedAtMs: 1765800003000,
          },
        });
      }
      return jsonResponse({
        layers: [],
        nodes: [],
        edges: [],
        links: [],
        drawings: [],
        zNotes: [],
        notes: [],
        canvases: [],
        sessions: [],
        profiles: [],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // Subtle header update badge appears and navigates to Settings -> Updates tab on click
    const badge = await screen.findByTestId('header-update-badge');
    expect(badge).toHaveTextContent('Update v0.2.0');
    fireEvent.click(badge);

    await screen.findByTestId('settings-updates-panel');
    expect(screen.getByTestId('version-server')).toHaveTextContent('v0.1.0');
    expect(screen.getByTestId('version-copilot')).toHaveTextContent('v0.1.0');
    expect(screen.getByTestId('updates-release-notes')).toHaveTextContent('Signed full-stack OTA');

    // Apply button stays disabled until explicit backup confirmation checkbox is ticked
    const applyBtn = screen.getByTestId('updates-apply-server-btn');
    expect(applyBtn).toBeDisabled();
    fireEvent.click(screen.getByTestId('updates-confirm-backup-checkbox'));
    expect(applyBtn).not.toBeDisabled();

    fireEvent.click(applyBtn);
    await waitFor(() => {
      expect(screen.getByTestId('version-server')).toHaveTextContent('v0.2.0');
    });
    expect(screen.queryByTestId('header-update-badge')).not.toBeInTheDocument();
  });
});
