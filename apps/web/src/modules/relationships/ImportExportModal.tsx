import { useState } from 'react';
import { Download, Upload, X } from 'lucide-react';
import type { RelImportReport } from '@adstratica/shared';
import { relationshipsApi } from './api';

export interface ImportExportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void>;
}

export function ImportExportModal({ open, onClose, onImported }: ImportExportModalProps) {
  const [rawJson, setRawJson] = useState('');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleExport = async (format: 'adstratica' | 'polycules') => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const data = await relationshipsApi.exportJson(format);
      const serialized = JSON.stringify(data, null, 2);
      setRawJson(serialized);
      setStatus(
        format === 'polycules'
          ? 'Exported polycul.es / deniz-blue/polycules-compatible JSON.'
          : 'Exported full Adstratica Relationships JSON.',
      );
      if (typeof window !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([serialized], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download =
          format === 'polycules'
            ? 'adstratica-polycule.json'
            : 'adstratica-relationships.json';
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      const report: RelImportReport = await relationshipsApi.importJson(parsed, replaceExisting);
      setStatus(
        `Imported (${report.format}): ${report.entitiesImported} entities, ${report.membersImported} members, ${report.edgesImported} edges, ${report.groupsImported} groups.`,
      );
      await onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="relationships-import-export-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div
        className="w-full max-w-2xl rounded-xl border p-4 space-y-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Import / Export Relationships &amp; Polycules JSON</h3>
          <button type="button" onClick={onClose} aria-label="Close import export modal">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExport('adstratica')}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Export Adstratica JSON
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExport('polycules')}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Export polycul.es / polycules JSON
          </button>
        </div>

        <textarea
          rows={10}
          value={rawJson}
          onChange={(e) => setRawJson(e.target.value)}
          placeholder='Paste Adstratica JSON or polycul.es / deniz-blue/polycules JSON ({ "nodes": [...], "links": [...] })...'
          className="w-full rounded-lg border p-2.5 font-mono text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            <input
              type="checkbox"
              checked={replaceExisting}
              onChange={(e) => setReplaceExisting(e.target.checked)}
            />
            Replace existing relationship graph
          </label>

          <button
            type="button"
            disabled={busy || !rawJson.trim()}
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </button>
        </div>

        {status && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {status}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
