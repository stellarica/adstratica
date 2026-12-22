import { useSyncExternalStore } from 'react';
import type {
  CopilotAudioJobProgress,
  CopilotAudioJobStatus,
  CopilotAudioSource,
  CopilotAudioUploadResponse,
  CopilotAudioUploadStage,
  CopilotCue,
  CopilotEntity,
  CopilotLanguage,
  CopilotProfile,
  CopilotSession,
  CopilotTranscriptSegment,
} from '@adstratica/shared';
import { copilotApi } from './api';
import { ClientAudioStreamer, type MicStreamState } from './audioCapture';

export interface AskQaItem {
  id: string;
  question: string;
  answer: string;
  referencedPaths: string[];
  createdAtMs: number;
}

export interface CopilotStoreState {
  initialized: boolean;
  loading: boolean;
  error: string | null;
  profiles: CopilotProfile[];
  selectedProfileId: string;
  language: CopilotLanguage;
  audioSource: CopilotAudioSource;
  targetNotePath: string;
  layerId: string;
  contextFolder: string;
  contextPaths: string[];
  includeTtrpgContext: boolean;
  activeSession: CopilotSession | null;
  transcript: CopilotTranscriptSegment[];
  notesMarkdown: string;
  recapMarkdown: string;
  cues: CopilotCue[];
  entities: CopilotEntity[];
  askHistory: AskQaItem[];
  micState: MicStreamState;
  micRms: number;
  transcriptExpanded: boolean;
  busyAction: string | null;
  uploadingAudio: boolean;
  uploadJob: CopilotAudioJobProgress | null;
}

const initialState: CopilotStoreState = {
  initialized: false,
  loading: false,
  error: null,
  profiles: [],
  selectedProfileId: 'ttrpg-session',
  language: 'auto',
  audioSource: 'client_stream',
  targetNotePath: '',
  layerId: '',
  contextFolder: '',
  contextPaths: [],
  includeTtrpgContext: true,
  activeSession: null,
  transcript: [],
  notesMarkdown: '',
  recapMarkdown: '',
  cues: [],
  entities: [],
  askHistory: [],
  micState: 'idle',
  micRms: 0,
  transcriptExpanded: true,
  busyAction: null,
  uploadingAudio: false,
  uploadJob: null,
};

let state: CopilotStoreState = { ...initialState };
const listeners = new Set<() => void>();
let activeSse: AbortController | null = null;
let activeUploadAbort: AbortController | null = null;
let activeMic: ClientAudioStreamer | null = null;
let hydratingPromise: Promise<void> | null = null;

