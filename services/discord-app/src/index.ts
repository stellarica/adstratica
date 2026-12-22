import {
  ChannelType,
  Client,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type MessageContextMenuCommandInteraction,
} from 'discord.js';
import {
  evaluateDiscordQuery,
  tryParseDiscordQuery,
  type DiscordAutocompleteCatalog,
  type DiscordCatalogSyncItem,
  type DiscordCopilotMode,
  type DiscordNormalizedMessage,
} from '@adstratica/shared';
import { AdstraticaDiscordClient } from './adstraticaClient.js';
import { buildSlashQueryAutocompleteChoices } from './autocomplete.js';
import { loadDiscordAppConfig } from './config.js';
import {
  fetchChannelMessagesRateLimited,
  fetchMessageReplyChain,
  normalizeDiscordJsMessage,
} from './fetcher.js';

function collectLiveCatalogFromClient(client: Client): {
  syncItems: DiscordCatalogSyncItem[];
  autocomplete: DiscordAutocompleteCatalog;
} {
  const syncItems: DiscordCatalogSyncItem[] = [];
  const guilds: NonNullable<DiscordAutocompleteCatalog['guilds']> = [];
  const channels: NonNullable<DiscordAutocompleteCatalog['channels']> = [];
  const threads: NonNullable<DiscordAutocompleteCatalog['threads']> = [];
  const users: NonNullable<DiscordAutocompleteCatalog['users']> = [];
  const seenUsers = new Set<string>();

  for (const guild of client.guilds.cache.values()) {
    guilds.push({ id: guild.id, name: guild.name });
    syncItems.push({ kind: 'guild', externalId: guild.id, name: guild.name });

    for (const ch of guild.channels.cache.values()) {
      if (
        ch.type === ChannelType.PublicThread ||
        ch.type === ChannelType.PrivateThread ||
        ch.type === ChannelType.AnnouncementThread
      ) {
        threads.push({ id: ch.id, name: ch.name, channelId: ch.parentId ?? null });
        syncItems.push({
          kind: 'thread',
          externalId: ch.id,
          name: ch.name,
          parentId: ch.parentId ?? null,
        });
      } else if (ch.isTextBased()) {
        channels.push({ id: ch.id, name: ch.name, guildId: guild.id });
        syncItems.push({
          kind: 'channel',
          externalId: ch.id,
          name: ch.name,
          parentId: guild.id,
        });
      }
    }

    for (const member of guild.members.cache.values()) {
      if (seenUsers.has(member.id)) continue;
      seenUsers.add(member.id);
      users.push({
        id: member.id,
        username: member.user.username,
        displayName: member.displayName,
      });
      syncItems.push({
        kind: 'user',
        externalId: member.id,
        name: member.user.username,
        metadata: { displayName: member.displayName },
      });
    }
  }

  return {
    syncItems,
    autocomplete: { guilds, channels, threads, dms: [], users },
  };
}

async function streamBatchesToAdstratica(
  adstratica: AdstraticaDiscordClient,
  messages: DiscordNormalizedMessage[],
  opts: {
    batchSize: number;
    mode: DiscordCopilotMode;
    queryDsl?: string;
    targetNotePath?: string | null;
  },
): Promise<{ jobs: number; totalIngested: number; totalDeduped: number; proposals: number }> {
  let jobs = 0;
  let totalIngested = 0;
  let totalDeduped = 0;
  let proposals = 0;

  for (let i = 0; i < messages.length; i += opts.batchSize) {
    const slice = messages.slice(i, i + opts.batchSize);
    const res = await adstratica.ingestBatch({
      source: 'discord_app',
      mode: opts.mode,
      queryDsl: opts.queryDsl ?? null,
      targetNotePath: opts.targetNotePath ?? null,
      messages: slice,
    });
    jobs += 1;
    totalIngested += res.job.totalIngested;
    totalDeduped += res.job.totalDeduped;
    proposals += res.proposals.length;
  }

  return { jobs, totalIngested, totalDeduped, proposals };
}

