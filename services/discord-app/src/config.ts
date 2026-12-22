export interface DiscordAppConfig {
  botToken: string;
  applicationId: string;
  adstraticaApiUrl: string;
  adstraticaBearerToken: string;
  devGuildId?: string;
  batchSize: number;
  fetchDelayMs: number;
  maxMessagesPerScan: number;
}

export function loadDiscordAppConfig(env: NodeJS.ProcessEnv = process.env): DiscordAppConfig {
  const botToken = (env.DISCORD_BOT_TOKEN ?? '').trim();
  const applicationId = (env.DISCORD_APPLICATION_ID ?? '').trim();
  const adstraticaApiUrl = (env.ADSTRATICA_API_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const adstraticaBearerToken = (env.ADSTRATICA_BEARER_TOKEN ?? '').trim();
  const devGuildId = env.DISCORD_GUILD_ID?.trim() || undefined;
  const batchSize = Math.max(10, Math.min(500, Number(env.DISCORD_BATCH_SIZE ?? 100) || 100));
  const fetchDelayMs = Math.max(100, Math.min(5000, Number(env.DISCORD_FETCH_DELAY_MS ?? 350) || 350));
  const maxMessagesPerScan = Math.max(
    10,
    Math.min(5000, Number(env.DISCORD_MAX_MESSAGES ?? 500) || 500),
  );

  return {
    botToken,
    applicationId,
    adstraticaApiUrl,
    adstraticaBearerToken,
    devGuildId,
    batchSize,
    fetchDelayMs,
    maxMessagesPerScan,
  };
}
