import { useEffect, useMemo, useState } from 'react';
import { FileText, Search, X } from 'lucide-react';
import type { VaultSearchResult } from '@adstratica/shared';
import { vaultApi } from '../api/client';
import { MODULE_MANIFESTS } from '../modules/registry';
import { useAuth } from './AuthGate';
import { useTheme } from './Theme';

interface PaletteItem {
  id: string;
  label: string;
  group: string;
  keywords: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: string) => void;
}

export function CommandPalette({ open, onClose, onNavigate }: CommandPaletteProps) {
  const { setTheme } = useTheme();
  const { logout } = useAuth();
  const [query, setQuery] = useState('');
  const [vaultResults, setVaultResults] = useState<VaultSearchResult[]>([]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setVaultResults([]);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setVaultResults([]);
      return;
    }
    const timer = setTimeout(() => {
      vaultApi
        .search(trimmed)
        .then((res) => setVaultResults(res.results))
        .catch(() => setVaultResults([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [open, query]);

  const commands = useMemo<PaletteItem[]>(() => {
    const moduleItems: PaletteItem[] = MODULE_MANIFESTS.flatMap((mod) =>
      mod.commands.map((cmd) => ({
        id: cmd.id,
        label: cmd.label,
        group: mod.label,
        keywords: `${mod.label} ${cmd.label} ${(cmd.keywords ?? []).join(' ')}`.toLowerCase(),
        run: () => {
          cmd.action(onNavigate);
          onClose();
        },
      })),
    );

    const shellItems: PaletteItem[] = [
      {
        id: 'shell.settings',
        label: 'Open Settings',
        group: 'Shell',
        keywords: 'settings security totp vault appearance',
        run: () => {
          onNavigate('/settings');
          onClose();
        },
      },
      {
        id: 'shell.theme.dark',
        label: 'Theme: Dark',
        group: 'Appearance',
        keywords: 'theme dark',
        run: () => {
          setTheme('dark');
          onClose();
        },
      },
      {
        id: 'shell.theme.light',
        label: 'Theme: Light',
        group: 'Appearance',
        keywords: 'theme light',
        run: () => {
          setTheme('light');
          onClose();
        },
      },
      {
        id: 'shell.theme.midnight',
        label: 'Theme: Midnight',
        group: 'Appearance',
        keywords: 'theme midnight',
        run: () => {
          setTheme('midnight');
          onClose();
        },
      },
      {
        id: 'shell.vault.sync',
        label: 'Sync Vault Now',
        group: 'Vault',
        keywords: 'vault sync markdown canvas',
        run: () => {
          void vaultApi.sync();
          onClose();
        },
      },
      {
        id: 'shell.vault.ttrpg',
        label: 'Import ~/TTRPG into Vault',
        group: 'Vault',
        keywords: 'ttrpg import campaign context',
        run: () => {
          void vaultApi.importTtrpg();
          onClose();
        },
      },
      {
        id: 'shell.logout',
        label: 'Sign Out',
        group: 'Account',
        keywords: 'logout sign out lock',
        run: () => {
          void logout();
          onClose();
        },
      },
    ];

    return [...moduleItems, ...shellItems];
  }, [logout, onClose, onNavigate, setTheme]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.keywords.includes(q),
    );
  }, [commands, query]);

  if (!open) return null;

  return (
    <div
      data-testid="command-palette-dialog"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-20"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border shadow-2xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="flex items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            autoFocus
            type="text"
            placeholder="Type a command or search vault notes..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filteredCommands.length > 0) {
                e.preventDefault();
                filteredCommands[0].run();
              }
            }}
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded p-1"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2 space-y-1">
          {filteredCommands.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              onClick={cmd.run}
              className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:opacity-90"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <span>{cmd.label}</span>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {cmd.group}
              </span>
            </button>
          ))}

          {vaultResults.length > 0 && (
            <div className="pt-2">
              <div className="px-3 py-1 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                Vault Notes
              </div>
              {vaultResults.map((hit) => (
                <button
                  key={hit.relPath}
                  type="button"
                  onClick={() => {
                    onNavigate('/mindspace');
                    onClose();
                  }}
                  className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{hit.title}</div>
                    <div className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>
                      {hit.relPath}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {filteredCommands.length === 0 && vaultResults.length === 0 && (
            <div className="px-3 py-6 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
              No matching commands or notes
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
