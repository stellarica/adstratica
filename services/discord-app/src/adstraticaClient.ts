import type {
  DiscordAutocompleteCatalog,
  DiscordCatalogSyncItem,
  DiscordIngestRequest,
  DiscordIngestResponse,
  DiscordScanRule,
} from '@adstratica/shared';

export class AdstraticaDiscordClient {
  private readonly baseUrl: string;
  private readonly bearerToken: string;

  constructor(baseUrl: string, bearerToken: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.bearerToken = bearerToken;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (this.bearerToken) {
      headers.set('Authorization', `Bearer ${this.bearerToken}`);
    }
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Adstratica API ${res.status}: ${text || res.statusText}`);
    }
    return (await res.json()) as T;
  }

  async syncCatalog(items: DiscordCatalogSyncItem[]): Promise<{ synced: number }> {
    return this.request<{ synced: number }>('/api/v1/discord/catalog/sync', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async fetchAutocompleteCatalog(): Promise<DiscordAutocompleteCatalog> {
    const res = await this.request<{ autocomplete: DiscordAutocompleteCatalog }>(
      '/api/v1/discord/catalog',
    );
    return res.autocomplete;
  }

  async listRules(): Promise<DiscordScanRule[]> {
    const res = await this.request<{ rules: DiscordScanRule[] }>('/api/v1/discord/rules');
    return res.rules;
  }

  async ingestBatch(payload: DiscordIngestRequest): Promise<DiscordIngestResponse> {
    return this.request<DiscordIngestResponse>('/api/v1/discord/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
}
