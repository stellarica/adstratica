import { inflateRawSync } from 'node:zlib';
import type { DiscordCatalogSyncItem, DiscordNormalizedMessage } from '@adstratica/shared';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const MAX_ZIP_ENTRIES = 10_000;
const MAX_UNCOMPRESSED_TOTAL_BYTES = 128 * 1024 * 1024; // 128 MiB cap against zip bombs

export class DiscordZipParseError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DiscordZipParseError';
    this.statusCode = statusCode;
  }
}

export interface ZipEntryData {
  name: string;
  content: Buffer;
}

/**
 * Pure-Node safe ZIP central-directory parser supporting STORE (0) and DEFLATE (8).
 * Guards against zip bombs and path traversal entries.
 */
export function extractZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  if (zipBuf.length < 22) {
    throw new DiscordZipParseError('Invalid ZIP archive: file too small');
  }

  // Locate End of Central Directory (EOCD) record from end of buffer (max comment 65535 bytes)
  const minOffset = Math.max(0, zipBuf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minOffset; i -= 1) {
    if (zipBuf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new DiscordZipParseError('Invalid ZIP archive: missing End of Central Directory');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new DiscordZipParseError(`ZIP archive exceeds maximum ${MAX_ZIP_ENTRIES} entries`);
  }
  if (cdOffset + cdSize > zipBuf.length) {
    throw new DiscordZipParseError('Corrupted ZIP central directory bounds');
  }

  const entries = new Map<string, Buffer>();
  let cursor = cdOffset;
  let totalUncompressed = 0;
  let totalActualBytes = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== CD_SIGNATURE) {
      throw new DiscordZipParseError('Corrupted ZIP central directory header');
    }

    const compressionMethod = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const rawName = zipBuf.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8');
    cursor += 46 + fileNameLen + extraLen + commentLen;

    const slashNormalized = rawName.replace(/\\/g, '/');
    if (
      slashNormalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(slashNormalized) ||
      slashNormalized.split('/').some((seg) => seg === '..') ||
      rawName.includes('\0')
    ) {
      throw new DiscordZipParseError(
        `Unsafe ZIP entry path rejected (path traversal): '${rawName}'`,
        400,
      );
    }

    const normalizedName = slashNormalized;
    if (!normalizedName || normalizedName.endsWith('/')) {
      continue;
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_TOTAL_BYTES) {
      throw new DiscordZipParseError('ZIP archive uncompressed size exceeds safety limit', 413);
    }

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== LFH_SIGNATURE
    ) {
      throw new DiscordZipParseError(`Corrupted ZIP local header for '${normalizedName}'`);
    }

    const lfhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuf.length) {
      throw new DiscordZipParseError(`Truncated ZIP entry '${normalizedName}'`);
    }

    const remainingBudget = MAX_UNCOMPRESSED_TOTAL_BYTES - totalActualBytes;
    const rawSlice = zipBuf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (compressionMethod === 0) {
      if (rawSlice.length > remainingBudget) {
        throw new DiscordZipParseError('ZIP archive uncompressed size exceeds safety limit', 413);
      }
      content = Buffer.from(rawSlice);
    } else if (compressionMethod === 8) {
      try {
        content = inflateRawSync(rawSlice, { maxOutputLength: remainingBudget });
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          'code' in err &&
          (err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE'
        ) {
          throw new DiscordZipParseError('ZIP archive uncompressed size exceeds safety limit', 413);
        }
        throw new DiscordZipParseError(
          `Failed to decompress '${normalizedName}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      // Unsupported compression method — skip non-essential entry
      continue;
    }

    totalActualBytes += content.length;
    if (totalActualBytes > MAX_UNCOMPRESSED_TOTAL_BYTES) {
      throw new DiscordZipParseError('ZIP archive uncompressed size exceeds safety limit', 413);
    }

    entries.set(normalizedName.toLowerCase(), content);
  }

  return entries;
}

function parseCsvRows(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // ignore CR
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const result: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r += 1) {
    const line = rows[r];
    if (line.length === 1 && line[0] === '') continue;
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = line[c] ?? '';
    }
    result.push(rec);
  }
  return result;
}

function safeJsonParse<T>(buf: Buffer | undefined): T | null {
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf8')) as T;
  } catch {
    return null;
  }
}

export interface ParsedDiscordDataPackage {
  messages: DiscordNormalizedMessage[];
  catalog: DiscordCatalogSyncItem[];
}

/**
 * Parses a Discord Data Package ZIP (messages/index.json, messages/c<id>/channel.json,
 * messages/c<id>/messages.json or messages.csv, account/user.json, servers/index.json).
 */
export function parseDiscordDataPackageZip(zipBuf: Buffer): ParsedDiscordDataPackage {
  const entries = extractZipEntries(zipBuf);
  const catalog: DiscordCatalogSyncItem[] = [];
  const messages: DiscordNormalizedMessage[] = [];

  // 1. Account user info (fallback author for messages exported without per-message author)
  const userJson = safeJsonParse<{
    id?: string;
    username?: string;
    global_name?: string;
    display_name?: string;
  }>(entries.get('account/user.json'));

  const defaultAuthorId = String(userJson?.id ?? 'package_owner');
  const defaultAuthorUsername = String(userJson?.username ?? 'discord_user');
  const defaultAuthorDisplay =
    userJson?.global_name ?? userJson?.display_name ?? defaultAuthorUsername;

  if (userJson?.id) {
    catalog.push({
      kind: 'user',
      externalId: defaultAuthorId,
      name: defaultAuthorUsername,
      metadata: { displayName: defaultAuthorDisplay },
    });
  }

  // 2. Servers index (servers/index.json: { "<guildId>": "<guildName>" })
  const serversIndex = safeJsonParse<Record<string, string>>(entries.get('servers/index.json')) ?? {};
  for (const [gid, gname] of Object.entries(serversIndex)) {
    if (gid && gname) {
      catalog.push({ kind: 'guild', externalId: gid, name: gname });
    }
  }

  // 3. Messages index (messages/index.json: { "<channelId>": "<channelName>" })
  const messagesIndex =
    safeJsonParse<Record<string, string>>(entries.get('messages/index.json')) ?? {};

  // Discover channel folders (messages/c<channelId>/...)
  const channelFolders = new Map<string, { channelJson?: Buffer; messagesJson?: Buffer; messagesCsv?: Buffer }>();
  for (const [entryPath, content] of entries.entries()) {
    const match = /^(?:.*\/)?messages\/c?([^/]+)\/(channel\.json|messages\.json|messages\.csv)$/i.exec(
      entryPath,
    );
    if (!match) continue;
    const folderId = match[1];
    const filename = match[2].toLowerCase();
    let bucket = channelFolders.get(folderId);
    if (!bucket) {
      bucket = {};
      channelFolders.set(folderId, bucket);
    }
    if (filename === 'channel.json') bucket.channelJson = content;
    else if (filename === 'messages.json') bucket.messagesJson = content;
    else if (filename === 'messages.csv') bucket.messagesCsv = content;
  }

  for (const [folderId, files] of channelFolders.entries()) {
    const chanMeta = safeJsonParse<{
      id?: string;
      type?: number | string;
      name?: string;
      guild?: { id?: string; name?: string };
      recipients?: string[];
    }>(files.channelJson);

    const channelId = String(chanMeta?.id ?? folderId);
    const guildId = chanMeta?.guild?.id ? String(chanMeta.guild.id) : null;
    const guildName =
      chanMeta?.guild?.name ?? (guildId ? serversIndex[guildId] ?? null : null);
    const isDm =
      !guildId ||
      chanMeta?.type === 1 ||
      chanMeta?.type === 3 ||
      String(chanMeta?.type ?? '').toUpperCase().includes('DM');
    const isThread =
      chanMeta?.type === 10 ||
      chanMeta?.type === 11 ||
      chanMeta?.type === 12 ||
      String(chanMeta?.type ?? '').toUpperCase().includes('THREAD');

    const rawChannelName =
      chanMeta?.name ??
      messagesIndex[channelId] ??
      (isDm ? `DM-${channelId}` : `channel-${channelId}`);
    const channelName = String(rawChannelName).replace(/^#/, '');

    if (guildId && guildName) {
      catalog.push({ kind: 'guild', externalId: guildId, name: guildName });
    }
    catalog.push({
      kind: isDm ? 'dm' : isThread ? 'thread' : 'channel',
      externalId: channelId,
      name: channelName,
      parentId: guildId,
    });

    // Prefer messages.json, fallback to messages.csv
    const rawItems: Array<Record<string, unknown>> = [];
    if (files.messagesJson) {
      const parsed = safeJsonParse<unknown>(files.messagesJson);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            rawItems.push(item as Record<string, unknown>);
          }
        }
      }
    } else if (files.messagesCsv) {
      const csvRows = parseCsvRows(files.messagesCsv.toString('utf8'));
      for (const row of csvRows) {
        rawItems.push(row);
      }
    }

    for (const item of rawItems) {
      const msgId = String(item.ID ?? item.id ?? item.messageId ?? '').trim();
      if (!msgId) continue;

      const rawTs = String(item.Timestamp ?? item.timestamp ?? '').trim();
      const tsMs = rawTs ? Date.parse(rawTs) : Date.now();
      const content = String(item.Contents ?? item.content ?? '');

      const rawAttachments = item.Attachments ?? item.attachments;
      const attachments: DiscordNormalizedMessage['attachments'] = [];
      if (typeof rawAttachments === 'string' && rawAttachments.trim()) {
        const urls = rawAttachments
          .split(/[\s,]+/)
          .map((u) => u.trim())
          .filter(Boolean);
        urls.forEach((url, idx) => {
          const filename = url.split('/').pop()?.split('?')[0] || `attachment-${idx + 1}`;
          attachments.push({ id: `${msgId}-att-${idx}`, filename, url });
        });
      } else if (Array.isArray(rawAttachments)) {
        rawAttachments.forEach((a, idx) => {
          if (a && typeof a === 'object') {
            const ao = a as Record<string, unknown>;
            attachments.push({
              id: String(ao.id ?? `${msgId}-att-${idx}`),
              filename: String(ao.filename ?? `attachment-${idx + 1}`),
              url: ao.url ? String(ao.url) : undefined,
              contentType: ao.content_type ? String(ao.content_type) : undefined,
            });
          }
        });
      }

      const authorObj =
        item.author && typeof item.author === 'object'
          ? (item.author as Record<string, unknown>)
          : null;
      const authorId = String(authorObj?.id ?? item.authorId ?? defaultAuthorId);
      const authorUsername = String(
        authorObj?.username ?? item.authorUsername ?? defaultAuthorUsername,
      );
      const authorDisplayName = String(
        authorObj?.global_name ??
          authorObj?.displayName ??
          item.authorDisplayName ??
          defaultAuthorDisplay,
      );

      messages.push({
        messageId: msgId,
        channelId,
        channelName,
        guildId,
        guildName,
        threadId: isThread ? channelId : null,
        threadName: isThread ? channelName : null,
        isDm,
        authorId,
        authorUsername,
        authorDisplayName,
        authorIsBot: Boolean(authorObj?.bot ?? item.authorIsBot ?? false),
        content,
        timestampMs: Number.isNaN(tsMs) ? Date.now() : tsMs,
        timestamp: rawTs || undefined,
        attachments,
        pinned: Boolean(item.pinned ?? false),
        replyToMessageId: item.replyToMessageId ? String(item.replyToMessageId) : null,
      });
    }
  }

  return { messages, catalog };
}
