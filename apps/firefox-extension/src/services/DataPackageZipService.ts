import {
  evaluateDiscordQuery,
  type DiscordCatalogSyncItem,
  type DiscordNormalizedMessage,
} from '@adstratica/shared';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

async function inflateRawBrowser(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  await writer.write(copy);
  await writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function extractZipInBrowser(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 22) throw new Error('Invalid ZIP file');

  const minOff = Math.max(0, bytes.length - 22 - 65535);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minOff; i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Missing ZIP End of Central Directory');

  const totalEntries = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, Uint8Array>();

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CD_SIG) break;
    const method = view.getUint16(cursor + 10, true);
    const compSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const lfhOffset = view.getUint32(cursor + 42, true);

    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;
    const norm = rawName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (!norm || norm.endsWith('/') || norm.includes('..')) continue;

    // Only decompress Discord package metadata & message files
    if (
      !norm.endsWith('account/user.json') &&
      !norm.endsWith('servers/index.json') &&
      !norm.endsWith('messages/index.json') &&
      !/(?:^|\/)messages\/c?[^/]+\/(channel\.json|messages\.json|messages\.csv)$/.test(norm)
    ) {
      continue;
    }

    if (lfhOffset + 30 > bytes.length || view.getUint32(lfhOffset, true) !== LFH_SIG) continue;
    const lfhNameLen = view.getUint16(lfhOffset + 26, true);
    const lfhExtraLen = view.getUint16(lfhOffset + 28, true);
    const start = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const slice = bytes.subarray(start, start + compSize);

    if (method === 0) {
      entries.set(norm, slice);
    } else if (method === 8) {
      entries.set(norm, await inflateRawBrowser(slice));
    }
  }

  return entries;
}

function parseCsvSimple(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? '';
    });
    return obj;
  });
}

/**
 * Offline client-side Discord Data Package ZIP parser & local queryDsl evaluator.
 */
export async function parseAndFilterDataPackageZip(
  file: File | Blob,
  queryDsl?: string,
): Promise<{
  totalParsed: number;
  matched: DiscordNormalizedMessage[];
  catalog: DiscordCatalogSyncItem[];
}> {
  const entries = await extractZipInBrowser(await file.arrayBuffer());
  const dec = new TextDecoder('utf-8');
  const readJson = <T,>(key: string): T | null => {
    const b = entries.get(key);
    if (!b) return null;
    try {
      return JSON.parse(dec.decode(b)) as T;
    } catch {
      return null;
    }
  };

  const user = readJson<{ id?: string; username?: string; global_name?: string }>('account/user.json');
  const serversIndex = readJson<Record<string, string>>('servers/index.json') ?? {};
  const messagesIndex = readJson<Record<string, string>>('messages/index.json') ?? {};

  const authorId = user?.id ?? 'package_owner';
  const authorUsername = user?.username ?? 'discord_user';
  const authorDisplayName = user?.global_name ?? authorUsername;

  const catalog: DiscordCatalogSyncItem[] = [];
  for (const [gid, gname] of Object.entries(serversIndex)) {
    catalog.push({ kind: 'guild', externalId: gid, name: gname });
  }

  const folders = new Map<string, { channel?: Uint8Array; json?: Uint8Array; csv?: Uint8Array }>();
  for (const [key, val] of entries.entries()) {
    const m = /(?:^|\/)messages\/c?([^/]+)\/(channel\.json|messages\.json|messages\.csv)$/.exec(key);
    if (!m) continue;
    const id = m[1];
    const bucket = folders.get(id) ?? {};
    if (m[2] === 'channel.json') bucket.channel = val;
    else if (m[2] === 'messages.json') bucket.json = val;
    else if (m[2] === 'messages.csv') bucket.csv = val;
    folders.set(id, bucket);
  }

  const messages: DiscordNormalizedMessage[] = [];
  for (const [folderId, bucket] of folders.entries()) {
    let chanMeta: { id?: string; name?: string; type?: number; guild?: { id?: string; name?: string } } | null = null;
    if (bucket.channel) {
      try {
        chanMeta = JSON.parse(dec.decode(bucket.channel));
      } catch {
        chanMeta = null;
      }
    }
    const channelId = String(chanMeta?.id ?? folderId);
    const guildId = chanMeta?.guild?.id ? String(chanMeta.guild.id) : null;
    const guildName = chanMeta?.guild?.name ?? (guildId ? serversIndex[guildId] ?? null : null);
    const isDm = !guildId || chanMeta?.type === 1 || chanMeta?.type === 3;
    const channelName = String(
      chanMeta?.name ?? messagesIndex[channelId] ?? (isDm ? `DM-${channelId}` : `channel-${channelId}`),
    );

    catalog.push({
      kind: isDm ? 'dm' : 'channel',
      externalId: channelId,
      name: channelName,
      parentId: guildId,
    });

    const items: Array<Record<string, unknown>> = [];
    if (bucket.json) {
      try {
        const parsed = JSON.parse(dec.decode(bucket.json));
        if (Array.isArray(parsed)) items.push(...parsed);
      } catch {
        // skip invalid JSON
      }
    } else if (bucket.csv) {
      items.push(...parseCsvSimple(dec.decode(bucket.csv)));
    }

    for (const item of items) {
      const messageId = String(item.ID ?? item.id ?? '').trim();
      if (!messageId) continue;
      const tsStr = String(item.Timestamp ?? item.timestamp ?? '');
      const tsMs = tsStr ? Date.parse(tsStr) || Date.now() : Date.now();
      messages.push({
        messageId,
        channelId,
        channelName,
        guildId,
        guildName,
        isDm,
        authorId,
        authorUsername,
        authorDisplayName,
        content: String(item.Contents ?? item.content ?? ''),
        timestampMs: tsMs,
        timestamp: tsStr || undefined,
      });
    }
  }

  const matched =
    queryDsl && queryDsl.trim() ? evaluateDiscordQuery(queryDsl.trim(), messages) : messages;

  return {
    totalParsed: messages.length,
    matched,
    catalog,
  };
}
