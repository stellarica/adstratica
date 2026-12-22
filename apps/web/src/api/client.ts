import type {
  AndroidUpdateManifest,
  ApiErrorResponse,
  AuthLoginRequest,
  AuthLoginResponse,
  AuthSetupRequest,
  AuthStatusResponse,
  AuthUserDto,
  ChangePasswordRequest,
  HealthResponse,
  ServerApplyRequest,
  ServerApplyResponse,
  TotpConfirmResponse,
  TotpDisableRequest,
  TotpEnrollRequest,
  TotpEnrollResponse,
  UpdateCheckRequest,
  UpdateConfigPatchRequest,
  UpdateHistoryResponse,
  UpdateStatusResponse,
  VaultCanvasDto,
  VaultDiagramDto,
  VaultDiagramSummary,
  VaultLinkEdge,
  VaultNoteDto,
  VaultNoteSummary,
  VaultSearchResult,
  VaultSyncReport,
} from '@adstratica/shared';
import { clearAuthToken, getAuthToken, getServerOrigin } from './tokenStorage';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly totpRequired?: boolean;
  readonly retryAfterSec?: number;

  constructor(
    status: number,
    message: string,
    code?: string,
    details?: { totpRequired?: boolean; retryAfterSec?: number },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.totpRequired = details?.totpRequired;
    this.retryAfterSec = details?.retryAfterSec;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function onUnauthorized(cb: (() => void) | null): void {
  unauthorizedHandler = cb;
}

function buildApiUrl(path: string): string {
  const origin = getServerOrigin();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${origin}${normalizedPath}`;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit & { skipAuthRedirect?: boolean },
): Promise<T> {
  const headers = new Headers(init?.headers);
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(buildApiUrl(path), {
    ...init,
    headers,
  });

  const isAuthFormEndpoint =
    path.startsWith('/api/v1/auth/login') || path.startsWith('/api/v1/auth/setup');

  if (response.status === 401 && !init?.skipAuthRedirect && !isAuthFormEndpoint) {
    clearAuthToken();
    unauthorizedHandler?.();
  }

  if (!response.ok) {
    let parsed: ApiErrorResponse | null = null;
    try {
      parsed = (await response.json()) as ApiErrorResponse;
    } catch {
      parsed = null;
    }
    const retryAfterHeader = response.headers.get('Retry-After');
    const retryAfterSec =
      parsed?.retryAfterSec ?? (retryAfterHeader ? Number(retryAfterHeader) : undefined);

    throw new ApiClientError(
      response.status,
      parsed?.error ?? `Request failed with status ${response.status}`,
      parsed?.code,
      {
        totpRequired: parsed?.totpRequired,
        retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
      },
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export function subscribeSse(
  path: string,
  handlers: {
    onEvent: (event: { event: string; data: string }) => void;
    onError?: (err: Error) => void;
  },
): AbortController {
  const controller = new AbortController();

  void (async () => {
    try {
      const headers = new Headers({
        Accept: 'text/event-stream',
      });
      const token = getAuthToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(buildApiUrl(path), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (res.status === 401) {
        clearAuthToken();
        unauthorizedHandler?.();
        throw new ApiClientError(401, 'Authentication required', 'UNAUTHORIZED');
      }
      if (!res.ok || !res.body) {
        throw new ApiClientError(res.status, `SSE connection failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';

        for (const block of blocks) {
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length > 0) {
            handlers.onEvent({ event: eventName, data: dataLines.join('\n') });
          }
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        handlers.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  })();

  return controller;
}

export function connectWebSocket(path: string): WebSocket {
  const baseOrigin = getServerOrigin() || window.location.origin;
  const wsOrigin = baseOrigin.replace(/^http/i, 'ws');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const token = getAuthToken();
  const url = new URL(`${wsOrigin}${normalizedPath}`);
  if (token) {
    url.searchParams.set('token', token);
  }
  return new WebSocket(url.toString());
}

