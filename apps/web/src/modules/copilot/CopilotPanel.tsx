import { useMemo, useState, type FormEvent } from 'react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import {
  ChevronDown,
  ChevronRight,
  Mic,
  MicOff,
  Pin,
  PlusCircle,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type { CopilotAudioSource, CopilotLanguage } from '@adstratica/shared';
import { copilotActions, useCopilotStore } from './copilotStore';

interface CopilotPanelProps {
  compact?: boolean;
  ownsTestId?: boolean;
  onOpenMindspaceNote?: (notePath: string, layerId?: string | null) => void;
}

function renderMarkdownWithWikilinks(md: string): string {
  const withLinks = md.replace(/\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
    const target = inner.split('|')[0]?.trim() ?? inner;
    const label = inner.split('|')[1]?.trim() ?? target;
    return `[${label}](#/mindspace?note=${encodeURIComponent(target)})`;
  });
  const html = marked.parse(withLinks, { async: false }) as string;
  return DOMPurify.sanitize(html);
}

export function CopilotPanel({
  compact = false,
  ownsTestId = true,
  onOpenMindspaceNote,
}: CopilotPanelProps) {
  const store = useCopilotStore();
  const [askText, setAskText] = useState('');

  const notesHtml = useMemo(
    () => (store.notesMarkdown ? renderMarkdownWithWikilinks(store.notesMarkdown) : ''),
    [store.notesMarkdown],
  );
  const recapHtml = useMemo(
    () => (store.recapMarkdown ? renderMarkdownWithWikilinks(store.recapMarkdown) : ''),
    [store.recapMarkdown],
  );

  const sortedCues = useMemo(
    () => [...store.cues].sort((a, b) => Number(b.isPinned) - Number(a.isPinned)),
    [store.cues],
  );

  async function handleAskSubmit(e: FormEvent) {
    e.preventDefault();
    const q = askText.trim();
    if (!q) return;
    setAskText('');
    await copilotActions.ask(q);
  }

  return (
    <div
      data-testid={ownsTestId ? 'copilot-sidebar' : undefined}
      className={`space-y-4 ${compact ? 'text-xs' : 'text-sm'}`}
    >
      {store.error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
        >
          <span>{store.error}</span>
          <button
            type="button"
            onClick={() => copilotActions.clearError()}
            className="underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Profile, Language & Session Controls */}
      <div
        className="rounded-xl border p-3 space-y-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 block">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Profile
            </span>
            <select
              data-testid="copilot-profile-select"
              aria-label="Copilot Profile"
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
              data-testid="copilot-language-select"
              aria-label="Audio Language"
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
        </div>

        {!compact && (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Vault Note Path (marker-bounded)
              </span>
              <input
                type="text"
                placeholder="sessions/live-notes.md"
                value={store.targetNotePath}
                onChange={(e) => copilotActions.setField('targetNotePath', e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Audio Source
              </span>
              <select
                aria-label="Audio Source"
                value={store.audioSource}
                onChange={(e) =>
                  copilotActions.setField(
                    'audioSource',
                    e.target.value as CopilotAudioSource,
                  )
                }
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="client_stream">Client Mic Stream (WS/In-Memory)</option>
                <option value="pipewire_host">Host PipeWire Dual-Stream</option>
                <option value="file_upload">Audio File Upload (Batch)</option>
              </select>
            </label>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {!store.activeSession || store.activeSession.status !== 'active' ? (
            <button
              type="button"
              disabled={store.busyAction === 'start'}
              onClick={() => void copilotActions.startSession()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Start Session
            </button>
          ) : (
            <button
              type="button"
              disabled={store.busyAction === 'stop'}
              onClick={() => void copilotActions.stopSession()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--danger)' }}
            >
              <Square className="h-3.5 w-3.5" />
              Stop Session
            </button>
          )}

          {store.micState === 'streaming' ? (
            <button
              type="button"
              onClick={() => copilotActions.stopMic()}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              <MicOff className="h-3.5 w-3.5" />
              Stop Mic
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void copilotActions.startMic()}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Mic className="h-3.5 w-3.5" />
              Stream Mic
            </button>
          )}

          <button
            type="button"
            disabled={!store.activeSession || store.busyAction === 'flush'}
            onClick={() => void copilotActions.flushSession()}
            className="rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Flush Notes
          </button>

          {store.micState === 'streaming' && (
            <span className="text-[11px] font-mono" style={{ color: 'var(--success)' }}>
              LIVE RMS: {Math.round(store.micRms)}
            </span>
          )}
        </div>
      </div>

      {/* Mid-Session Ask Bar */}
      <form onSubmit={handleAskSubmit} className="flex gap-2">
        <input
          data-testid="copilot-ask-input"
          type="text"
          aria-label="Ask Copilot"
          placeholder="Ask Copilot mid-session..."
          value={askText}
          onChange={(e) => setAskText(e.target.value)}
          className="flex-1 rounded-lg border px-3 py-2 text-xs outline-none"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        />
        <button
          type="submit"
          aria-label="Send Ask"
          disabled={!askText.trim() || store.busyAction === 'ask'}
          className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          <Send className="h-3.5 w-3.5" />
          Ask
        </button>
      </form>

      {store.askHistory.length > 0 && (
        <div
          className="rounded-xl border p-3 space-y-2"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Ask Answers
          </h3>
          {store.askHistory.map((item) => (
            <div
              key={item.id}
              className="rounded-lg p-2 text-xs space-y-1"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div className="font-semibold">Q: {item.question}</div>
              <div>{item.answer}</div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible Live Transcript (always attached to DOM) */}
      <section
        data-testid="copilot-transcript-panel"
        aria-label="Live Transcript"
        className="rounded-xl border p-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <button
          type="button"
          aria-expanded={store.transcriptExpanded}
          onClick={() => copilotActions.setField('transcriptExpanded', !store.transcriptExpanded)}
          className="flex w-full items-center justify-between text-xs font-semibold"
        >
          <span>Live Transcript ({store.transcript.length})</span>
          {store.transcriptExpanded ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </button>
        {store.transcriptExpanded && (
          <div className="mt-2 max-h-48 overflow-y-auto space-y-1 text-xs">
            {store.transcript.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>
                Waiting for live audio stream... (zero raw audio persisted on server)
              </p>
            ) : (
              store.transcript.map((seg) => (
                <div key={seg.id} className="leading-relaxed">
                  <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                    [{seg.speaker}]
                  </span>{' '}
                  <span>{seg.text}</span>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Live Markdown / Wikilink Notes */}
      <section
        data-testid="copilot-notes-panel"
        aria-label="Live Notes"
        className="rounded-xl border p-3 space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
          Live Structured Notes
        </h3>
        {notesHtml ? (
          <div
            className="prose prose-sm max-w-none text-xs leading-relaxed"
            dangerouslySetInnerHTML={{ __html: notesHtml }}
          />
        ) : (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Structured notes appear here as audio is processed.
          </p>
        )}
      </section>

      {/* Recommendations / Cues */}
      <section
        data-testid="copilot-cues-panel"
        aria-label="Recommendations and Cues"
        className="rounded-xl border p-3 space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
          Recommendations & Cues ({sortedCues.length})
        </h3>
        {sortedCues.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            No active cues yet.
          </p>
        ) : (
          <div className="space-y-2">
            {sortedCues.map((cue) => (
              <div
                key={cue.id}
                data-testid={`copilot-cue-${cue.id}`}
                className="rounded-lg border p-2.5 text-xs space-y-1.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: cue.isPinned ? 'var(--accent)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold">{cue.title}</div>
                    <p className="mt-0.5">{cue.body || cue.text}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void copilotActions.togglePinCue(cue)}
                      className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <Pin className="h-3 w-3" />
                      {cue.isPinned ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copilotActions.dismissCue(cue)}
                      className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <Trash2 className="h-3 w-3" />
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Detected Entities + 1-Click Mind Space Creation */}
      <section
        data-testid="copilot-entities-panel"
        aria-label="Detected Entities"
        className="rounded-xl border p-3 space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
          Detected Entities ({store.entities.length})
        </h3>
        {store.entities.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Detected entities and concepts appear here with 1-click Mind Space creation.
          </p>
        ) : (
          <div className="space-y-2">
            {store.entities.map((ent) => (
              <div
                key={ent.id}
                data-testid={`copilot-entity-${ent.id}`}
                className="flex items-start justify-between gap-2 rounded-lg border p-2.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">{ent.name}</span>
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px]"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                    >
                      {ent.entityType}
                    </span>
                    {ent.linkedNotePath && (
                      <button
                        type="button"
                        onClick={() => onOpenMindspaceNote?.(ent.linkedNotePath!, store.layerId || null)}
                        className="rounded px-1.5 py-0.5 text-[10px] underline"
                        style={{ color: 'var(--success)' }}
                      >
                        Linked: {ent.linkedNotePath}
                      </button>
                    )}
                  </div>
                  {ent.summary && (
                    <p style={{ color: 'var(--text-muted)' }}>{ent.summary}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void copilotActions.createEntityNode(ent)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  <PlusCircle className="h-3 w-3" />
                  Create
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Session Recap (always attached to DOM) */}
      <section
        data-testid="copilot-recap-panel"
        aria-label="Session Recap"
        className="rounded-xl border p-3 space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Session Recap
          </h3>
          <button
            type="button"
            disabled={!store.activeSession || store.busyAction === 'recap'}
            onClick={() => void copilotActions.generateRecap()}
            className="rounded-lg border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Generate Recap
          </button>
        </div>
        {recapHtml ? (
          <div
            className="prose prose-sm max-w-none text-xs leading-relaxed"
            dangerouslySetInnerHTML={{ __html: recapHtml }}
          />
        ) : (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Generate a structured session recap when ready.
          </p>
        )}
      </section>
    </div>
  );
}
