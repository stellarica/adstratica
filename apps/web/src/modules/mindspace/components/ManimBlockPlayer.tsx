import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  Film,
  Loader2,
  Play,
  Save,
  ShieldCheck,
  Square,
  Terminal,
} from 'lucide-react';
import type {
  ManimArtifact,
  ManimJob,
  ManimOutputFormat,
  ManimQuality,
  ManimStatusResponse,
} from '@adstratica/shared';
import { computeSha256Hex, mindspaceApi } from '../api';

export const DEFAULT_MANIM_TEMPLATE = `from manim import *

class CircleToSquare(Scene):
    def construct(self):
        circle = Circle(color=BLUE, fill_opacity=0.4)
        square = Square(color=PURPLE, fill_opacity=0.4)
        self.play(Create(circle))
        self.play(Transform(circle, square))
        self.wait(0.5)
`;

export function detectClientManimSceneName(code: string): string {
  const lines = code.split(/\r?\n/);
  let fallback = '';
  for (const line of lines) {
    const clean = line.replace(/#.*$/, '');
    const m = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]+)\)\s*:/.exec(clean);
    if (!m) continue;
    const name = m[1]!;
    const bases = m[2]!.split(',').map((b) => b.trim());
    if (bases.some((b) => (b.split('.').pop() ?? '').endsWith('Scene'))) {
      return name;
    }
    if (!fallback) fallback = name;
  }
  return fallback;
}

export interface ManimBlockPlayerProps {
  blockId: string;
  code: string;
  initialQuality?: ManimQuality;
  initialFormat?: ManimOutputFormat;
  initialSceneName?: string;
  initialCacheKey?: string | null;
  compact?: boolean;
  defaultShowCode?: boolean;
  onSaveCode?: (nextCode: string) => Promise<void> | void;
  onArtifactRendered?: (artifact: ManimArtifact) => Promise<void> | void;
}

