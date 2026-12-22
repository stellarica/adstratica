import type {
  DiscordMessageAttachment,
  DiscordMessageEmbed,
  DiscordMessageMention,
  DiscordMessageReaction,
  DiscordNormalizedMessage,
} from '@adstratica/shared';

export interface RawDiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

export interface RawDiscordGuildMember {
  user?: RawDiscordUser;
  nick?: string | null;
}

export interface RawDiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: RawDiscordUser;
  member?: RawDiscordGuildMember;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  pinned?: boolean;
  attachments?: Array<{
    id: string;
    filename: string;
    url?: string;
    content_type?: string;
    size?: number;
  }>;
  embeds?: Array<{
    title?: string;
    description?: string;
    url?: string;
  }>;
  reactions?: Array<{
    emoji: { id?: string | null; name?: string | null };
    count: number;
  }>;
  mentions?: RawDiscordUser[];
  message_reference?: { message_id?: string };
}

export interface ChannelContextInfo {
  channelId: string;
  channelName: string;
  guildId?: string | null;
  guildName?: string | null;
  threadId?: string | null;
  threadName?: string | null;
  isDm?: boolean;
}

/**
 * Discrub-style enrichment service that resolves and caches guild nicknames,
 * display names, mentions, and reaction summaries strictly client-side in Firefox.
 */
export class UserDataEnrichmentService {
  private readonly userCache = new Map<string, { username: string; displayName: string }>();
  private readonly nickCache = new Map<string, string>();
  private readonly reactionUsersCache = new Map<string, string[]>();

  registerMember(guildId: string, member: RawDiscordGuildMember): void {
    const userId = member.user?.id;
    if (!userId) return;
    if (member.user) {
      this.userCache.set(userId, {
        username: member.user.username,
        displayName: member.user.global_name || member.user.username,
      });
    }
    if (member.nick) {
      this.nickCache.set(`${guildId}:${userId}`, member.nick);
    }
  }

  registerReactionUsers(messageId: string, emoji: string, usernames: string[]): void {
    this.reactionUsersCache.set(`${messageId}:${emoji}`, usernames);
  }

  enrichMessage(raw: RawDiscordMessage, ctx: ChannelContextInfo): DiscordNormalizedMessage {
    const userId = raw.author.id;
    const displayName =
      raw.author.global_name ||
      this.userCache.get(userId)?.displayName ||
      raw.author.username;

    this.userCache.set(userId, {
      username: raw.author.username,
      displayName,
    });

    const guildKey = ctx.guildId ? `${ctx.guildId}:${userId}` : '';
    if (raw.member?.nick && guildKey) {
      this.nickCache.set(guildKey, raw.member.nick);
    }
    const nickname = raw.member?.nick || (guildKey ? this.nickCache.get(guildKey) : undefined);

    const attachments: DiscordMessageAttachment[] = (raw.attachments ?? []).map((a) => ({
      id: a.id,
      filename: a.filename,
      url: a.url,
      contentType: a.content_type,
      size: a.size,
    }));

    const embeds: DiscordMessageEmbed[] = (raw.embeds ?? []).map((e) => ({
      title: e.title,
      description: e.description,
      url: e.url,
    }));

    const reactions: DiscordMessageReaction[] = (raw.reactions ?? []).map((r) => {
      const emoji = r.emoji.name || r.emoji.id || 'reaction';
      const cachedUsers = this.reactionUsersCache.get(`${raw.id}:${emoji}`);
      return {
        emoji,
        count: r.count,
        ...(cachedUsers ? { users: cachedUsers } : {}),
      };
    });

    const mentions: DiscordMessageMention[] = (raw.mentions ?? []).map((m) => ({
      id: m.id,
      username: m.username,
      displayName: m.global_name || m.username,
    }));

    const timestampMs = Date.parse(raw.timestamp) || Date.now();
    const editedTimestampMs = raw.edited_timestamp ? Date.parse(raw.edited_timestamp) || null : null;

    return {
      messageId: raw.id,
      channelId: ctx.channelId,
      channelName: ctx.channelName,
      guildId: ctx.guildId ?? null,
      guildName: ctx.guildName ?? null,
      threadId: ctx.threadId ?? null,
      threadName: ctx.threadName ?? null,
      isDm: Boolean(ctx.isDm || !ctx.guildId),
      authorId: userId,
      authorUsername: raw.author.username,
      authorDisplayName: displayName,
      authorNickname: nickname,
      authorIsBot: Boolean(raw.author.bot),
      content: raw.content ?? '',
      timestampMs,
      timestamp: raw.timestamp,
      editedTimestampMs,
      attachments,
      embeds,
      reactions,
      mentions,
      replyToMessageId: raw.message_reference?.message_id ?? null,
      pinned: Boolean(raw.pinned),
      isThreadStarter: Boolean(ctx.threadId && raw.id === ctx.threadId),
      jumpUrl: ctx.guildId
        ? `https://discord.com/channels/${ctx.guildId}/${ctx.threadId || ctx.channelId}/${raw.id}`
        : `https://discord.com/channels/@me/${ctx.channelId}/${raw.id}`,
    };
  }
}
