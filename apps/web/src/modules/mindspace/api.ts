import type {
  CalendarMindspaceSourceKind,
  CodeExecRequest,
  CodeExecResult,
  FloatingZNote,
  FloatingZNoteCreateRequest,
  FloatingZNoteUpdateRequest,
  HydratedCalendarEventCard,
  LatexCompileRequest,
  LatexCompileResponse,
  ManimJob,
  ManimRenderRequest,
  ManimRenderResponse,
  ManimStatusResponse,
  MindspaceCalendarLinkCreateRequest,
  MindspaceCalendarLinkDto,
  MindspaceCalendarNodeUpdateRequest,
  MindspaceCreateDiagramNodeRequest,
  MindspaceCrossLayerLink,
  MindspaceCrossLayerLinkCreateRequest,
  MindspaceDiagramNodeResponse,
  MindspaceEdge,
  MindspaceEdgeCreateRequest,
  MindspaceGhostPreview,
  MindspaceLayer,
  MindspaceLayerBundle,
  MindspaceLayerCreateRequest,
  MindspaceLayerUpdateRequest,
  MindspaceNode,
  MindspaceNodeCreateRequest,
  MindspaceNodeUpdateRequest,
  MindspacePlaceCalendarNodeRequest,
  MindspacePlaceCalendarNodeResponse,
  MindspaceUpdateDiagramNodeRequest,
  MindspaceVaultNoteCreateRequest,
  PdfExportRequest,
  VectorStroke,
  VectorStrokeCreateRequest,
} from '@adstratica/shared';
import { ApiClientError, apiFetch, subscribeSse } from '../../api/client';
import { clearAuthToken, getAuthToken, getServerOrigin } from '../../api/tokenStorage';

function sha256PureJs(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function computeSha256Hex(text: string): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    try {
      const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // fall back to pure-JS SHA-256
    }
  }
  return sha256PureJs(text);
}

