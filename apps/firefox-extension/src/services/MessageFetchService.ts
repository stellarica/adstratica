import type { DiscordNormalizedMessage } from '@adstratica/shared';
import {
  UserDataEnrichmentService,
  type ChannelContextInfo,
  type RawDiscordMessage,
} from './UserDataEnrichmentService';

const DISCORD_API_BASE = 'https://discord.com/api/v9';

export type FetchRunState = 'idle' | 'running' | 'paused' | 'cancelled' | 'completed' | 'error';

export interface DiscordChannelSummary {
  id: string;
  name: string;
  type: number;
  guildId?: string | null;
  guildName?: string | null;
  isDm: boolean;
}

export interface DiscordGuildSummary {
  id: string;
  name: string;
}

export interface FetchMessagesOptions {
  channel: ChannelContextInfo;
  beforeId?: string;
  afterId?: string;
  maxMessages?: number;
  delayMs?: number;
  includeThreads?: boolean;
  onProgress?: (progress: FetchProgressSnapshot) => void;
  onPage?: (messages: DiscordNormalizedMessage[]) => Promise<void> | void;
}

export interface FetchProgressSnapshot {
  state: FetchRunState;
  fetchedCount: number;
  threadsDiscovered: number;
  rateLimitWaitMs: number;
  currentTarget: string;
  error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Discrub-style client-side Discord fetcher.
 * Keeps Discord session auth strictly inside Firefox — NEVER sends credentials to Adstratica.
 */
export class MessageFetchService {
  private readonly enrichment: UserDataEnrichmentService;
  private state: FetchRunState = 'idle';
  private pauseResolvers: Array<() => void> = [];
  private abortController: AbortController | null = null;

  constructor(enrichment?: UserDataEnrichmentService) {
    this.enrichment = enrichment ?? new UserDataEnrichmentService();
  }

  getState(): FetchRunState {
    return this.state;
  }

  pause(): void {
    if (this.state === 'running') {
      this.state = 'paused';
    }
  }

  resume(): void {
    if (this.state === 'paused') {
      this.state = 'running';
      const resolvers = this.pauseResolvers;
      this.pauseResolvers = [];
      for (const r of resolvers) r();
    }
  }

  cancel(): void {
    this.state = 'cancelled';
    this.abortController?.abort();
    const resolvers = this.pauseResolvers;
    this.pauseResolvers = [];
    for (const r of resolvers) r();
  }

  private async waitIfPaused(): Promise<boolean> {
    if (this.state === 'cancelled') return false;
    if (this.state === 'paused') {
      await new Promise<void>((resolve) => {
        this.pauseResolvers.push(resolve);
      });
    }
    return this.state === 'running';
  }

  private async discordGet<T>(
    discordToken: string,
    endpoint: string,
    onRateLimit?: (waitMs: number) => void,
  ): Promise<T> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (this.state === 'cancelled') {
        throw new Error('Scan cancelled by user');
      }
      const res = await fetch(`${DISCORD_API_BASE}${endpoint}`, {
        method: 'GET',
        headers: {
          Authorization: discordToken,
        },
        signal: this.abortController?.signal,
      });

      if (res.status === 429) {
        let waitSec = Number(res.headers.get('Retry-After') ?? '2');
        try {
          const body = (await res.json()) as { retry_after?: number };
          if (typeof body.retry_after === 'number' && Number.isFinite(body.retry_after)) {
            waitSec = Math.max(waitSec, body.retry_after);
          }
        } catch {
          // use header value
        }
        const waitMs = Math.ceil((waitSec + 0.25) * 1000);
        onRateLimit?.(waitMs);
        await sleep(waitMs);
        onRateLimit?.(0);
        continue;
      }

      if (!res.ok) {
        throw new Error(`Discord API ${res.status} on ${endpoint}`);
      }
      return (await res.json()) as T;
    }