export function ManimBlockPlayer({
  blockId,
  code,
  initialQuality = 'ql',
  initialFormat = 'mp4',
  initialSceneName,
  initialCacheKey = null,
  compact = false,
  defaultShowCode = false,
  onSaveCode,
  onArtifactRendered,
}: ManimBlockPlayerProps) {
  const [draftCode, setDraftCode] = useState(code);
  const [showCode, setShowCode] = useState(defaultShowCode);
  const [quality, setQuality] = useState<ManimQuality>(initialQuality);
  const [format, setFormat] = useState<ManimOutputFormat>(initialFormat);
  const [sceneOverride, setSceneOverride] = useState<string>(initialSceneName ?? '');
  const [codeHash, setCodeHash] = useState<string>('');
  const [statusInfo, setStatusInfo] = useState<ManimStatusResponse | null>(null);

  const [job, setJob] = useState<ManimJob | null>(null);
  const [artifact, setArtifact] = useState<ManimArtifact | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [cancelling, setCancelling] = useState<boolean>(false);
  const [savingCode, setSavingCode] = useState<boolean>(false);

  const sseRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaBlobUrlRef = useRef<string | null>(null);
  const posterBlobUrlRef = useRef<string | null>(null);
  const activeCode = draftCode;
  const codeDirty = draftCode !== code;

  useEffect(() => {
    setDraftCode(code);
  }, [code]);

  useEffect(() => {
    let active = true;
    void computeSha256Hex(activeCode).then((h) => {
      if (active) setCodeHash(h);
    });
    return () => {
      active = false;
    };
  }, [activeCode]);

  useEffect(() => {
    let active = true;
    void mindspaceApi
      .getManimStatus()
      .then((st) => {
        if (active) setStatusInfo(st);
      })
      .catch(() => {
        // Non-fatal: user can still inspect code and attempt render
      });
    return () => {
      active = false;
    };
  }, []);

  const detectedScene = useMemo(() => detectClientManimSceneName(activeCode), [activeCode]);
  const effectiveSceneName = sceneOverride.trim() || detectedScene || 'Scene';

  const revokeMediaUrls = useCallback(() => {
    if (mediaBlobUrlRef.current) {
      URL.revokeObjectURL(mediaBlobUrlRef.current);
      mediaBlobUrlRef.current = null;
    }
    if (posterBlobUrlRef.current) {
      URL.revokeObjectURL(posterBlobUrlRef.current);
      posterBlobUrlRef.current = null;
    }
    setMediaUrl(null);
    setPosterUrl(null);
  }, []);

  const loadCachedBlobs = useCallback(
    async (cacheKey: string, loadPrimary: boolean) => {
      try {
        const posterPromise = mindspaceApi
          .fetchManimMediaBlob(cacheKey, 'poster')
          .then((b) => URL.createObjectURL(b))
          .catch(() => null);
        const mediaPromise = loadPrimary
          ? mindspaceApi.fetchManimMediaBlob(cacheKey, 'media').then((b) => URL.createObjectURL(b))
          : Promise.resolve(null);

        const [nextMedia, nextPoster] = await Promise.all([mediaPromise, posterPromise]);

        if (nextMedia) {
          if (mediaBlobUrlRef.current) URL.revokeObjectURL(mediaBlobUrlRef.current);
          mediaBlobUrlRef.current = nextMedia;
          setMediaUrl(nextMedia);
        }
        if (nextPoster) {
          if (posterBlobUrlRef.current) URL.revokeObjectURL(posterBlobUrlRef.current);
          posterBlobUrlRef.current = nextPoster;
          setPosterUrl(nextPoster);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load rendered Manim media');
      }
    },
    [],
  );

  // Load previously cached media/poster if cacheKey is already known (e.g. dedicated Manim canvas node)
  useEffect(() => {
    if (!initialCacheKey) return;
    void loadCachedBlobs(initialCacheKey, !compact);
  }, [initialCacheKey, compact, loadCachedBlobs]);

  const stopTrackingJob = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.abort();
      sseRef.current = null;
    }
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopTrackingJob();
      revokeMediaUrls();
    };
  }, [stopTrackingJob, revokeMediaUrls]);

  const handleJobTerminal = useCallback(
    (terminalJob: ManimJob) => {
      stopTrackingJob();
      setJob(terminalJob);
      setCancelling(false);
      if (terminalJob.status === 'completed' && terminalJob.artifact) {
        setArtifact(terminalJob.artifact);
        setError(null);
        void loadCachedBlobs(terminalJob.artifact.cacheKey, true);
        void onArtifactRendered?.(terminalJob.artifact);
      } else if (terminalJob.status === 'failed') {
        setError(terminalJob.error ?? 'Manim render failed');
        setShowLogs(true);
      } else if (terminalJob.status === 'cancelled') {
        setError('Render cancelled');
      }
    },
    [stopTrackingJob, loadCachedBlobs, onArtifactRendered],
  );

  const trackJob = useCallback(
    (jobId: string) => {
      stopTrackingJob();

      const applyJobUpdate = (nextJob: ManimJob) => {
        setJob(nextJob);
        if (
          nextJob.status === 'completed' ||
          nextJob.status === 'failed' ||
          nextJob.status === 'cancelled'
        ) {
          handleJobTerminal(nextJob);
        }
      };

      sseRef.current = mindspaceApi.subscribeManimJobEvents(jobId, {
        onEvent: ({ data }) => {
          try {
            const parsed = JSON.parse(data) as { job?: ManimJob };
            if (parsed.job) {
              applyJobUpdate(parsed.job);
            }
          } catch {
            // ignore malformed SSE frame
          }
        },
        onError: () => {
          // Fallback polling when SSE stream drops
          if (!pollTimerRef.current) {
            pollTimerRef.current = setInterval(() => {
              void mindspaceApi
                .getManimJob(jobId)
                .then(({ job: polled }) => applyJobUpdate(polled))
                .catch(() => {
                  stopTrackingJob();
                });
            }, 1_000);
          }
        },
      });
    },
    [stopTrackingJob, handleJobTerminal],
  );

  const handleApproveAndRender = async () => {
    setSubmitting(true);
    setError(null);
    setShowLogs(true);
    try {
      const digest = await computeSha256Hex(activeCode);
      setCodeHash(digest);
      const res = await mindspaceApi.renderManim({
        code: activeCode,
        sceneName: sceneOverride.trim() || undefined,
        quality,
        format,
        approved: true,
        codeHash: digest,
        blockId,
      });

      if (res.cached && res.artifact) {
        setArtifact(res.artifact);
        setJob(null);
        await loadCachedBlobs(res.artifact.cacheKey, true);
        await onArtifactRendered?.(res.artifact);
      } else if (res.jobId) {
        if (res.job) {
          setJob(res.job);
        }
        trackJob(res.jobId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Manim render');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!job?.jobId) return;
    setCancelling(true);
    try {
      const res = await mindspaceApi.cancelManimJob(job.jobId);
      handleJobTerminal(res.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel render');
      setCancelling(false);
    }
  };

  const handleSaveEditedCode = async () => {
    if (!onSaveCode) return;
    setSavingCode(true);
    try {
      await onSaveCode(draftCode);
    } finally {
      setSavingCode(false);
    }
  };

  const isActive = job?.status === 'queued' || job?.status === 'running';
  const activeFormat = artifact?.format ?? format;

  return (
    <div
      data-testid={`manim-block-${blockId}`}
      data-scene-name={effectiveSceneName}
      data-code-hash={codeHash}
      onClick={(e) => e.stopPropagation()}
      className="my-2 overflow-hidden rounded-lg border text-xs"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Film className="h-3.5 w-3.5 shrink-0 text-violet-400" />
          <span className="font-semibold text-violet-400">Manim CE</span>
          <span
            className="truncate rounded px-1.5 py-0.5 font-mono text-[10px]"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
          >
            {effectiveSceneName}
          </span>
          {codeHash && (
            <span
              className="hidden sm:inline font-mono text-[10px]"
              style={{ color: 'var(--text-muted)' }}
              title={`SHA-256: ${codeHash}`}
            >
              #{codeHash.slice(0, 8)}
            </span>
          )}
        </div>

        <div className="mindspace-no-print flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid={`manim-toggle-code-${blockId}`}
            onClick={() => setShowCode((v) => !v)}
            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] hover:opacity-90"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Code2 className="h-3 w-3" />
            {showCode ? 'Hide Code' : 'Code'}
          </button>

          {!compact && (
            <>
              <select
                aria-label="Manim quality"
                data-testid={`manim-quality-${blockId}`}
                value={quality}
                disabled={isActive}
                onChange={(e) => setQuality(e.target.value as ManimQuality)}
                className="rounded border px-1.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="ql">480p15 (ql)</option>
                <option value="qm">720p30 (qm)</option>
                <option value="qh">1080p60 (qh)</option>
              </select>

              <select
                aria-label="Manim format"
                data-testid={`manim-format-${blockId}`}
                value={format}
                disabled={isActive}
                onChange={(e) => setFormat(e.target.value as ManimOutputFormat)}
                className="rounded border px-1.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="mp4">MP4</option>
                <option value="gif">GIF</option>
              </select>
            </>
          )}

          {isActive ? (
            <button
              type="button"
              data-testid={`manim-cancel-${blockId}`}
              disabled={cancelling}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--danger)' }}
            >
              <Square className="h-3 w-3" />
              {cancelling ? 'Cancelling...' : 'Cancel'}
            </button>
          ) : (
            <button
              type="button"
              data-testid={`manim-render-${blockId}`}
              disabled={submitting || !codeHash}
              onClick={() => void handleApproveAndRender()}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              style={{ backgroundColor: '#7c3aed' }}
              title="Approve SHA-256 hash and render inside isolated bubblewrap sandbox"
            >
              {submitting ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              Approve &amp; Render
            </button>
          )}
        </div>
      </div>

      {/* Availability warning if venv/deps are missing */}
      {statusInfo && !statusInfo.available && (
        <div
          data-testid={`manim-unavailable-banner-${blockId}`}
          className="flex items-start gap-2 border-b px-3 py-2 text-[11px]"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'rgba(245, 158, 11, 0.1)',
            color: '#f59e0b',
          }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div>
            <strong>Manim sandbox unavailable</strong> (missing:{' '}
            {statusInfo.missingDeps.join(', ') || 'manim-venv'}). Run{' '}
            <code className="font-mono">scripts/setup-manim-venv.sh</code> to install isolated
            Manim CE.
          </div>
        </div>
      )}

      {/* Optional Code Editor */}
      {showCode && (
        <div
          className="space-y-2 border-b p-2.5"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            <div className="flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 text-emerald-400" />
              <span>Runs in offline bubblewrap sandbox with restrictive texmf.cnf &amp; prlimit</span>
            </div>
            <label className="inline-flex items-center gap-1">
              <span>Scene:</span>
              <input
                type="text"
                aria-label="Manim scene name"
                value={sceneOverride}
                onChange={(e) => setSceneOverride(e.target.value)}
                placeholder={detectedScene || 'Auto-detect'}
                className="w-32 rounded border px-1.5 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>
          </div>
          {onSaveCode ? (
            <>
              <textarea
                aria-label="Manim Python code"
                data-testid={`manim-code-editor-${blockId}`}
                rows={8}
                value={draftCode}
                onChange={(e) => setDraftCode(e.target.value)}
                className="w-full rounded border p-2 font-mono text-[11px] leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              {codeDirty && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid={`manim-save-code-${blockId}`}
                    disabled={savingCode}
                    onClick={() => void handleSaveEditedCode()}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    <Save className="h-3 w-3" />
                    {savingCode ? 'Saving...' : 'Save Code'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <pre
              className="max-h-60 overflow-auto rounded border p-2 font-mono text-[11px] leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <code className="language-python">{activeCode}</code>
            </pre>
          )}
        </div>
      )}

      {/* Progress Bar & Live Logs */}
      {isActive && job && (
        <div
          data-testid={`manim-progress-${blockId}`}
          className="space-y-1.5 border-b px-3 py-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
              {job.stage === 'queued'
                ? 'Queued for sandbox slot...'
                : job.stage === 'extracting_poster'
                  ? 'Extracting poster frame...'
                  : `Rendering ${job.sceneName} (${job.quality}/${job.format})...`}
            </span>
            <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {job.progress}%
            </span>
          </div>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.max(4, job.progress)}%`, backgroundColor: '#7c3aed' }}
            />
          </div>
        </div>
      )}

      {/* Rendered Video / GIF / Poster Preview */}
      {mediaUrl && !compact ? (
        <div className="bg-black/90 p-2">
          {activeFormat === 'gif' ? (
            <img
              data-testid={`manim-gif-player-${blockId}`}
              src={mediaUrl}
              alt={`Manim animation: ${effectiveSceneName}`}
              className="mx-auto max-h-80 w-full rounded object-contain"
            />
          ) : (
            <video
              data-testid={`manim-video-player-${blockId}`}
              src={mediaUrl}
              poster={posterUrl ?? undefined}
              controls
              loop
              playsInline
              className="mx-auto max-h-80 w-full rounded bg-black"
            />
          )}
        </div>
      ) : posterUrl ? (
        <div className="relative bg-black/85 p-1.5">
          <img
            data-testid={`manim-poster-${blockId}`}
            src={posterUrl}
            alt={`Manim snapshot: ${effectiveSceneName}`}
            className={`mx-auto w-full rounded object-contain ${compact ? 'max-h-32' : 'max-h-64'}`}
          />
        </div>
      ) : !isActive ? (
        <div
          className="flex items-center justify-between gap-2 px-3 py-2.5 text-[11px]"
          style={{ color: 'var(--text-muted)' }}
        >
          <span>Click &ldquo;Approve &amp; Render&rdquo; to execute this Manim scene in the sandbox.</span>
        </div>
      ) : null}

      {/* Error Display */}
      {error && (
        <div
          role="alert"
          data-testid={`manim-error-${blockId}`}
          className="border-t px-3 py-2 text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      {/* Logs Panel Toggle & Stream */}
      {job && (job.logs.length > 0 || job.stderr) && (
        <div className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-1 text-[10px] hover:opacity-90"
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="inline-flex items-center gap-1 font-mono">
              <Terminal className="h-3 w-3" />
              Render Log ({job.logs.length} lines)
            </span>
            <span>{showLogs ? 'Hide' : 'Show'}</span>
          </button>
          {showLogs && (
            <pre
              data-testid={`manim-logs-${blockId}`}
              className="max-h-40 overflow-auto border-t px-3 py-2 font-mono text-[10px] whitespace-pre-wrap break-words"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--text-muted)',
              }}
            >
              {job.logs.length > 0 ? job.logs.join('\n') : job.stderr}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
