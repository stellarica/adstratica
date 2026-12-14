import { useState } from 'react';
import { Download, FileJson, Upload } from 'lucide-react';
import type {
  SimplyPluralExportBundle,
  SimplyPluralImportReport,
} from '@adstratica/shared';
import { ApiClientError } from '../../api/client';

interface SimplyPluralPanelProps {
  busy: boolean;
  onImport: (bundle: unknown) => Promise<SimplyPluralImportReport>;
  onExport: () => Promise<SimplyPluralExportBundle>;
}

export function SimplyPluralPanel({
  busy,
  onImport,
  onExport,
}: SimplyPluralPanelProps) {
  const [jsonText, setJsonText] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [report, setReport] = useState<SimplyPluralImportReport | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      setJsonText(text);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setReport(null);

    if (!jsonText.trim()) {
      setErrorMsg('Paste or upload a Simply Plural JSON export bundle first.');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setErrorMsg('Invalid JSON syntax in Simply Plural payload.');
      return;
    }

    try {
      const result = await onImport(parsed);
      setReport(result);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Import failed');
      }
    }
  };

  const handleExport = async () => {
    setErrorMsg(null);
    try {
      const bundle = await onExport();
      const pretty = JSON.stringify(bundle, null, 2);
      setJsonText(pretty);
      if (typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([pretty], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `adstratica-simply-plural-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed');
    }
  };

  return (
    <section
      id="did-simply-plural-section"
      aria-label="Simply Plural JSON Import and Export"
      className="min-w-0 rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FileJson className="h-4 w-4" />
          <div>
            <h2 className="text-base font-semibold">Simply Plural JSON Import / Export</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Supports array or ID-map members, groups/buckets, customFields, customFronts, frontHistory/switches, notes, and polls.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleExport()}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <Download className="h-3.5 w-3.5" />
          Export Simply Plural JSON
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mt-3 rounded-lg border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          {errorMsg}
        </div>
      )}

      {report && (
        <div
          className="mt-3 rounded-lg border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--success)',
            color: 'var(--text-primary)',
          }}
        >
          Imported {report.importedMembers} members, {report.importedGroups} groups,{' '}
          {report.importedCustomFields} custom fields, {report.importedCustomFronts} custom fronts,{' '}
          {report.importedSwitches} switches, {report.importedJournals} notes, and{' '}
          {report.importedPolls} polls.
          {report.warnings.length > 0 && (
            <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Warnings: {report.warnings.join('; ')}
            </div>
          )}
        </div>
      )}

      <form onSubmit={(e) => void handleImport(e)} className="mt-3 space-y-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <Upload className="h-3.5 w-3.5" />
            <span>Load JSON File</span>
            <input
              type="file"
              accept=".json,application/json"
              aria-label="Upload Simply Plural JSON file"
              onChange={(e) => void handleFileChange(e)}
              className="sr-only"
            />
          </label>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Or paste JSON bundle below:
          </span>
        </div>

        <textarea
          rows={4}
          aria-label="Simply Plural JSON payload"
          placeholder='{"members": [...], "groups": [...], "frontHistory": [...]}'
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          className="w-full rounded-lg border p-2.5 font-mono text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Upload className="h-3.5 w-3.5" />
            Import Simply Plural JSON
          </button>
        </div>
      </form>
    </section>
  );
}
