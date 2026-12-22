import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { FileAudio, Upload, XCircle } from 'lucide-react';
import type {
  CopilotAudioJobProgress,
  CopilotLanguage,
  MindspaceLayer,
  VaultNoteSummary,
} from '@adstratica/shared';
import { vaultApi } from '../../api/client';
import { mindspaceApi } from '../mindspace/api';
import { copilotApi } from './api';
import { copilotActions, useCopilotStore } from './copilotStore';
import { CopilotPanel } from './CopilotPanel';

export const ACCEPTED_AUDIO_EXTENSIONS = '.mp3,.wav,.m4a,.ogg,.opus,.flac,.webm';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatUploadStageLabel(job: CopilotAudioJobProgress, uploadingAudio: boolean): string {
  if (uploadingAudio || job.jobId === 'uploading') {
    return 'Uploading audio stream...';
  }
  if (job.status === 'cancelled') {
    return 'Cancelled';
  }
  if (job.status === 'failed') {
    return job.error ? `Failed: ${job.error}` : 'Failed';
  }
  switch (job.stage) {
    case 'decoding':
      return 'Decoding & splitting audio (16 kHz mono WAV)...';
    case 'transcribing':
      return job.totalChunks > 0
        ? `Transcribing chunk ${job.chunkIndex} / ${job.totalChunks}...`
        : 'Transcribing audio...';
    case 'analyzing':
      return 'Analyzing transcript with Copilot profile...';
    case 'recapping':
      return 'Generating structured recap...';
    case 'done':
      return job.totalChunks > 0
        ? `Done (${job.totalChunks} chunk${job.totalChunks === 1 ? '' : 's'} processed)`
        : 'Done';
    default:
      return 'Processing audio...';
  }
}