export const mindspaceApi = {
  health: () =>
    apiFetch<{ ok: boolean; module: string; milestone: string }>('/api/v1/mindspace/health'),

  listLayers: (ensureDefault = false) =>
    apiFetch<{ layers: MindspaceLayer[] }>(
      `/api/v1/mindspace/layers${ensureDefault ? '?ensureDefault=1' : ''}`,
    ),

  getLayerBundle: (layerId: string) =>
    apiFetch<MindspaceLayerBundle>(`/api/v1/mindspace/layers/${encodeURIComponent(layerId)}`),

  createLayer: (payload: MindspaceLayerCreateRequest) =>
    apiFetch<{ layer: MindspaceLayer; id: string }>('/api/v1/mindspace/layers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateLayer: (layerId: string, patch: MindspaceLayerUpdateRequest) =>
    apiFetch<{ layer: MindspaceLayer; id: string }>(
      `/api/v1/mindspace/layers/${encodeURIComponent(layerId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  deleteLayer: (layerId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/layers/${encodeURIComponent(layerId)}`, {
      method: 'DELETE',
    }),

  listNodes: (layerId?: string) =>
    apiFetch<{ nodes: MindspaceNode[]; ghostPreviews?: MindspaceGhostPreview[] }>(
      `/api/v1/mindspace/nodes${layerId ? `?layerId=${encodeURIComponent(layerId)}` : ''}`,
    ),

  createNode: (payload: MindspaceNodeCreateRequest) =>
    apiFetch<{ node: MindspaceNode; id: string }>('/api/v1/mindspace/nodes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateNode: (nodeId: string, patch: MindspaceNodeUpdateRequest) =>
    apiFetch<{ node: MindspaceNode; id: string }>(
      `/api/v1/mindspace/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  deleteNode: (nodeId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/nodes/${encodeURIComponent(nodeId)}`, {
      method: 'DELETE',
    }),

  createEdge: (payload: MindspaceEdgeCreateRequest) =>
    apiFetch<{ edge: MindspaceEdge; id: string }>('/api/v1/mindspace/edges', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteEdge: (edgeId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/edges/${encodeURIComponent(edgeId)}`, {
      method: 'DELETE',
    }),

  listLinks: (filter?: { layerId?: string; nodeId?: string }) => {
    const params = new URLSearchParams();
    if (filter?.layerId) params.set('layerId', filter.layerId);
    if (filter?.nodeId) params.set('nodeId', filter.nodeId);
    const qs = params.toString();
    return apiFetch<{ links: MindspaceCrossLayerLink[] }>(
      `/api/v1/mindspace/links${qs ? `?${qs}` : ''}`,
    );
  },

  createLink: (payload: MindspaceCrossLayerLinkCreateRequest) =>
    apiFetch<{ link: MindspaceCrossLayerLink; id: string }>('/api/v1/mindspace/links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteLink: (linkId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/links/${encodeURIComponent(linkId)}`, {
      method: 'DELETE',
    }),

  createDrawing: (payload: VectorStrokeCreateRequest) =>
    apiFetch<{ drawing: VectorStroke; id: string }>('/api/v1/mindspace/drawings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteDrawing: (drawingId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/drawings/${encodeURIComponent(drawingId)}`, {
      method: 'DELETE',
    }),

  createZNote: (payload: FloatingZNoteCreateRequest) =>
    apiFetch<{ note: FloatingZNote; id: string }>('/api/v1/mindspace/znotes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateZNote: (noteId: string, patch: FloatingZNoteUpdateRequest) =>
    apiFetch<{ note: FloatingZNote; id: string }>(
      `/api/v1/mindspace/znotes/${encodeURIComponent(noteId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  deleteZNote: (noteId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/znotes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    }),

  createVaultNote: (payload: MindspaceVaultNoteCreateRequest) =>
    apiFetch<{ id: string; noteId: string; node: MindspaceNode }>('/api/v1/mindspace/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createDiagramNode: (layerId: string, payload: MindspaceCreateDiagramNodeRequest = {}) =>
    apiFetch<MindspaceDiagramNodeResponse>(
      `/api/v1/mindspace/layers/${encodeURIComponent(layerId)}/diagrams`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateDiagramNode: (nodeId: string, payload: MindspaceUpdateDiagramNodeRequest) =>
    apiFetch<MindspaceDiagramNodeResponse>(
      `/api/v1/mindspace/diagrams/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  placeCalendarNode: (layerId: string, payload: MindspacePlaceCalendarNodeRequest) =>
    apiFetch<MindspacePlaceCalendarNodeResponse>(
      `/api/v1/mindspace/layers/${encodeURIComponent(layerId)}/calendar-nodes`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateCalendarNode: (nodeId: string, patch: MindspaceCalendarNodeUpdateRequest) =>
    apiFetch<{ node: MindspaceNode; calendarEvent: HydratedCalendarEventCard }>(
      `/api/v1/mindspace/calendar-nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  listCalendarLinks: (filter?: {
    layerId?: string;
    nodeId?: string;
    sourceKind?: CalendarMindspaceSourceKind;
    sourceId?: string;
  }) => {
    const params = new URLSearchParams();
    if (filter?.layerId) params.set('layerId', filter.layerId);
    if (filter?.nodeId) params.set('nodeId', filter.nodeId);
    if (filter?.sourceKind) params.set('sourceKind', filter.sourceKind);
    if (filter?.sourceId) params.set('sourceId', filter.sourceId);
    const qs = params.toString();
    return apiFetch<{ links: MindspaceCalendarLinkDto[]; calendarLinks: MindspaceCalendarLinkDto[] }>(
      `/api/v1/mindspace/calendar-links${qs ? `?${qs}` : ''}`,
    );
  },

  createCalendarLink: (payload: MindspaceCalendarLinkCreateRequest) =>
    apiFetch<{ link: MindspaceCalendarLinkDto; id: string }>('/api/v1/mindspace/calendar-links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCalendarLink: (linkId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mindspace/calendar-links/${encodeURIComponent(linkId)}`, {
      method: 'DELETE',
    }),

  unlinkCalendarEvent: (params: {
    sourceKind: CalendarMindspaceSourceKind;
    sourceId: string;
    nodeId?: string;
    layerId?: string;
  }) => {
    const qs = new URLSearchParams({
      sourceKind: params.sourceKind,
      sourceId: params.sourceId,
      ...(params.nodeId ? { nodeId: params.nodeId } : {}),
      ...(params.layerId ? { layerId: params.layerId } : {}),
    });
    return apiFetch<{ ok: boolean; deleted: number }>(
      `/api/v1/mindspace/calendar-links?${qs.toString()}`,
      { method: 'DELETE' },
    );
  },

  compileLatex: async (payload: LatexCompileRequest): Promise<LatexCompileResponse> => {
    const origin = getServerOrigin();
    const token = getAuthToken();
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`${origin}/api/v1/mindspace/latex/compile`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (response.status === 401) {
      clearAuthToken();
      throw new ApiClientError(401, 'Authentication required', 'UNAUTHORIZED');
    }
    const data = (await response.json()) as LatexCompileResponse;
    return data;
  },

  executeCode: (payload: CodeExecRequest) =>
    apiFetch<CodeExecResult>('/api/v1/mindspace/code/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getManimStatus: () => apiFetch<ManimStatusResponse>('/api/v1/mindspace/manim/status'),

  renderManim: (payload: ManimRenderRequest) =>
    apiFetch<ManimRenderResponse>('/api/v1/mindspace/manim/render', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getManimJob: (jobId: string) =>
    apiFetch<{ job: ManimJob }>(`/api/v1/mindspace/manim/jobs/${encodeURIComponent(jobId)}`),

  cancelManimJob: (jobId: string) =>
    apiFetch<{ ok: boolean; job: ManimJob }>(
      `/api/v1/mindspace/manim/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' },
    ),

  subscribeManimJobEvents: (
    jobId: string,
    handlers: {
      onEvent: (event: { event: string; data: string }) => void;
      onError?: (err: Error) => void;
    },
  ) => subscribeSse(`/api/v1/mindspace/manim/jobs/${encodeURIComponent(jobId)}/events`, handlers),

  fetchManimMediaBlob: async (
    cacheKey: string,
    variant: 'media' | 'poster' = 'media',
  ): Promise<Blob> => {
    const origin = getServerOrigin();
    const token = getAuthToken();
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const qs = variant === 'poster' ? '?variant=poster' : '';
    const response = await fetch(
      `${origin}/api/v1/mindspace/manim/media/${encodeURIComponent(cacheKey)}${qs}`,
      { method: 'GET', headers },
    );
    if (response.status === 401) {
      clearAuthToken();
      throw new ApiClientError(401, 'Authentication required', 'UNAUTHORIZED');
    }
    if (!response.ok) {
      let errMsg = `Failed to load Manim media (${response.status})`;
      let errCode: string | undefined;
      try {
        const parsed = (await response.json()) as { error?: string; code?: string };
        if (parsed.error) errMsg = parsed.error;
        errCode = parsed.code;
      } catch {
        // ignore parse failure
      }
      throw new ApiClientError(response.status, errMsg, errCode);
    }
    return response.blob();
  },

  exportPdf: async (payload: PdfExportRequest): Promise<Blob> => {
    const origin = getServerOrigin();
    const token = getAuthToken();
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`${origin}/api/v1/mindspace/export/pdf`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (response.status === 401) {
      clearAuthToken();
      throw new ApiClientError(401, 'Authentication required', 'UNAUTHORIZED');
    }
    if (!response.ok) {
      let errMsg = `Export failed (${response.status})`;
      let errCode: string | undefined;
      try {
        const parsed = (await response.json()) as { error?: string; code?: string };
        if (parsed.error) errMsg = parsed.error;
        errCode = parsed.code;
      } catch {
        // ignore parse errors
      }
      throw new ApiClientError(response.status, errMsg, errCode);
    }
    return response.blob();
  },
};
