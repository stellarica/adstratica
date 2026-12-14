import { useEffect, useState, type ReactNode } from 'react';
import { LogOut, Menu, PanelRight, Search } from 'lucide-react';
import { MODULE_MANIFESTS } from '../modules/registry';
import { useAuth } from './AuthGate';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';

interface AppLayoutProps {
  currentRoute: string;
  pageTitle: string;
  onNavigate: (route: string) => void;
  children: ReactNode;
}

export function AppLayout({
  currentRoute,
  pageTitle,
  onNavigate,
  children,
}: AppLayoutProps) {
  const { logout } = useAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);

  const sidebarWidgets = MODULE_MANIFESTS.filter(
    (m) => Boolean(m.sidebarWidget) && !(currentRoute === '/copilot' && m.id === 'copilot'),
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    const onToggleCopilot = () => {
      setRightDrawerOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('adstratica:toggle-copilot-sidebar', onToggleCopilot);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('adstratica:toggle-copilot-sidebar', onToggleCopilot);
    };
  }, []);

  return (
    <div data-testid="app-shell" className="flex h-screen overflow-hidden">
      <Sidebar
        currentRoute={currentRoute}
        onNavigate={onNavigate}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex h-14 shrink-0 items-center justify-between border-b px-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            paddingTop: 'env(safe-area-inset-top)',
          }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-1.5 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="text-base font-semibold">{pageTitle}</h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="command-palette-trigger"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search / Commands</span>
              <kbd className="rounded px-1 text-[10px]">Ctrl+K</kbd>
            </button>

            {sidebarWidgets.length > 0 && (
              <button
                type="button"
                onClick={() => setRightDrawerOpen((v) => !v)}
                aria-label="Toggle Copilot sidebar"
                className="rounded-lg border p-1.5"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <PanelRight className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void logout()}
              aria-label="Sign out"
              className="rounded-lg border p-1.5"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <main className="flex-1 overflow-y-auto p-4 sm:p-6">{children}</main>

          {rightDrawerOpen && sidebarWidgets.length > 0 && (
            <aside
              className="w-72 shrink-0 overflow-y-auto border-l p-4 space-y-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {sidebarWidgets.map((mod) => {
                const Widget = mod.sidebarWidget!;
                return <Widget key={mod.id} />;
              })}
            </aside>
          )}
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={onNavigate}
      />
    </div>
  );
}