export function CopilotWorkspace() {
  const store = useCopilotStore();
  const [vaultNotes, setVaultNotes] = useState<VaultNoteSummary[]>([]);
  const [layers, setLayers] = useState<MindspaceLayer[]>([]);
  const [contextPreview, setContextPreview] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  const contextFolders = useMemo(() => {
    const folders = new Set<string>(['ttrpg', 'ttrpg/context']);
    for (const note of vaultNotes) {
      const parts = note.relPath.split('/');
      if (parts.length > 1) {
        let prefix = '';
        for (let i = 0; i < parts.length - 1; i += 1) {
          prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]!;
          folders.add(prefix);
        }
      }
    }
    return Array.from(folders).sort((a, b) => a.localeCompare(b));
  }, [vaultNotes]);

  function toggleContextPath(relPath: string) {
    const next = store.contextPaths.includes(relPath)
      ? store.contextPaths.filter((p) => p !== relPath)
      : [...store.contextPaths, relPath];
    copilotActions.setField('contextPaths', next);
  }

  async function handlePreviewContext() {
    const res = await copilotApi.collectContext({
      contextFolder: store.contextFolder || undefined,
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

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (file) {
      setSelectedFile(file);
    }
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const dropped = e.dataTransfer?.files?.[0] ?? null;
    if (dropped) {
      setSelectedFile(dropped);
    }
  }

  async function handleStartUpload() {
    if (!selectedFile) return;
    await copilotActions.uploadAudioFile(selectedFile);
  }

  const isJobRunning =
    store.uploadingAudio || (store.uploadJob !== null && store.uploadJob.status === 'running');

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

      {/* Main Live & Batch Audio Copilot Workspace */}
      <div className="space-y-4">
        {/* Upload Audio Panel */}
        <section
          data-testid="copilot-upload-panel"
          aria-label="Upload Audio"
          className="rounded-xl border p-4 space-y-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileAudio className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              <h2 className="text-sm font-semibold">Upload Audio</h2>
            </div>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              MP3, WAV, M4A, OGG, OPUS, FLAC, WebM (up to 500 MiB · zero raw audio persisted)
            </span>
          </div>

          {/* Drag-and-Drop Zone + File Picker */}
          <div
            data-testid="copilot-upload-dropzone"
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className="flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-4 text-center cursor-pointer transition-colors"
            style={{
              borderColor: dragActive ? 'var(--accent)' : 'var(--border-subtle)',
              backgroundColor: 'var(--bg-elevated)',
            }}
          >
            <input
              ref={fileInputRef}
              data-testid="copilot-upload-file-input"
              aria-label="Audio File"
              type="file"
              accept={ACCEPTED_AUDIO_EXTENSIONS}
              onChange={handleFileInputChange}
              className="hidden"
            />
            <Upload className="h-5 w-5" style={{ color: 'var(--accent)' }} />
            {selectedFile ? (
              <div className="text-xs font-medium">
                <span data-testid="copilot-upload-selected-name">{selectedFile.name}</span>{' '}
                <span style={{ color: 'var(--text-muted)' }}>
                  ({formatFileSize(selectedFile.size)})
                </span>
              </div>
            ) : (
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Drag & drop an audio recording here, or click to browse ({ACCEPTED_AUDIO_EXTENSIONS})
              </div>
            )}
          </div>

          {/* Upload Options: Profile, Language, Target Note, Target Layer, Context Folder */}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Profile
              </span>
              <select
                data-testid="copilot-upload-profile-select"
                aria-label="Upload Profile"
                value={store.selectedProfileId}
                onChange={(e) => copilotActions.setField('selectedProfileId', e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {store.profiles.length === 0 ? (
                  <option value="ttrpg-session">TTRPG Session</option>
                ) : (
                  store.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Language
              </span>
              <select
                data-testid="copilot-upload-language-select"
                aria-label="Upload Language"
                value={store.language}
                onChange={(e) =>
                  copilotActions.setField('language', e.target.value as CopilotLanguage)
                }
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="auto">Auto (ES / EN)</option>
                <option value="es">Spanish (es)</option>
                <option value="en">English (en)</option>
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Context Folder
              </span>
              <select
                data-testid="copilot-upload-context-folder"
                aria-label="Context Folder"
                value={store.contextFolder}
                onChange={(e) => copilotActions.setField('contextFolder', e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">None (use selected notes)</option>
                {contextFolders.map((folder) => (
                  <option key={folder} value={folder}>
                    {folder}/
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block sm:col-span-1 lg:col-span-2">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Target Mind Space Note
              </span>
              <input
                data-testid="copilot-upload-target-note"
                aria-label="Upload Target Note"
                type="text"
                list="copilot-upload-vault-notes"
                placeholder="sessions/uploaded-notes.md"
                value={store.targetNotePath}
                onChange={(e) => copilotActions.setField('targetNotePath', e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <datalist id="copilot-upload-vault-notes">
                {vaultNotes.map((note) => (
                  <option key={note.relPath} value={note.relPath} />
                ))}
              </datalist>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Target Layer
              </span>
              <select
                data-testid="copilot-upload-layer-select"
                aria-label="Upload Target Layer"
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
          </div>

          {/* Action Buttons & Live Stage Progress Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="copilot-upload-submit-btn"
              disabled={!selectedFile || isJobRunning}
              onClick={() => void handleStartUpload()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Upload className="h-3.5 w-3.5" />
              Analyze Audio File
            </button>

            {isJobRunning && (
              <button
                type="button"
                data-testid="copilot-upload-cancel-btn"
                onClick={() => void copilotActions.cancelAudioUpload()}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                <XCircle className="h-3.5 w-3.5" />
                Cancel
              </button>
            )}
          </div>

          {store.uploadJob && (
            <div data-testid="copilot-upload-progress" className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span data-testid="copilot-upload-stage-label" className="font-medium">
                  {formatUploadStageLabel(store.uploadJob, store.uploadingAudio)}
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {store.uploadJob.stage.toUpperCase()} · {Math.round(store.uploadJob.percent)}%
                  {store.uploadJob.totalChunks > 0
                    ? ` (${store.uploadJob.chunkIndex}/${store.uploadJob.totalChunks})`
                    : ''}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Audio Analysis Progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(store.uploadJob.percent)}
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div
                  className="h-full transition-all duration-200"
                  style={{
                    width: `${Math.max(0, Math.min(100, store.uploadJob.percent))}%`,
                    backgroundColor:
                      store.uploadJob.status === 'failed' || store.uploadJob.status === 'cancelled'
                        ? 'var(--danger)'
                        : store.uploadJob.stage === 'done'
                          ? 'var(--success)'
                          : 'var(--accent)',
                  }}
                />
              </div>
            </div>
          )}
        </section>

        {/* Live Transcript, Notes, Cues, Entities & Recap View */}
        <CopilotPanel ownsTestId={true} onOpenMindspaceNote={handleOpenMindspaceNote} />
      </div>
    </div>
  );
}
