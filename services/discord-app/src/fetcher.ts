import {
  ChannelType,
  type Collection,
  type GuildBasedChannel,
  type Message,
  type TextBasedChannel,
} from 'discord.js';
import type { DiscordNormalizedMessage } from '@adstratica/shared';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeDiscordJsMessage(msg: Message): DiscordNormalizedMessage {
  const channel = msg.channel;
  const isDm =
    channel.type === ChannelType.DM || channel.type === ChannelType.GroupDM || !msg.guild;
  const isThread =
    channel.type === ChannelType.PublicThread ||
    channel.type === ChannelType.PrivateThread ||
    channel.type === ChannelType.AnnouncementThread;

  const guildChannel = !isDm ? (channel as GuildBasedChannel) : null;
  const channelName = isDm
    ? channel.type === ChannelType.DM
      ? `DM-${msg.author.username}`
      : `GroupDM-${channel.id}`
    : isThread && 'parent' in channel && channel.parent
      ? channel.parent.name
      : (guildChannel?.name ?? channel.id);

  const threadId = isThread ? channel.id : null;
  const threadName = isThread && 'name' in channel ? channel.name : null;

  const attachments = Array.from(msg.attachments.values()).map((a) => ({
    id: a.id,
    filename: a.name ?? 'attachment',
    url: a.url,
    contentType: a.contentType ?? undefined,
    size: a.size,
  }));

  const embeds = msg.embeds.map((e) => ({
    title: e.title ?? undefined,
    description: e.description ?? undefined,
    url: e.url ?? undefined,
  }));

  const reactions = Array.from(msg.reactions.cache.values()).map((r) => ({
    emoji: r.emoji.name ?? r.emoji.id ?? 'reaction',
    count: r.count,
  }));

  const mentions = Array.from(msg.mentions.users.values()).map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.globalName ?? u.displayName ?? u.username,
  }));

  return {
    messageId: msg.id,
    channelId: isThread && 'parentId' in channel && channel.parentId ? channel.parentId : channel.id,
    channelName,
    guildId: msg.guildId ?? null,
    guildName: msg.guild?.name ?? null,
    threadId,
    threadName,
    isDm,
    authorId: msg.author.id,
    authorUsername: msg.author.username,
    authorDisplayName: msg.author.globalName ?? msg.author.displayName ?? msg.author.username,
    authorNickname: msg.member?.nickname ?? undefined,
    authorIsBot: msg.author.bot,
    content: msg.content ?? '',
    timestampMs: msg.createdTimestamp,
    timestamp: new Date(msg.createdTimestamp).toISOString(),
    editedTimestampMs: msg.editedTimestamp ?? null,
    attachments,
    embeds,
    reactions,
    mentions,
    replyToMessageId: msg.reference?.messageId ?? null,
    pinned: msg.pinned,
    isThreadStarter: isThread && msg.id === channel.id,
    jumpUrl: msg.url,
  };
}

/**
 * Fetches paginated message history from a Discord text channel with clean rate-limit spacing.
 */
export async function fetchChannelMessagesRateLimited(
  channel: TextBasedChannel,
  opts: { maxMessages: number; delayMs: number },
): Promise<DiscordNormalizedMessage[]> {
  if (!('messages' in channel)) return [];
  const results: DiscordNormalizedMessage[] = [];
  let beforeId: string | undefined;

  while (results.length < opts.maxMessages) {
    const remaining = opts.maxMessages - results.length;
    const limit = Math.min(100, remaining);
    const batch: Collection<string, Message> = await channel.messages.fetch({
      limit,
      ...(beforeId ? { before: beforeId } : {}),
    });
    if (batch.size === 0) break;

    const sorted = Array.from(batch.values()).sort(
      (a, b) => a.createdTimestamp - b.createdTimestamp,
    );
    for (const m of sorted) {
      results.push(normalizeDiscordJsMessage(m));
    }

    const oldest = Array.from(batch.values()).reduce((min, cur) =>
      cur.createdTimestamp < min.createdTimestamp ? cur : min,
    );
    beforeId = oldest.id;
    if (batch.size < limit) break;
    await sleep(opts.delayMs);
  }

  return results;
}

/**
 * Captures a target message plus its upstream reply chain (up to maxDepth) for context-menu capture.
 */
export async function fetchMessageReplyChain(
  target: Message,
  maxDepth = 8,
): Promise<DiscordNormalizedMessage[]> {
  const chain: Message[] = [target];
  let current: Message = target;

  for (let i = 0; i < maxDepth; i += 1) {
    const refId = current.reference?.messageId;
    if (!refId || !('messages' in current.channel)) break;
    try {
      const parent = await current.channel.messages.fetch(refId);
      chain.unshift(parent);
      current = parent;
    } catch {
      break;
    }
  }

  return chain.map(normalizeDiscordJsMessage);
}
