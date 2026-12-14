import { useState } from 'react';
import { FileText, Folder, Layers, Plus, Trash2, X } from 'lucide-react';
import type { MindspaceLayer, VaultNoteSummary } from '@adstratica/shared';

export interface LayerTreeSidebarProps {
  layers: MindspaceLayer[];
  activeLayerId: string;
  vaultNotes: VaultNoteSummary[];
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onSelectLayer: (layerId: string) => void;
  onCreateLayer: (name: string, parentLayerId: string | null, folderPath: string) => void;
  onDeleteLayer?: (layerId: string) => void;
  onOpenVaultNote: (note: VaultNoteSummary) => void;
  onAddVaultNoteToLayer?: (note: VaultNoteSummary) => void;
}

export function LayerTreeSidebar({
  layers,
  activeLayerId,
  vaultNotes,
  mobileOpen = false,
  onCloseMobile,
  onSelectLayer,
  onCreateLayer,
  onDeleteLayer,
  onOpenVaultNote,
  onAddVaultNoteToLayer,
}: LayerTreeSidebarProps) {
  const [newName, setNewName] = useState('');
  const [newFolder, setNewFolder] = useState('');
  const [nestUnderActive, setNestUnderActive] = useState(true);

  const byParent = new Map<string | null, MindspaceLayer[]>();
  for (const layer of layers) {
    const p = layer.parentLayerId ?? null;
    const list = byParent.get(p) ?? [];
    list.push(layer);
    byParent.set(p, list);
  }

  const renderTree = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    return children.map((layer) => (
      <div key={layer.id}>
        <div
          style={{
            paddingLeft: `${8 + depth * 14}px`,
            backgroundColor:
              layer.id === activeLayerId ? 'var(--bg-elevated)' : 'transparent',
            color: layer.id === activeLayerId ? 'var(--accent)' : 'var(--text-primary)',
          }}
          className="group flex w-full items-center gap-1 rounded pr-1 py-1 text-left text-xs transition hover:opacity-90"
        >
          <button
            type="button"
            onClick={() => {
              onSelectLayer(layer.id);
              onCloseMobile?.();
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            <Layers className="h-3 w-3 shrink-0" />
            <span className="truncate font-medium">{layer.name}</span>
            {layer.folderPath && (
              <span className="ml-auto truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {layer.folderPath}
              </span>
            )}
          </button>
          {onDeleteLayer && layers.length > 1 && (
            <button
              type="button"
              title={`Delete layer ${layer.name}`}
              aria-label={`Delete layer ${layer.name}`}
              onClick={() => onDeleteLayer(layer.id)}
              className="rounded p-0.5 opacity-60 hover:opacity-100"
              style={{ color: 'var(--danger)' }}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
        {renderTree(layer.id, depth + 1)}
      </div>
    ));
  };

  const sidebarBody = (
    <aside
      aria-label="Mind Space layers and vault explorer"
      className="mindspace-no-print flex h-full w-60 shrink-0 flex-col border-r overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="border-b p-3 space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between text-xs font-semibold">
          <span>Layers</span>
          {onCloseMobile && (
            <button
              type="button"
              aria-label="Close layers drawer"
              onClick={onCloseMobile}
              className="rounded p-0.5 md:hidden"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="space-y-1.5">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New layer name..."
            className="w-full rounded border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="text"
            value={newFolder}
            onChange={(e) => setNewFolder(e.target.value)}
            placeholder="Folder (optional)..."
            className="w-full rounded border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <label className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <input
              type="checkbox"
              checked={nestUnderActive}
              onChange={(e) => setNestUnderActive(e.target.checked)}
            />
            Nest inside active layer
          </label>
          <button
            type="button"
            onClick={() => {
              const trimmed = newName.trim();
              if (!trimmed) return;
              onCreateLayer(trimmed, nestUnderActive ? activeLayerId || null : null, newFolder.trim());
              setNewName('');
              setNewFolder('');
            }}
            className="flex w-full items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Layer
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        <div className="space-y-0.5">{renderTree(null, 0)}</div>

        <div className="border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="mb-1 flex items-center gap-1 px-2 text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            <Folder className="h-3 w-3" />
            <span>Vault Notes ({vaultNotes.length})</span>
          </div>
          <div className="space-y-0.5">
            {vaultNotes.slice(0, 40).map((note) => (
              <div key={note.relPath} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onOpenVaultNote(note);
                    onCloseMobile?.();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] hover:opacity-85"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <FileText className="h-3 w-3 shrink-0 opacity-70" />
                  <span className="truncate">{note.title || note.relPath}</span>
                </button>
                {onAddVaultNoteToLayer && (
                  <button
                    type="button"
                    title={`Pin ${note.title || note.relPath} to canvas`}
                    aria-label={`Pin ${note.title || note.relPath} to canvas`}
                    onClick={() => {
                      onAddVaultNoteToLayer(note);
                      onCloseMobile?.();
                    }}
                    className="rounded p-0.5 opacity-70 hover:opacity-100"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:flex h-full">{sidebarBody}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-50 h-full">{sidebarBody}</div>
        </div>
      )}
    </>
  );
}
