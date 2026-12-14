import { useEffect, useState } from 'react';
import type { MindspaceLayer, VaultNoteSummary } from '@adstratica/shared';
import { vaultApi } from '../../api/client';
import { mindspaceApi } from '../mindspace/api';
import { copilotApi } from './api';
import { copilotActions, useCopilotStore } from './copilotStore';
import { CopilotPanel } from './CopilotPanel';

export function CopilotWorkspace() {
  const store = useCopilotStore();
  const [vaultNotes, setVaultNotes] = useState<VaultNoteSummary[]>([]);
  const [layers, setLayers] = useState<MindspaceLayer[]>([]);
  const [contextPreview, setContextPreview] = useState<string>('');

  useEffect(() => {
    void copilotActions.hydrate();
    let active = true;
    Promise.all([
      vaultApi.listNotes().catch(() => ({ notes: [] as VaultNoteSummary[] })),
      mindspaceApi.listLayers(false).catch(() => ({ layers: [] as MindspaceLayer[] })),
    ]).then(([notesRes, layersRes]) => {
      if (!active) return;
      setVaultNotes(notesRes.notes ?? []);
      setLayers(layersRes.layers ?? []);
    });
    return () => {
      active = false;
    };
  }, []);

  function toggleContextPath(relPath: string) {
    const next = store.contextPaths.includes(relPath)
      ? store.contextPaths.filter((p) => p !== relPath)
      : [...store.contextPaths, relPath];
    copilotActions.setField('contextPaths', next);
  }

  async function handlePreviewContext() {
    const res = await copilotApi.collectContext({
      contextPaths: store.contextPaths,
      contextLayerIds: store.layerId ? [store.layerId] : [],
      includeTtrpgContext: store.includeTtrpgContext,
    });
    setContextPreview(
      `Collected ${res.totalChars} chars from ${res.referencedPaths.length} sources${res.truncated ? ' (truncated to budget)' : ''}.`,
    );
  }

  function handleOpenMindspaceNote(_notePath: string, layerId?: string | null) {
    window.location.hash = layerId
      ? `#/mindspace?layerId=${encodeURIComponent(layerId)}`
      : '#/mindspace';
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
      {/* Left Context & Mind Space Targeting Column */}
      <aside
        className="rounded-xl border p-4 space-y-4 h-fit"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h2 className="text-sm font-semibold">Context & Mind Space Target</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            Select Mind Space layers & vault notes to feed the Copilot prompt budget.
          </p>
        </div>

        <label className="block space-y-1">
          <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Target Mind Space Layer
          </span>
          <select
            aria-label="Target Mind Space Layer"
            value={store.layerId}
            onChange={(e) => copilotActions.setField('layerId', e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">Default Layer</option>
            {layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={store.includeTtrpgContext}
            onChange={(e) => copilotActions.setField('includeTtrpgContext', e.target.checked)}
          />
          <span>Include ~/TTRPG context</span>
        </label>

        <div className="space-y-1.5">
          <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Context Vault Notes ({store.contextPaths.length} selected)
          </div>
          <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
            {vaultNotes.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                No vault notes indexed yet.
              </p>
            ) : (
              vaultNotes.slice(0, 40).map((note) => (
                <label
                  key={note.relPath}
                  className="flex items-center gap-2 rounded px-2 py-1 text-xs cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <input
                    type="checkbox"
                    checked={store.contextPaths.includes(note.relPath)}
                    onChange={() => toggleContextPath(note.relPath)}
                  />
                  <span className="truncate">{note.relPath}</span>
                </label>
              ))
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handlePreviewContext()}
          className="w-full rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          Collect Context Preview
        </button>
        {contextPreview && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {contextPreview}
          </p>
        )}
      </aside>

      {/* Main Live Copilot Workspace */}
      <div>
        <CopilotPanel ownsTestId={true} onOpenMindspaceNote={handleOpenMindspaceNote} />
      </div>
    </div>
  );
}
