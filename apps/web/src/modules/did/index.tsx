import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import type { DidAlter, DidCoFrontState } from '@adstratica/shared';
import type { ModuleManifest } from '../types';
import { didApi } from './api';
import { DidPage } from './DidPage';

function DidSidebarWidget() {
  const [alters, setAlters] = useState<DidAlter[]>([]);
  const [front, setFront] = useState<DidCoFrontState | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([didApi.listAlters(), didApi.getFront()])
      .then(([a, f]) => {
        if (!active) return;
        setAlters(a);
        setFront(f);
      })
      .catch(() => {
        // Silently ignore widget fetch errors when unauthenticated/offline
      });
    return () => {
      active = false;
    };
  }, []);

  const alterMap = new Map(alters.map((a) => [a.id, a]));
  const activeIds = front?.activeMemberIds ?? [];

  return (
    <div
      className="rounded-lg border p-3 space-y-2"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold">Current Front</span>
        <a
          href="#/did"
          className="text-[11px] underline"
          style={{ color: 'var(--accent)' }}
        >
          Manage
        </a>
      </div>
      {activeIds.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          No active fronters
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {activeIds.map((id) => {
            const alter = alterMap.get(id);
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: alter?.color ?? 'var(--border-subtle)',
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: alter?.color ?? '#6366f1' }}
                />
                {alter?.name ?? id}
              </span>
            );
          })}
        </div>
      )}
      {front?.customStatus && (
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Status: {front.customStatus}
        </div>
      )}
    </div>
  );
}

export const didModule: ModuleManifest = {
  id: 'did',
  label: 'DID System',
  icon: Users,
  route: '/did',
  order: 4,
  component: DidPage,
  sidebarWidget: DidSidebarWidget,
  commands: [
    {
      id: 'did.open',
      label: 'Go to DID System Manager',
      keywords: ['alters', 'fronting', 'simply plural', 'journals'],
      action: (navigate) => navigate('/did'),
    },
    {
      id: 'did.front',
      label: 'Switch Co-Fronters (DID)',
      keywords: ['co-front', 'switch', 'alter'],
      action: (navigate) => navigate('/did'),
    },
    {
      id: 'did.journal',
      label: 'New DID Fronter Journal',
      keywords: ['journal', 'check-in', 'fronter'],
      action: (navigate) => navigate('/did'),
    },
    {
      id: 'did.import',
      label: 'Import / Export Simply Plural JSON',
      keywords: ['simply plural', 'import', 'export', 'backup'],
      action: (navigate) => navigate('/did'),
    },
  ],
};
