import { useCallback, useEffect, useState } from 'react';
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

export function App() {
  const [route, setRoute] = useState<string>(() => readHashRoute());

  useEffect(() => {
    const onHashChange = () => setRoute(readHashRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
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
