import type {
  CreatePublishedShareRequest,
  PublicSharePayloadDto,
  PublishedShareRecord,
  UpdatePublishedShareRequest,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';
import { getServerOrigin } from '../../api/tokenStorage';

export class PublicShareApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSec?: number;

  constructor(
    status: number,
    message: string,
    code?: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'PublicShareApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export const publishingApi = {
  listShares: (layerId?: string) =>
    apiFetch<{ shares: PublishedShareRecord[] }>(
      `/api/v1/publishing/shares${layerId ? `?layerId=${encodeURIComponent(layerId)}` : ''}`,
    ),

  createShare: (payload: CreatePublishedShareRequest) =>
    apiFetch<{ share: PublishedShareRecord; id: string }>('/api/v1/publishing/shares', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateShare: (id: string, patch: UpdatePublishedShareRequest) =>
    apiFetch<{ share: PublishedShareRecord; id: string }>(
      `/api/v1/publishing/shares/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  deleteShare: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/publishing/shares/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};

/**
 * Fetches a published share payload WITHOUT sending owner Authorization headers
 * or triggering owner session logout on 401/403.
 */
export async function fetchPublicShare(
  slug: string,
  passphrase?: string,
): Promise<PublicSharePayloadDto> {
  const origin = getServerOrigin();
  const encodedSlug = encodeURIComponent(slug);
  const url =
    passphrase !== undefined
      ? `${origin}/api/v1/public/shares/${encodedSlug}/unlock`
      : `${origin}/api/v1/public/shares/${encodedSlug}`;

  const response = await fetch(
    url,
    passphrase !== undefined
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase }),
        }
      : {
          method: 'GET',
        },
  );

  if (!response.ok) {
    let parsed: { error?: string; code?: string; retryAfterSec?: number } | null = null;
    try {
      parsed = (await response.json()) as {
        error?: string;
        code?: string;
        retryAfterSec?: number;
      };
    } catch {
      parsed = null;
    }
    const retryHeader = response.headers.get('Retry-After');
    const retryAfterSec =
      parsed?.retryAfterSec ?? (retryHeader ? Number(retryHeader) : undefined);

    throw new PublicShareApiError(
      response.status,
      parsed?.error ?? `Failed to load shared layer (${response.status})`,
      parsed?.code,
      Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
    );
  }

  return (await response.json()) as PublicSharePayloadDto;
}

export function buildPublicShareHashUrl(slug: string): string {
  const hash = `#/share/${encodeURIComponent(slug)}`;
  if (typeof window === 'undefined') return hash;
  const origin = window.location.origin;
  const pathname = window.location.pathname || '/';
  if (!origin || origin === 'null') {
    return hash;
  }
  return `${origin}${pathname}${hash}`;
}