function setState(patch: Partial<CopilotStoreState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

function attachSse(sessionId: string): void {
  if (activeSse) {
    activeSse.abort();
    activeSse = null;
  }
  activeSse = copilotApi.subscribeSessionEvents(sessionId, {
    onEvent: ({ event, data }) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }

      if (event === 'status') {
        const status = parsed.status as CopilotSession['status'] | undefined;
        if (status && state.activeSession && state.activeSession.id === sessionId) {
          setState({
            activeSession: { ...state.activeSession, status },
          });
        }
      } else if (event === 'progress') {
        const stageRaw = String(parsed.stage ?? 'decoding');
        const stage: CopilotAudioUploadStage =
          stageRaw === 'decoding' ||
          stageRaw === 'transcribing' ||
          stageRaw === 'analyzing' ||
          stageRaw === 'recapping' ||
          stageRaw === 'done'
            ? stageRaw
            : 'decoding';
        const statusRaw = String(parsed.status ?? (stage === 'done' ? 'done' : 'running'));
        const status: CopilotAudioJobStatus =
          statusRaw === 'running' ||
          statusRaw === 'done' ||
          statusRaw === 'cancelled' ||
          statusRaw === 'failed'
            ? statusRaw
            : 'running';
        setState({
          uploadJob: {
            jobId: String(parsed.jobId ?? state.uploadJob?.jobId ?? ''),
            sessionId: String(parsed.sessionId ?? sessionId),
            stage,
            status,
            percent: Math.max(0, Math.min(100, Number(parsed.percent ?? 0))),
            chunkIndex: Math.max(0, Number(parsed.chunkIndex ?? 0)),
            totalChunks: Math.max(0, Number(parsed.totalChunks ?? 0)),
            filename:
              parsed.filename !== undefined ? String(parsed.filename) : state.uploadJob?.filename,
            durationSec:
              parsed.durationSec !== undefined
                ? Number(parsed.durationSec)
                : state.uploadJob?.durationSec,
            error: parsed.error !== undefined ? String(parsed.error) : state.uploadJob?.error,
          },
        });
      } else if (event === 'transcript') {
        const text = String(parsed.text ?? '').trim();
        if (text) {
          const speaker = text.includes('[Party]')
            ? 'Party'
            : /^\[\d{2}:\d{2}:\d{2}\]/.test(text)
              ? 'Audio'
              : 'Me';
          const seg: CopilotTranscriptSegment = {
            id: `sse_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            sessionId,
            speaker,
            text,
            language: state.language,
            timestampMs: Date.now(),
          };
          const exists = state.transcript.some((t) => t.text === text);
          if (!exists) {
            setState({ transcript: [...state.transcript, seg] });
          }
        }
      } else if (event === 'notes') {
        if (typeof parsed.markdown === 'string') {
          setState({ notesMarkdown: parsed.markdown });
        }
      } else if (event === 'cues') {
        if (Array.isArray(parsed.cues)) {
          setState({ cues: normalizeCueArray(sessionId, parsed.cues) });
        }
      } else if (event === 'entities') {
        if (Array.isArray(parsed.entities)) {
          setState({ entities: normalizeEntityArray(sessionId, parsed.entities) });
        }
      } else if (event === 'ask') {
        const q = String(parsed.question ?? '');
        const a = String(parsed.answer ?? '');
        if (q && a && !state.askHistory.some((h) => h.question === q && h.answer === a)) {
          setState({
            askHistory: [
              ...state.askHistory,
              {
                id: `ask_${Date.now()}`,
                question: q,
                answer: a,
                referencedPaths: Array.isArray(parsed.referencedPaths)
                  ? parsed.referencedPaths.map(String)
                  : [],
                createdAtMs: Number(parsed.createdAtMs ?? Date.now()),
              },
            ],
          });
        }
      } else if (event === 'recap') {
        if (typeof parsed.markdown === 'string') {
          setState({ recapMarkdown: parsed.markdown });
        }
      } else if (event === 'error') {
        const msg = String(parsed.message ?? parsed.error ?? 'Copilot stream error');
        setState({
          error: msg,
          ...(state.uploadJob && state.uploadJob.status === 'running'
            ? { uploadJob: { ...state.uploadJob, status: 'failed', error: msg } }
            : {}),
        });
      }
    },
    onError: () => {
      // Avoid noisy background errors on unmount/disconnect
    },
  });
}

function normalizeCueArray(sessionId: string, raw: unknown[]): CopilotCue[] {
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((c, idx) => {
      const text = String(c.body ?? c.text ?? '');
      const pinned = Boolean(c.isPinned ?? c.pinned);
      const dismissed = Boolean(c.isDismissed ?? c.dismissed);
      return {
        id: String(c.id ?? `cue_${idx + 1}`),
        sessionId,
        category: String(c.category ?? 'cue'),
        title: String(c.title ?? 'Copilot Cue'),
        text,
        body: text,
        pinned,
        isPinned: pinned,
        dismissed,
        isDismissed: dismissed,
        createdAtMs: Number(c.createdAtMs ?? Date.now()),
      };
    })
    .filter((c) => !c.isDismissed);
}

function normalizeEntityArray(sessionId: string, raw: unknown[]): CopilotEntity[] {
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((e, idx) => {
      const etype = String(e.entityType ?? e.type ?? 'Concept');
      const linkedPath =
        e.linkedNotePath != null
          ? String(e.linkedNotePath)
          : e.matchedPath != null
            ? String(e.matchedPath)
            : null;
      return {
        id: String(e.id ?? `ent_${idx + 1}`),
        sessionId,
        name: String(e.name ?? ''),
        aliases: Array.isArray(e.aliases) ? e.aliases.map(String) : [],
        type: etype,
        entityType: etype,
        summary: String(e.summary ?? ''),
        matchedPath: linkedPath,
        existingNoteId: null,
        linkedNotePath: linkedPath,
        linkedNodeId: e.linkedNodeId != null ? String(e.linkedNodeId) : null,
        duplicate: Boolean(e.duplicate || linkedPath),
        createdAtMs: Number(e.createdAtMs ?? Date.now()),
      };
    });
}

export const copilotActions = {
  resetForTest(): void {
    activeSse?.abort();
    activeSse = null;
    activeUploadAbort?.abort();
    activeUploadAbort = null;
    activeMic?.stop();
    activeMic = null;
    hydratingPromise = null;
    state = { ...initialState };
    for (const listener of listeners) {
      listener();
    }
  },

  setField<K extends keyof CopilotStoreState>(key: K, value: CopilotStoreState[K]): void {
    setState({ [key]: value } as Partial<CopilotStoreState>);
  },

  clearError(): void {
    setState({ error: null });
  },

  async hydrate(force = false): Promise<void> {
    if (hydratingPromise && !force) return hydratingPromise;
    hydratingPromise = (async () => {
      setState({ loading: true, error: null });
      try {
        const [profRes, sessRes] = await Promise.all([
          copilotApi.listProfiles(),
          copilotApi.listSessions(),
        ]);
        const profiles = profRes.profiles ?? [];
        const sessions = sessRes.sessions ?? [];
        const selectedProfileId = profiles.some((p) => p.id === state.selectedProfileId)
          ? state.selectedProfileId
          : (profiles.find((p) => p.id === 'ttrpg-session')?.id ?? profiles[0]?.id ?? 'ttrpg-session');

        const latestSession =
          sessions.find((s) => s.status === 'active') ?? sessions[0] ?? null;

        if (latestSession) {
          const detail = await copilotApi.getSession(latestSession.id);
          setState({
            initialized: true,
            loading: false,
            profiles,
            selectedProfileId,
            activeSession: detail.session,
            transcript: detail.transcript ?? [],
            notesMarkdown: detail.notes ?? '',
            recapMarkdown: detail.recapMarkdown ?? '',
            cues: (detail.cues ?? []).filter((c) => !c.isDismissed && !c.dismissed),
            entities: detail.entities ?? [],
            targetNotePath: detail.session.vaultNotePath ?? state.targetNotePath,
            layerId: detail.session.layerId ?? state.layerId,
            uploadJob: detail.activeJob ?? state.uploadJob,
          });
          if (detail.session.status === 'active') {
            attachSse(detail.session.id);
          }
        } else {
          setState({
            initialized: true,
            loading: false,
            profiles,
            selectedProfileId,
            activeSession: null,
          });
        }
      } catch (err) {
        setState({
          initialized: true,
          loading: false,
          error: err instanceof Error ? err.message : 'Failed to load Copilot state',
        });
      } finally {
        hydratingPromise = null;
      }
    })();
    return hydratingPromise;
  },

  async refreshProfiles(): Promise<void> {
    try {
      const res = await copilotApi.listProfiles();
      setState({ profiles: res.profiles ?? [] });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : 'Failed to load profiles' });
    }
  },

  async startSession(): Promise<CopilotSession | null> {
    setState({ busyAction: 'start', error: null });
    try {
      const session = await copilotApi.startSession({
        profileId: state.selectedProfileId,
        language: state.language,
        audioSource: state.audioSource,
        targetNotePath: state.targetNotePath.trim() || undefined,
        layerId: state.layerId.trim() || undefined,
        contextFolder: state.contextFolder.trim() || undefined,
        contextPaths: state.contextPaths,
        includeTtrpgContext: state.includeTtrpgContext,
      });
      setState({
        activeSession: session,
        transcript: [],
        notesMarkdown: '',
        recapMarkdown: '',
        cues: [],
        entities: [],
        askHistory: [],
        busyAction: null,
      });
      attachSse(session.id);
      return session;
    } catch (err) {
      setState({
        busyAction: null,
        error: err instanceof Error ? err.message : 'Failed to start session',
      });
      return null;
    }
  },

  async startMic(): Promise<void> {
    setState({ error: null });
    let sess = state.activeSession;
    if (!sess || sess.status !== 'active') {
      sess = await copilotActions.startSession();
    }
    if (!sess) return;

    if (activeMic) {
      activeMic.stop();
      activeMic = null;
    }

    const streamer = new ClientAudioStreamer(sess.id, {
      onStateChange: (micState, err) => {
        setState({
          micState,
          ...(err ? { error: err } : {}),
        });
      },
      onRms: (micRms) => {
        setState({ micRms });
      },
    });
    activeMic = streamer;
    try {
      await streamer.start();
    } catch (err) {
      setState({
        micState: 'error',
        error: err instanceof Error ? err.message : 'Microphone stream error',
      });
    }
  },

  stopMic(): void {
    activeMic?.stop();
    activeMic = null;
    setState({ micState: 'idle', micRms: 0 });
  },

  async flushSession(): Promise<void> {
    if (!state.activeSession) return;
    setState({ busyAction: 'flush', error: null });
    try {
      const res = await copilotApi.flushSession(
        state.activeSession.id,
        state.targetNotePath.trim() || undefined,
      );
      setState({
        notesMarkdown: res.notes ?? state.notesMarkdown,
        cues: (res.cues ?? state.cues).filter((c) => !c.isDismissed),
        entities: res.entities ?? state.entities,
        busyAction: null,
      });
    } catch (err) {
      setState({
        busyAction: null,
        error: err instanceof Error ? err.message : 'Flush failed',
      });
    }
  },

  async stopSession(): Promise<void> {
    copilotActions.stopMic();
    if (!state.activeSession) return;
    setState({ busyAction: 'stop', error: null });
    try {
      await copilotApi.stopSession(state.activeSession.id);
      activeSse?.abort();
      activeSse = null;
      setState({
        activeSession: { ...state.activeSession, status: 'stopped' },
        busyAction: null,
      });
    } catch (err) {
      setState({
        busyAction: null,
        error: err instanceof Error ? err.message : 'Failed to stop session',
      });
    }
  },

  async ask(question: string): Promise<void> {
    const clean = question.trim();
    if (!clean) return;
    let sess = state.activeSession;
    if (!sess) {
      sess = await copilotActions.startSession();
    }
    if (!sess) return;
    setState({ busyAction: 'ask', error: null });
    try {
      const res = await copilotApi.askSession(sess.id, {
        question: clean,
        contextPaths: state.contextPaths,
        includeTtrpgContext: state.includeTtrpgContext,
      });
      setState({
        askHistory: [
          ...state.askHistory,
          {
            id: `ask_${res.createdAtMs}_${Math.random().toString(36).slice(2, 6)}`,
            question: clean,
            answer: res.answer,
            referencedPaths: res.referencedPaths ?? [],
            createdAtMs: res.createdAtMs,
          },
        ],
        busyAction: null,
      });
    } catch (err) {
      setState({
        busyAction: null,
        error: err instanceof Error ? err.message : 'Ask request failed',
      });
    }
  },

  async generateRecap(): Promise<void> {
    if (!state.activeSession) return;
    setState({ busyAction: 'recap', error: null });
    try {
      const res = await copilotApi.recapSession(
        state.activeSession.id,
        state.targetNotePath.trim() || undefined,
      );
      setState({
        recapMarkdown: res.recapMarkdown ?? res.recap ?? '',
        busyAction: null,
      });
    } catch (err) {
      setState({
        busyAction: null,
        error: err instanceof Error ? err.message : 'Recap generation failed',
      });
    }
  },

  async togglePinCue(cue: CopilotCue): Promise<void> {
    if (!state.activeSession) return;
    const nextPinned = !cue.isPinned;
    try {
      await copilotApi.pinCue(state.activeSession.id, cue.id, nextPinned);
      setState({
        cues: state.cues.map((c) =>
          c.id === cue.id ? { ...c, pinned: nextPinned, isPinned: nextPinned } : c,
        ),
      });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : 'Failed to update cue' });
    }
  },

  async dismissCue(cue: CopilotCue): Promise<void> {
    if (!state.activeSession) return;
    try {
      await copilotApi.dismissCue(state.activeSession.id, cue.id);
      setState({
        cues: state.cues.filter((c) => c.id !== cue.id),
      });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : 'Failed to dismiss cue' });
    }
  },

  async createEntityNode(entity: CopilotEntity): Promise<void> {
    if (!state.activeSession) return;
    setState({ error: null });
    try {
      const res = await copilotApi.createEntityNode(state.activeSession.id, entity.id, {
        name: entity.name,
        type: entity.entityType,
        summary: entity.summary,
        aliases: entity.aliases,
        layerId: state.layerId.trim() || undefined,
      });
      setState({
        entities: state.entities.map((e) =>
          e.id === entity.id
            ? {
                ...e,
                linkedNotePath: res.notePath,
                matchedPath: res.notePath,
                linkedNodeId: res.nodeId,
                duplicate: true,
              }
            : e,
        ),
      });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : 'Failed to create Mind Space node' });
    }
  },

  async uploadAudioFile(
    file: File,
    opts?: { sessionId?: string },
  ): Promise<CopilotAudioUploadResponse | null> {
    if (activeUploadAbort) {
      activeUploadAbort.abort();
    }
    const abort = new AbortController();
    activeUploadAbort = abort;

    const targetNote = state.targetNotePath.trim() || null;
    const targetLayer = state.layerId.trim() || null;

    setState({
      busyAction: 'upload',
      uploadingAudio: true,
      error: null,
      ...(opts?.sessionId
        ? {}
        : {
            transcript: [],
            notesMarkdown: '',
            recapMarkdown: '',
            cues: [],
            entities: [],
            askHistory: [],
          }),
      uploadJob: {
        jobId: 'uploading',
        sessionId: opts?.sessionId ?? '',
        stage: 'decoding',
        status: 'running',
        percent: 0,
        chunkIndex: 0,
        totalChunks: 0,
        filename: file.name,
      },
    });

    try {
      const res = await copilotApi.uploadAudioFile(
        file,
        {
          sessionId: opts?.sessionId,
          profileId: state.selectedProfileId,
          language: state.language,
          targetNotePath: targetNote ?? undefined,
          layerId: targetLayer ?? undefined,
          contextFolder: state.contextFolder.trim() || undefined,
          contextPaths: state.contextPaths,
          includeTtrpgContext: state.includeTtrpgContext,
        },
        abort.signal,
      );

      if (activeUploadAbort === abort) {
        activeUploadAbort = null;
      }

      const nextSession: CopilotSession =
        state.activeSession && state.activeSession.id === res.sessionId
          ? state.activeSession
          : {
              id: res.sessionId,
              sessionId: res.sessionId,
              profileId: state.selectedProfileId,
              title: file.name,
              language: state.language,
              audioSource: 'file_upload',
              vaultNotePath: targetNote,
              notePath: targetNote,
              targetNotePath: targetNote,
              layerId: targetLayer,
              status: 'active',
              startedAtMs: Date.now(),
              stoppedAtMs: null,
            };

      setState({
        activeSession: nextSession,
        busyAction: null,
        uploadingAudio: false,
        uploadJob: {
          jobId: res.jobId,
          sessionId: res.sessionId,
          stage: 'decoding',
          status: res.status ?? 'running',
          percent: 5,
          chunkIndex: 0,
          totalChunks: 0,
          filename: res.filename || file.name,
          durationSec: res.durationSec,
        },
      });

      attachSse(res.sessionId);
      return res;
    } catch (err) {
      if (activeUploadAbort === abort) {
        activeUploadAbort = null;
      }
      if (abort.signal.aborted) {
        setState({
          busyAction: null,
          uploadingAudio: false,
          uploadJob: state.uploadJob
            ? { ...state.uploadJob, status: 'cancelled' }
            : null,
        });
        return null;
      }
      setState({
        busyAction: null,
        uploadingAudio: false,
        uploadJob: null,
        error: err instanceof Error ? err.message : 'Audio upload failed',
      });
      return null;
    }
  },

  async cancelAudioUpload(): Promise<void> {
    if (activeUploadAbort) {
      activeUploadAbort.abort();
      activeUploadAbort = null;
    }
    const job = state.uploadJob;
    if (!job || !job.jobId || job.jobId === 'uploading' || !job.sessionId) {
      setState({
        uploadingAudio: false,
        busyAction: null,
        uploadJob: job ? { ...job, status: 'cancelled' } : null,
      });
      return;
    }
    try {
      const res = await copilotApi.cancelAudioJob(job.sessionId, job.jobId);
      setState({
        uploadingAudio: false,
        busyAction: null,
        uploadJob: { ...job, status: res.status || 'cancelled' },
      });
    } catch (err) {
      setState({
        uploadingAudio: false,
        busyAction: null,
        error: err instanceof Error ? err.message : 'Failed to cancel audio job',
      });
    }
  },
};

export function useCopilotStore(): CopilotStoreState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}