    throw new Error(`Exceeded rate-limit retries on ${endpoint}`);
  }

  async listDirectMessages(discordToken: string): Promise<DiscordChannelSummary[]> {
    this.abortController = new AbortController();
    const raw = await this.discordGet<
      Array<{
        id: string;
        type: number;
        name?: string | null;
        recipients?: Array<{ username: string; global_name?: string | null }>;
      }>
    >(discordToken, '/users/@me/channels');

    return raw.map((c) => {
      const recipientLabel = (c.recipients ?? [])
        .map((r) => r.global_name || r.username)
        .join(', ');
      return {
        id: c.id,
        name: c.name || recipientLabel || `DM-${c.id}`,
        type: c.type,
        guildId: null,
        guildName: null,
        isDm: true,
      };
    });
  }

  async listGuilds(discordToken: string): Promise<DiscordGuildSummary[]> {
    this.abortController = new AbortController();
    const raw = await this.discordGet<Array<{ id: string; name: string }>>(
      discordToken,
      '/users/@me/guilds',
    );
    return raw.map((g) => ({ id: g.id, name: g.name }));
  }

  async listGuildChannels(
    discordToken: string,
    guildId: string,
    guildName: string,
  ): Promise<DiscordChannelSummary[]> {
    this.abortController = new AbortController();
    const raw = await this.discordGet<Array<{ id: string; name: string; type: number }>>(
      discordToken,
      `/guilds/${encodeURIComponent(guildId)}/channels`,
    );
    // Keep text, announcement, forum, and thread channels
    const textTypes = new Set([0, 5, 10, 11, 12, 15]);
    return raw
      .filter((c) => textTypes.has(c.type))
      .map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        guildId,
        guildName,
        isDm: false,
      }));
  }

  async discoverChannelThreads(
    discordToken: string,
    channelId: string,
    guildId?: string | null,
  ): Promise<Array<{ id: string; name: string }>> {
    const discovered = new Map<string, string>();
    const endpoints: string[] = [
      `/channels/${encodeURIComponent(channelId)}/threads/archived/public`,
      `/channels/${encodeURIComponent(channelId)}/threads/archived/private`,
    ];
    if (guildId) {
      endpoints.unshift(`/guilds/${encodeURIComponent(guildId)}/threads/active`);
    }

    for (const ep of endpoints) {
      try {
        const res = await this.discordGet<{
          threads?: Array<{ id: string; name: string; parent_id?: string }>;
        }>(discordToken, ep);
        for (const t of res.threads ?? []) {
          if (!t.parent_id || t.parent_id === channelId) {
            discovered.set(t.id, t.name || `thread-${t.id}`);
          }
        }
      } catch {
        // Missing permission for private/archived threads is normal; continue cleanly
      }
    }

    return Array.from(discovered.entries()).map(([id, name]) => ({ id, name }));
  }

  private async fetchSingleStream(
    discordToken: string,
    targetId: string,
    ctx: ChannelContextInfo,
    opts: {
      beforeId?: string;
      afterId?: string;
      maxMessages: number;
      delayMs: number;
      onCount: (delta: number, rateLimitMs?: number) => void;
      onPage?: (messages: DiscordNormalizedMessage[]) => Promise<void> | void;
    },
  ): Promise<DiscordNormalizedMessage[]> {
    const collected: DiscordNormalizedMessage[] = [];
    let before = opts.beforeId;
    let after = opts.afterId;

    while (collected.length < opts.maxMessages) {
      const canContinue = await this.waitIfPaused();
      if (!canContinue) break;

      const limit = Math.min(100, opts.maxMessages - collected.length);
      const params = new URLSearchParams({ limit: String(limit) });
      if (before) params.set('before', before);
      else if (after) params.set('after', after);

      const page = await this.discordGet<RawDiscordMessage[]>(
        discordToken,
        `/channels/${encodeURIComponent(targetId)}/messages?${params.toString()}`,
        (waitMs) => opts.onCount(0, waitMs),
      );
      if (!Array.isArray(page) || page.length === 0) break;

      const normalized = page.map((raw) => this.enrichment.enrichMessage(raw, ctx));
      collected.push(...normalized);
      opts.onCount(normalized.length, 0);
      if (opts.onPage) {
        await opts.onPage(normalized);
      }

      if (page.length < limit) break;

      if (after && !before) {
        // Ascending walk with `after`
        after = page[0].id;
      } else {
        // Descending walk with `before`
        before = page[page.length - 1].id;
      }

      if (opts.delayMs > 0) {
        await sleep(opts.delayMs);
      }
    }

    return collected;
  }

  async fetchMessages(
    discordToken: string,
    options: FetchMessagesOptions,
  ): Promise<DiscordNormalizedMessage[]> {
    this.state = 'running';
    this.abortController = new AbortController();
    const maxMessages = Math.max(1, options.maxMessages ?? 500);
    const delayMs = Math.max(100, options.delayMs ?? 400);

    let fetchedCount = 0;
    let threadsDiscovered = 0;
    let rateLimitWaitMs = 0;
    let currentTarget = options.channel.channelName;

    const emit = (error?: string) => {
      options.onProgress?.({
        state: this.state,
        fetchedCount,
        threadsDiscovered,
        rateLimitWaitMs,
        currentTarget,
        error,
      });
    };

    try {
      emit();
      const all = await this.fetchSingleStream(discordToken, options.channel.channelId, options.channel, {
        beforeId: options.beforeId,
        afterId: options.afterId,
        maxMessages,
        delayMs,
        onCount: (delta, rl) => {
          fetchedCount += delta;
          if (rl !== undefined) rateLimitWaitMs = rl;
          emit();
        },
        onPage: options.onPage,
      });

      if (options.includeThreads && !options.channel.isDm && this.state === 'running') {
        const threads = await this.discoverChannelThreads(
          discordToken,
          options.channel.channelId,
          options.channel.guildId,
        );
        threadsDiscovered = threads.length;
        emit();

        for (const thread of threads) {
          if (all.length >= maxMessages || this.state !== 'running') break;
          currentTarget = `${options.channel.channelName} / ${thread.name}`;
          emit();
          const threadMsgs = await this.fetchSingleStream(
            discordToken,
            thread.id,
            {
              ...options.channel,
              threadId: thread.id,
              threadName: thread.name,
            },
            {
              maxMessages: maxMessages - all.length,
              delayMs,
              onCount: (delta, rl) => {
                fetchedCount += delta;
                if (rl !== undefined) rateLimitWaitMs = rl;
                emit();
              },
              onPage: options.onPage,
            },
          );
          all.push(...threadMsgs);
        }
      }

      if (this.state === 'running') {
        this.state = 'completed';
      }
      emit();
      return all;
    } catch (err) {
      if (this.getState() !== 'cancelled') {
        this.state = 'error';
      }
      const msg = err instanceof Error ? err.message : String(err);
      emit(msg);
      throw err;
    }
  }
}
