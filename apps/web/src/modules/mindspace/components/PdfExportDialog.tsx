import { useEffect, useState } from 'react';
import { Download, Printer, X } from 'lucide-react';
import type { MindspaceLayer, PdfExportRequest } from '@adstratica/shared';

export interface PdfExportDialogProps {
  isOpen: boolean;
  layers: MindspaceLayer[];
  activeLayerId: string;
  selectedObjectIds: string[];
  globalNotesVisible: boolean;
  isExporting: boolean;
  error: string | null;
  onExportPdf: (req: PdfExportRequest) => void;
  onClose: () => void;
}

export function PdfExportDialog({
  isOpen,
  layers,
  activeLayerId,
  selectedObjectIds,
  globalNotesVisible,
  isExporting,
  error,
  onExportPdf,
  onClose,
}: PdfExportDialogProps) {
  const [scope, setScope] = useState<'selection' | 'layer' | 'multi-layer'>('layer');
  const [selectedLayerIds, setSelectedLayerIds] = useState<string[]>([activeLayerId]);
  const [includeLinkedFullFiles, setIncludeLinkedFullFiles] = useState(true);
  const [includeFloatingNotes, setIncludeFloatingNotes] = useState(globalNotesVisible);
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!activeLayerId) return;
    setSelectedLayerIds([activeLayerId]);
  }, [activeLayerId]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedLayerIds((prev) => (prev.length > 0 ? prev : [activeLayerId]));
    setIncludeFloatingNotes(globalNotesVisible);
  }, [isOpen, activeLayerId, globalNotesVisible]);

  if (!isOpen) return null;

  const isSelectionEmpty = scope === 'selection' && selectedObjectIds.length === 0;
  const isMultiEmpty = scope === 'multi-layer' && selectedLayerIds.length === 0;
  const isDisabled = isExporting || isSelectionEmpty || isMultiEmpty;

  const toggleLayer = (id: string) => {
    setSelectedLayerIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pdf-export-title"
        data-testid="mindspace-pdf-export-dialog"
        data-scope={scope}
        className="w-full max-w-lg rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 id="pdf-export-title" className="text-base font-semibold">
            Print &amp; PDF Export
          </h3>
          <button type="button" onClick={onClose} aria-label="Close export dialog">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div>
            <div className="mb-1.5 font-semibold">Export Scope</div>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="export-scope"
                  checked={scope === 'selection'}
                  onChange={() => setScope('selection')}
                />
                <span>Selection ({selectedObjectIds.length})</span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="export-scope"
                  checked={scope === 'layer'}
                  onChange={() => setScope('layer')}
                />
                <span>Current Layer</span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="export-scope"
                  checked={scope === 'multi-layer'}
                  onChange={() => setScope('multi-layer')}
                />
                <span>Multi-Layer</span>
              </label>
            </div>
          </div>

          {isSelectionEmpty && (
            <div className="rounded border px-2.5 py-1.5 text-[11px]" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>
              Select at least one canvas object before exporting a selection.
            </div>
          )}

          {scope === 'multi-layer' && (
            <div className="max-h-36 space-y-1 overflow-y-auto rounded border p-2" style={{ borderColor: 'var(--border-subtle)' }}>
              {layers.map((layer) => (
                <label key={layer.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selectedLayerIds.includes(layer.id)}
                    onChange={() => toggleLayer(layer.id)}
                  />
                  <span>{layer.name}</span>
                </label>
              ))}
            </div>
          )}

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeLinkedFullFiles}
              onChange={(e) => setIncludeLinkedFullFiles(e.target.checked)}
            />
            <span>Include Linked Full-File Expansions (visually linked)</span>
          </label>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeFloatingNotes}
              onChange={(e) => setIncludeFloatingNotes(e.target.checked)}
            />
            <span>Include Visible Floating Z-Notes</span>
          </label>

          <label className="block space-y-1">
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Document Title (optional)
            </span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Adstratica Mind Space Export"
              className="w-full rounded border px-2.5 py-1.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            />
          </label>

          {error && (
            <div role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
              {error}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              window.print();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Printer className="h-3.5 w-3.5" />
            Print View
          </button>
          <button
            type="button"
            disabled={isDisabled}
            onClick={() =>
              onExportPdf({
                mode: scope,
                layerId: activeLayerId,
                layerIds: scope === 'multi-layer' ? selectedLayerIds : [activeLayerId],
                objectIds: scope === 'selection' ? selectedObjectIds : undefined,
                includeLinkedFullFiles,
                includeLinkedExpansions: includeLinkedFullFiles,
                showNotes: includeFloatingNotes,
                globalNotesVisible: includeFloatingNotes,
                title: title.trim() || undefined,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Download className="h-3.5 w-3.5" />
            {isExporting ? 'Exporting...' : 'Export'}
          </button>
        </div>
      </div>
    </div>
  );
}