export const authApi = {
  health: () => apiFetch<HealthResponse>('/api/v1/health', { skipAuthRedirect: true }),
  status: () => apiFetch<AuthStatusResponse>('/api/v1/auth/status', { skipAuthRedirect: true }),
  setup: (body: AuthSetupRequest) =>
    apiFetch<AuthLoginResponse>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: AuthLoginRequest) =>
    apiFetch<AuthLoginResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  me: () => apiFetch<AuthUserDto>('/api/v1/auth/me'),
  logout: () => apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  changePassword: (body: ChangePasswordRequest) =>
    apiFetch<{ ok: boolean }>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  enrollTotp: (body?: TotpEnrollRequest) =>
    apiFetch<TotpEnrollResponse>('/api/v1/auth/totp/enroll', {
      method: 'POST',
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  confirmTotp: (code: string) =>
    apiFetch<TotpConfirmResponse>('/api/v1/auth/totp/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  disableTotp: (body: TotpDisableRequest) =>
    apiFetch<{ enabled: boolean }>('/api/v1/auth/totp/disable', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

function encodeVaultRelPath(relPath: string): string {
  return relPath.split('/').map(encodeURIComponent).join('/');
}

export const vaultApi = {
  listNotes: () => apiFetch<{ notes: VaultNoteSummary[]; vaultDir?: string }>('/api/v1/vault/notes'),
  getNote: (relPath: string) =>
    apiFetch<VaultNoteDto>(`/api/v1/vault/notes/${encodeVaultRelPath(relPath)}`),
  putNote: (relPath: string, rawMarkdown: string) =>
    apiFetch<VaultNoteDto>(`/api/v1/vault/notes/${encodeVaultRelPath(relPath)}`, {
      method: 'PUT',
      body: JSON.stringify({ rawMarkdown }),
    }),
  deleteNote: (relPath: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/vault/notes/${encodeVaultRelPath(relPath)}`, {
      method: 'DELETE',
    }),
  search: (q: string) =>
    apiFetch<{ results: VaultSearchResult[] }>(`/api/v1/vault/search?q=${encodeURIComponent(q)}`),
  listCanvases: () => apiFetch<{ canvases: VaultCanvasDto[] }>('/api/v1/vault/canvases'),
  listLinks: () => apiFetch<{ links: VaultLinkEdge[] }>('/api/v1/vault/links'),
  sync: () => apiFetch<VaultSyncReport>('/api/v1/vault/sync', { method: 'POST' }),
  importTtrpg: () =>
    apiFetch<{ imported: number }>('/api/v1/vault/import-ttrpg', { method: 'POST' }),
  listDiagrams: () => apiFetch<{ diagrams: VaultDiagramSummary[] }>('/api/v1/vault/diagrams'),
  getDiagram: (relPath: string) =>
    apiFetch<VaultDiagramDto>(`/api/v1/vault/diagrams/${encodeVaultRelPath(relPath)}`),
  putDiagram: (relPath: string, doc: VaultDiagramDto['doc']) =>
    apiFetch<VaultDiagramDto>(`/api/v1/vault/diagrams/${encodeVaultRelPath(relPath)}`, {
      method: 'PUT',
      body: JSON.stringify({ doc }),
    }),
  deleteDiagram: (relPath: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/vault/diagrams/${encodeVaultRelPath(relPath)}`, {
      method: 'DELETE',
    }),
};

export const updatesApi = {
  status: () =>
    apiFetch<UpdateStatusResponse>('/api/v1/updates/status', { skipAuthRedirect: true }),
  updateConfig: (body: UpdateConfigPatchRequest) =>
    apiFetch<UpdateStatusResponse>('/api/v1/updates/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  check: (body?: UpdateCheckRequest) =>
    apiFetch<UpdateStatusResponse>('/api/v1/updates/check', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  applyServer: (body: ServerApplyRequest) =>
    apiFetch<ServerApplyResponse>('/api/v1/updates/server/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  history: (limit = 30) =>
    apiFetch<UpdateHistoryResponse>(`/api/v1/updates/history?limit=${encodeURIComponent(String(limit))}`),
  androidFeed: () =>
    apiFetch<AndroidUpdateManifest | undefined>('/api/v1/updates/feeds/android'),
};
