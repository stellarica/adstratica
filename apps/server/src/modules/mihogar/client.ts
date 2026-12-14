import type {
  HomeSummaryDto,
  HomeSyncRequest,
  HomeSyncResponse,
  MihogarAuthResponse,
  MihogarPublicUserInfoDto,
} from '@adstratica/shared';
import { UnsafeServerUrlError, validateSafeServerUrl } from '../../security/urlGuard.js';

export const MIHOGAR_MAX_BODY_BYTES = 5 * 1024 * 1024;
export const MIHOGAR_CHUNK_TARGET_BYTES = 4 * 1024 * 1024;

export type MihogarClientErrorCode =
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'PAYLOAD_TOO_LARGE'
  | 'BAD_REQUEST'
  | 'UPSTREAM_ERROR';

export class MihogarClientError extends Error {
  readonly statusCode: number;
  readonly code: MihogarClientErrorCode;
  readonly upstreamBody?: unknown;

  constructor(
    statusCode: number,
    code: MihogarClientErrorCode,
    message: string,
    upstreamBody?: unknown,
  ) {
    super(message);
    this.name = 'MihogarClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.upstreamBody = upstreamBody;
  }
}

export function normalizeServerUrl(serverUrl: string): string {
  try {
    return validateSafeServerUrl(serverUrl, 'MiHogar server URL');
  } catch (err) {
    throw new MihogarClientError(
      400,
      'BAD_REQUEST',
      err instanceof UnsafeServerUrlError ? err.message : 'Invalid MiHogar server URL',
    );
  }
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

function classifyHttpError(status: number, body: unknown): MihogarClientError {
  const msg =
    body && typeof body === 'object' && 'message' in body && typeof (body as { message?: unknown }).message === 'string'
      ? (body as { message: string }).message
      : `MiHogar-Core returned HTTP ${status}`;

  if (status === 401) return new MihogarClientError(401, 'UNAUTHORIZED', msg, body);
  if (status === 403) return new MihogarClientError(403, 'FORBIDDEN', msg, body);
  if (status === 404) return new MihogarClientError(404, 'NOT_FOUND', msg, body);
  if (status === 413) return new MihogarClientError(413, 'PAYLOAD_TOO_LARGE', msg, body);
  if (status === 429) return new MihogarClientError(429, 'RATE_LIMITED', msg, body);
  if (status >= 400 && status < 500) return new MihogarClientError(status, 'BAD_REQUEST', msg, body);
  return new MihogarClientError(502, 'UPSTREAM_ERROR', msg, body);
}

export class MihogarCoreClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(serverUrl: string, timeoutMs = 10_000) {
    this.baseUrl = normalizeServerUrl(serverUrl);
    this.timeoutMs = timeoutMs;
  }

  private async requestJson<T>(
    path: string,
    init: { method?: string; token?: string | null; body?: unknown; preSerializedBody?: string },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (init.token) {
      headers.Authorization = `Bearer ${init.token}`;
    }
    let rawBody: string | undefined = init.preSerializedBody;
    if (rawBody === undefined && init.body !== undefined) {
      rawBody = JSON.stringify(init.body);
    }
    if (rawBody !== undefined) {
      headers['Content-Type'] = 'application/json';
      if (Buffer.byteLength(rawBody, 'utf8') > MIHOGAR_MAX_BODY_BYTES) {
        throw new MihogarClientError(
          413,
          'PAYLOAD_TOO_LARGE',
          'MiHogar sync payload exceeds 5 MB limit',
        );
      }
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new MihogarClientError(504, 'TIMEOUT', `MiHogar-Core request timed out: ${path}`);
      }
      throw new MihogarClientError(
        503,
        'UNREACHABLE',
        `Unable to reach MiHogar-Core at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const parsed = await parseJsonSafe(res);
    if (!res.ok) {
      throw classifyHttpError(res.status, parsed);
    }
    return parsed as T;
  }

  async listUsers(): Promise<MihogarPublicUserInfoDto[]> {
    return this.requestJson<MihogarPublicUserInfoDto[]>('/api/v1/auth/users', { method: 'GET' });
  }

  async login(username: string, pin?: string | null): Promise<MihogarAuthResponse> {
    return this.requestJson<MihogarAuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: { username, pin: pin ?? null },
    });
  }

  async setPin(username: string, newPin: string): Promise<MihogarAuthResponse> {
    return this.requestJson<MihogarAuthResponse>('/api/v1/auth/set-pin', {
      method: 'POST',
      body: { username, newPin },
    });
  }

  async getHomes(token: string): Promise<HomeSummaryDto[]> {
    return this.requestJson<HomeSummaryDto[]>('/api/v1/homes', {
      method: 'GET',
      token,
    });
  }

  async getModel3d(token: string, homeId: string): Promise<HomeSyncResponse> {
    return this.requestJson<HomeSyncResponse>(`/api/v1/homes/${encodeURIComponent(homeId)}/model3d`, {
      method: 'GET',
      token,
    });
  }

  async syncHome(token: string, homeId: string, req: HomeSyncRequest): Promise<HomeSyncResponse> {
    return this.requestJson<HomeSyncResponse>(`/api/v1/homes/${encodeURIComponent(homeId)}/sync`, {
      method: 'POST',
      token,
      body: req,
    });
  }
}

export function emptySyncRequest(clientTimestampMillis: number): HomeSyncRequest {
  return {
    clientTimestampMillis,
    sectors3D: [],
    locations3D: [],
    inventoryObjects: [],
    priceRecords: [],
    pastReceipts: [],
    purchaseRequests: [],
    calendarActivities: [],
    calendarDaysOff: [],
    calendarTasks: [],
    householdChores: [],
  };
}

type SyncCollectionKey = Exclude<keyof HomeSyncRequest, 'clientTimestampMillis'>;

const SYNC_COLLECTION_KEYS: readonly SyncCollectionKey[] = [
  'sectors3D',
  'locations3D',
  'inventoryObjects',
  'priceRecords',
  'pastReceipts',
  'purchaseRequests',
  'calendarActivities',
  'calendarDaysOff',
  'calendarTasks',
  'householdChores',
];

/**
 * Split a HomeSyncRequest into chunks within MIHOGAR_MAX_BODY_BYTES (5 MB).
 * Throws MihogarClientError(413, 'PAYLOAD_TOO_LARGE') if any single record alone > 5 MB.
 */
export function chunkSyncRequest(
  req: HomeSyncRequest,
  targetChunkBytes = MIHOGAR_CHUNK_TARGET_BYTES,
): HomeSyncRequest[] {
  const fullBytes = Buffer.byteLength(JSON.stringify(req), 'utf8');
  if (fullBytes < targetChunkBytes) {
    return [req];
  }

  const chunks: HomeSyncRequest[] = [];
  let current = emptySyncRequest(req.clientTimestampMillis);
  let currentBytes = Buffer.byteLength(JSON.stringify(current), 'utf8');
  let currentHasItems = false;

  for (const key of SYNC_COLLECTION_KEYS) {
    const items = req[key] as Array<unknown>;
    for (const item of items) {
      const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 2;
      const singleProbe = emptySyncRequest(req.clientTimestampMillis);
      (singleProbe[key] as Array<unknown>).push(item);
      if (Buffer.byteLength(JSON.stringify(singleProbe), 'utf8') > MIHOGAR_MAX_BODY_BYTES) {
        throw new MihogarClientError(
          413,
          'PAYLOAD_TOO_LARGE',
          `Single sync item in ${key} exceeds 5 MB limit`,
        );
      }

      if (currentHasItems && currentBytes + itemBytes >= targetChunkBytes) {
        chunks.push(current);
        current = emptySyncRequest(req.clientTimestampMillis);
        currentBytes = Buffer.byteLength(JSON.stringify(current), 'utf8');
        currentHasItems = false;
      }
      (current[key] as Array<unknown>).push(item);
      currentBytes += itemBytes;
      currentHasItems = true;
    }
  }

  if (currentHasItems || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks;
}
