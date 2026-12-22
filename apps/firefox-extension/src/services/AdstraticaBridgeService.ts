import type {
  DiscordAutocompleteCatalog,
  DiscordCatalogSyncItem,
  DiscordCopilotMode,
  DiscordIngestResponse,
  DiscordIngestSource,
  DiscordNormalizedMessage,
  DiscordScanRule,
} from '@adstratica/shared';

export interface AdstraticaConnectionConfig {
  serverUrl: string;
  bearerToken: string;
}

const STORAGE_KEY = 'adstratica_discord_bridge_config';

function getBrowserStorage(): {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (obj: Record<string, unknown>) => Promise<void>;
} | null {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: { get: (k: string) => Promise<Record<string, unknown>>; set: (o: Record<string, unknown>) => Promise<void> } } };
    chrome?: { storage?: { local?: { get: (k: string) => Promise<Record<string, unknown>>; set: (o: Record<string, unknown>) => Promise<void> } } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

/**
 * Manages communication with the user's Adstratica server using ONLY an Adstratica Bearer token.
 * Discord credentials are NEVER stored here or sent to Adstratica (zero-server policy).
 */
export class AdstraticaBridgeService {
  async loadConfig(): Promise<AdstraticaConnectionConfig> {
    const store = getBrowserStorage();
    if (store) {
      const data = await store.get(STORAGE_KEY);
      const saved = data[STORAGE_KEY] as Partial<AdstraticaConnectionConfig> | undefined;
      return {
        serverUrl: saved?.serverUrl || 'http://127.0.0.1:3000',
        bearerToken: saved?.bearerToken || '',
      };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<AdstraticaConnectionConfig>;
        return {
          serverUrl: parsed.serverUrl || 'http://127.0.0.1:3000',
          bearerToken: parsed.bearerToken || '',
        };
      } catch {
        // fallback below
      }
    }
    return { serverUrl: 'http://127.0.0.1:3000', bearerToken: '' };
  }

  async saveConfig(config: AdstraticaConnectionConfig): Promise<void> {
    const normalized: AdstraticaConnectionConfig = {
      serverUrl: config.serverUrl.trim().replace(/\/+$/, ''),
      bearerToken: config.bearerToken.trim(),
    };
    const store = getBrowserStorage();
    if (store) {
      await store.set({ [STORAGE_KEY]: normalized });
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    }
  }

  private async apiFetch<T>(
    config: AdstraticaConnectionConfig,
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    const base = config.serverUrl.trim().replace(/\/+$/, '');
    const headers = new Headers(init?.headers);
    if (config.bearerToken) {
      headers.set('Authorization', `Bearer ${config.bearerToken.trim()}`);
    }
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${base}${path}`, { ...init, headers });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Adstratica ${res.status}: ${txt || res.statusText}`);
    }
    return (await res.json()) as T;
  }

  async testConnection(config: AdstraticaConnectionConfig): Promise<{ ok: boolean; module: string }> {
    return this.apiFetch<{ ok: boolean; module: string }>(config, '/api/v1/discord/health');
  }

  async fetchRules(config: AdstraticaConnectionConfig): Promise<DiscordScanRule[]> {
    const res = await this.apiFetch<{ rules: DiscordScanRule[] }>(config, '/api/v1/discord/rules');
    return res.rules;
  }

  async fetchCatalog(config: AdstraticaConnectionConfig): Promise<DiscordAutocompleteCatalog> {
    const res = await this.apiFetch<{ autocomplete: DiscordAutocompleteCatalog }>(
      config,
      '/api/v1/discord/catalog',
    );
    return res.autocomplete;
  }

  async syncCatalog(
    config: AdstraticaConnectionConfig,
    items: DiscordCatalogSyncItem[],
  ): Promise<{ synced: number }> {
    return this.apiFetch<{ synced: number }>(config, '/api/v1/discord/catalog/sync', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async sendMatchedBatches(
    config: AdstraticaConnectionConfig,
    messages: DiscordNormalizedMessage[],
    opts: {
      source: DiscordIngestSource;
      mode: DiscordCopilotMode;
      ruleId?: string | null;
      queryDsl?: string | null;
      targetNotePath?: string | null;
      batchSize?: number;
      onBatchSent?: (info: { sent: number; total: number; ingested: number; deduped: number }) => void;
    },
  ): Promise<{ totalIngested: number; totalDeduped: number; proposalsCreated: number }> {
    const batchSize = Math.max(10, opts.batchSize ?? 100);
    let totalIngested = 0;
    let totalDeduped = 0;
    let proposalsCreated = 0;
    let sent = 0;

    for (let i = 0; i < messages.length; i += batchSize) {
      const slice = messages.slice(i, i + batchSize);
      const res = await this.apiFetch<DiscordIngestResponse>(config, '/api/v1/discord/ingest', {
        method: 'POST',
        body: JSON.stringify({
          source: opts.source,
          mode: opts.mode,
          ruleId: opts.ruleId ?? null,
          queryDsl: opts.queryDsl ?? null,
          targetNotePath: opts.targetNotePath ?? null,
          messages: slice,
        }),
      });
      sent += slice.length;
      totalIngested += res.job.totalIngested;
      totalDeduped += res.job.totalDeduped;
      proposalsCreated += res.proposals.length;
      opts.onBatchSent?.({
        sent,
        total: messages.length,
        ingested: totalIngested,
        deduped: totalDeduped,
      });
    }

    return { totalIngested, totalDeduped, proposalsCreated };
  }
}
