import type {
  CopilotAskRequest,
  CopilotAskResponse,
  CopilotConfigDto,
  CopilotConfigUpdateRequest,
  CopilotContextCollectRequest,
  CopilotContextCollectResponse,
  CopilotCreateNodeRequest,
  CopilotCreateNodeResponse,
  CopilotCue,
  CopilotEntity,
  CopilotEntityDedupeInput,
  CopilotEntityDedupeResponse,
  CopilotProfile,
  CopilotProfileCreateRequest,
  CopilotProfileUpdateRequest,
  CopilotRecapResponse,
  CopilotSession,
  CopilotSessionCreateRequest,
  CopilotTranscriptSegment,
} from '@adstratica/shared';
import { apiFetch, connectWebSocket, subscribeSse } from '../../api/client';
import { getAuthToken, getServerOrigin } from '../../api/tokenStorage';

export interface CopilotHealthResponse {
  ok: boolean;
  module: string;
  milestone: string;
  daemonReachable?: boolean;
  audioFilesWritten?: number;
}

export interface CopilotSessionDetailResponse {
  session: CopilotSession;
  transcript: CopilotTranscriptSegment[];
  notes: string;
  recapMarkdown: string;
  cues: CopilotCue[];
  entities: CopilotEntity[];
}

export const copilotApi = {
  health: () => apiFetch<CopilotHealthResponse>('/api/v1/copilot/health'),

  getConfig: () => apiFetch<CopilotConfigDto>('/api/v1/copilot/config'),

  updateConfig: (patch: CopilotConfigUpdateRequest) =>
    apiFetch<{ ok: boolean } & CopilotConfigDto>('/api/v1/copilot/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  listProfiles: () => apiFetch<{ profiles: CopilotProfile[] }>('/api/v1/copilot/profiles'),

  createProfile: (payload: CopilotProfileCreateRequest) =>
    apiFetch<CopilotProfile>('/api/v1/copilot/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProfile: (id: string, patch: CopilotProfileUpdateRequest) =>
    apiFetch<CopilotProfile>(`/api/v1/copilot/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  deleteProfile: (id: string) =>
    apiFetch<{ ok: boolean; status: string; id: string }>(
      `/api/v1/copilot/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  listSessions: () => apiFetch<{ sessions: CopilotSession[] }>('/api/v1/copilot/sessions'),

  getSession: (id: string) =>
    apiFetch<CopilotSessionDetailResponse>(`/api/v1/copilot/sessions/${encodeURIComponent(id)}`),

  startSession: (payload: CopilotSessionCreateRequest) =>
    apiFetch<CopilotSession>('/api/v1/copilot/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  stopSession: (id: string) =>
    apiFetch<{ id: string; sessionId: string; status: string }>(
      `/api/v1/copilot/sessions/${encodeURIComponent(id)}/stop`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  sendAudioHttp: async (id: string, pcmBytes: Uint8Array): Promise<Record<string, unknown>> => {
    const origin = getServerOrigin();
    const token = getAuthToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const copy = new Uint8Array(pcmBytes.byteLength);
    copy.set(pcmBytes);
    const res = await fetch(
      `${origin}/api/v1/copilot/sessions/${encodeURIComponent(id)}/audio`,
      {
        method: 'POST',
        headers,
        body: new Blob([copy], { type: 'application/octet-stream' }),
      },
    );
    if (!res.ok) {
      let msg = `Audio upload failed (${res.status})`;
      try {
        const j = (await res.json()) as { error?: string };
        if (j.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return (await res.json()) as Record<string, unknown>;
  },

  flushSession: (id: string, targetNotePath?: string) =>
    apiFetch<{
      status: string;
      notes: string;
      cues: CopilotCue[];
      entities: CopilotEntity[];
    }>(`/api/v1/copilot/sessions/${encodeURIComponent(id)}/flush`, {
      method: 'POST',
      body: JSON.stringify(targetNotePath ? { targetNotePath } : {}),
    }),

  askSession: (id: string, payload: CopilotAskRequest) =>
    apiFetch<CopilotAskResponse>(`/api/v1/copilot/sessions/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  recapSession: (id: string, targetNotePath?: string) =>
    apiFetch<CopilotRecapResponse>(`/api/v1/copilot/sessions/${encodeURIComponent(id)}/recap`, {
      method: 'POST',
      body: JSON.stringify(targetNotePath ? { targetNotePath } : {}),
    }),

  listCues: (sessionId: string) =>
    apiFetch<{ cues: CopilotCue[] }>(
      `/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/cues`,
    ),

  pinCue: (sessionId: string, cueId: string, pinned: boolean) =>
    apiFetch<{ cue: CopilotCue }>(
      `/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/cues/${encodeURIComponent(cueId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ pinned, isPinned: pinned }),
      },
    ),

  dismissCue: (sessionId: string, cueId: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/cues/${encodeURIComponent(cueId)}`,
      { method: 'DELETE' },
    ),

  dedupeEntities: (entities: CopilotEntityDedupeInput[]) =>
    apiFetch<CopilotEntityDedupeResponse>('/api/v1/copilot/entities/dedupe', {
      method: 'POST',
      body: JSON.stringify({ entities }),
    }),

  createEntityNode: (
    sessionId: string,
    entityId: string,
    payload: CopilotCreateNodeRequest,
  ) =>
    apiFetch<CopilotCreateNodeResponse>(
      `/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/entities/${encodeURIComponent(entityId)}/create-node`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  collectContext: (payload: CopilotContextCollectRequest) =>
    apiFetch<CopilotContextCollectResponse>('/api/v1/copilot/context/collect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  openAudioWebSocket: (sessionId: string) =>
    connectWebSocket(`/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/audio`),

  subscribeSessionEvents: (
    sessionId: string,
    handlers: {
      onEvent: (event: { event: string; data: string }) => void;
      onError?: (err: Error) => void;
    },
  ) => subscribeSse(`/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/events`, handlers),
};
