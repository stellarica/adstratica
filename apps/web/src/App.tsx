import { useCallback, useEffect, useState } from 'react';
import { androidOtaUpdater } from './api/nativeUpdaters';
import { isCapacitorShell } from './api/tokenStorage';
import { PublicShareView } from './modules/publishing/PublicShareView';
import { MODULE_MANIFESTS } from './modules/registry';
import { AppLayout } from './shell/AppLayout';
import { AuthGate } from './shell/AuthGate';
import { SettingsView } from './shell/SettingsView';
import { ThemeProvider } from './shell/Theme';

function readHashRoute(): string {
  const raw = window.location.hash.replace(/^#/, '').trim();
  const pathOnly = (raw.split('?')[0] ?? '').trim();
  if (!pathOnly || pathOnly === '/') {
    return MODULE_MANIFESTS[0]?.route ?? '/mindspace';
  }
  return pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
}

function extractPublicShareSlug(route: string): string | null {
  const match = /^\/share\/([^/]+)\/?$/.exec(route);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

export function App() {
  const [route, setRoute] = useState<string>(() => readHashRoute());

  useEffect(() => {
    const onHashChange = () => setRoute(readHashRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (isCapacitorShell()) {
      void androidOtaUpdater.confirmBundleHealthy();
    }
  }, []);

  const navigate = useCallback((nextRoute: string) => {
    const normalized = nextRoute.startsWith('/') ? nextRoute : `/${nextRoute}`;
    window.location.hash = `#${normalized}`;
    const pathOnly = (normalized.split('?')[0] ?? '').trim();
    setRoute(
      !pathOnly || pathOnly === '/'
        ? (MODULE_MANIFESTS[0]?.route ?? '/mindspace')
        : pathOnly,
    );
  }, []);

  const publicShareSlug = extractPublicShareSlug(route);
  if (publicShareSlug) {
    return (
      <ThemeProvider>
        <PublicShareView slug={publicShareSlug} />
      </ThemeProvider>
    );
  }

  const activeModule = MODULE_MANIFESTS.find((m) => m.route === route) ?? MODULE_MANIFESTS[0];
  const isSettings = route === '/settings';
  const pageTitle = isSettings ? 'Settings' : (activeModule?.label ?? 'Adstratica');
  const ActiveComponent = activeModule?.component;

  return (
    <ThemeProvider>
      <AuthGate>
        <AppLayout currentRoute={route} pageTitle={pageTitle} onNavigate={navigate}>
          {isSettings ? <SettingsView /> : ActiveComponent ? <ActiveComponent /> : null}
        </AppLayout>
      </AuthGate>
    </ThemeProvider>
  );
}

export default App;
