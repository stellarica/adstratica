import { Settings, X } from 'lucide-react';
import { MODULE_MANIFESTS } from '../modules/registry';
import { useAuth } from './AuthGate';

interface SidebarProps {
  currentRoute: string;
  onNavigate: (route: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  currentRoute,
  onNavigate,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const { user } = useAuth();

  const navContent = (
    <div
      className="flex h-full w-60 flex-col border-r"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        paddingTop: 'env(safe-area-inset-top)',
        paddingLeft: 'env(safe-area-inset-left)',
      }}
    >
      <div
        className="flex h-14 items-center justify-between border-b px-4"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span className="text-base font-bold tracking-tight">Adstratica</span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="rounded-lg p-1 lg:hidden"
          style={{ color: 'var(--text-muted)' }}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Main navigation">
        {MODULE_MANIFESTS.map((mod) => {
          const Icon = mod.icon;
          const active = currentRoute === mod.route;
          return (
            <button
              key={mod.id}
              type="button"
              data-testid={`nav-item-${mod.id}`}
              onClick={() => {
                onNavigate(mod.route);
                onCloseMobile();
              }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent)' : 'transparent',
                color: active ? '#ffffff' : 'var(--text-primary)',
              }}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{mod.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t p-3 space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <button
          type="button"
          data-testid="nav-item-settings"
          onClick={() => {
            onNavigate('/settings');
            onCloseMobile();
          }}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors"
          style={{
            backgroundColor: currentRoute === '/settings' ? 'var(--accent)' : 'transparent',
            color: currentRoute === '/settings' ? '#ffffff' : 'var(--text-primary)',
          }}
        >
          <Settings className="h-4 w-4 shrink-0" />
          <span>Settings</span>
        </button>
        <div className="px-3 py-1 text-xs truncate" style={{ color: 'var(--text-muted)' }}>
          Signed in as <strong style={{ color: 'var(--text-primary)' }}>{user.displayName}</strong>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full">{navContent}</aside>
        </div>
      )}
    </>
  );
}