export async function startDiscordApp(): Promise<Client> {
  const config = loadDiscordAppConfig();
  if (!config.botToken) {
    throw new Error('DISCORD_BOT_TOKEN is required to start @adstratica/discord-app');
  }

  const adstratica = new AdstraticaDiscordClient(
    config.adstraticaApiUrl,
    config.adstraticaBearerToken,
  );

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel, Partials.Message],
  });

  let cachedRemoteCatalog: DiscordAutocompleteCatalog = {};

  const refreshCatalog = async () => {
    const live = collectLiveCatalogFromClient(client);
    try {
      if (live.syncItems.length > 0 && config.adstraticaBearerToken) {
        await adstratica.syncCatalog(live.syncItems);
      }
      if (config.adstraticaBearerToken) {
        cachedRemoteCatalog = await adstratica.fetchAutocompleteCatalog();
      }
    } catch (err) {
      console.warn('Adstratica catalog sync skipped:', err instanceof Error ? err.message : err);
    }
  };

  client.once('ready', async () => {
    console.log(`Adstratica Discord App logged in as ${client.user?.tag}`);
    await refreshCatalog();
  });

  const handleAutocomplete = async (interaction: AutocompleteInteraction) => {
    if (interaction.commandName !== 'adstratica') return;
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'query') return;

    const live = collectLiveCatalogFromClient(client).autocomplete;
    const merged: DiscordAutocompleteCatalog = {
      guilds: [...(live.guilds ?? []), ...(cachedRemoteCatalog.guilds ?? [])],
      channels: [...(live.channels ?? []), ...(cachedRemoteCatalog.channels ?? [])],
      threads: [...(live.threads ?? []), ...(cachedRemoteCatalog.threads ?? [])],
      dms: cachedRemoteCatalog.dms ?? [],
      users: [...(live.users ?? []), ...(cachedRemoteCatalog.users ?? [])],
    };
    const choices = buildSlashQueryAutocompleteChoices(focused.value, merged);
    await interaction.respond(choices);
  };

  const handleSlashCommand = async (interaction: ChatInputCommandInteraction) => {
    if (interaction.commandName !== 'adstratica') return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'rules') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const rules = await adstratica.listRules();
        if (rules.length === 0) {
          await interaction.editReply('No saved Discord scan rules found in Adstratica.');
          return;
        }
        const lines = rules.slice(0, 15).map(
          (r) => `• **${r.name}** (\`${r.mode}\`): \`${r.queryDsl.slice(0, 90)}\``,
        );
        await interaction.editReply(`**Adstratica Scan Rules (${rules.length}):**\n${lines.join('\n')}`);
      } catch (err) {
        await interaction.editReply(
          `Failed to load rules: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }

    if (sub === 'scan') {
      const query = interaction.options.getString('query', true);
      const mode = (interaction.options.getString('mode') ?? 'note_taking') as DiscordCopilotMode;
      const target = interaction.options.getString('target');
      const limit = interaction.options.getInteger('limit') ?? 100;

      const parsed = tryParseDiscordQuery(query);
      if (!parsed.ok) {
        await interaction.reply({
          content: `Invalid filter DSL at position ${parsed.position}: ${parsed.error}`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!interaction.channel || !('messages' in interaction.channel)) {
        await interaction.reply({
          content:
            'Cannot read channel history in this context (User-Installable DM/private channel). Use the "Send to Adstratica" message context menu or the Firefox Extension for DMs!',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const rawMessages = await fetchChannelMessagesRateLimited(interaction.channel, {
          maxMessages: Math.min(limit, config.maxMessagesPerScan),
          delayMs: config.fetchDelayMs,
        });
        const matched = evaluateDiscordQuery(parsed.ast, rawMessages);
        if (matched.length === 0) {
          await interaction.editReply(
            `Scanned ${rawMessages.length} messages, but 0 matched \`${query}\`.`,
          );
          return;
        }
        const stats = await streamBatchesToAdstratica(adstratica, matched, {
          batchSize: config.batchSize,
          mode,
          queryDsl: query,
          targetNotePath: target,
        });
        await interaction.editReply(
          `Adstratica scan complete (\`${mode}\`): scanned ${rawMessages.length}, matched ${matched.length}, ingested ${stats.totalIngested}, deduped ${stats.totalDeduped}${stats.proposals ? `, profile proposals queued: ${stats.proposals}` : ''}.`,
        );
      } catch (err) {
        await interaction.editReply(
          `Adstratica scan failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  const handleContextMenu = async (interaction: MessageContextMenuCommandInteraction) => {
    if (interaction.commandName !== 'Send to Adstratica') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const messages = interaction.targetMessage.reference?.messageId
        ? await fetchMessageReplyChain(interaction.targetMessage)
        : [normalizeDiscordJsMessage(interaction.targetMessage)];
      const stats = await streamBatchesToAdstratica(adstratica, messages, {
        batchSize: config.batchSize,
        mode: 'note_taking',
      });
      await interaction.editReply(
        `Sent ${messages.length} message(s) to Adstratica (ingested: ${stats.totalIngested}, deduped: ${stats.totalDeduped}).`,
      );
    } catch (err) {
      await interaction.editReply(
        `Failed to send message to Adstratica: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  client.on('interactionCreate', async (interaction: Interaction) => {
    try {
      if (interaction.isAutocomplete()) {
        await handleAutocomplete(interaction);
      } else if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction);
      } else if (interaction.isMessageContextMenuCommand()) {
        await handleContextMenu(interaction);
      }
    } catch (err) {
      console.error('Interaction handling error:', err);
    }
  });

  await client.login(config.botToken);
  return client;
}

const isEntrypoint =
  process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isEntrypoint) {
  startDiscordApp().catch((err) => {
    console.error('Failed to start Adstratica Discord App:', err);
    process.exit(1);
  });
}
