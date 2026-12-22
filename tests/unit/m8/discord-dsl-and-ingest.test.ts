import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  DiscordQueryDslError,
  astToGuiFilter,
  evaluateDiscordQuery,
  formatDiscordQuery,
  getDiscordQueryCompletions,
  guiFilterToQuery,
  parseDiscordQuery,
  queryToGuiFilter,
  tryParseDiscordQuery,
  type DiscordAutocompleteCatalog,
  type DiscordConfigDto,
  type DiscordIngestResponse,
  type DiscordNormalizedMessage,
  type DiscordPairingTokenResponse,
  type DiscordProfileProposal,
  type DiscordProposalApproveResponse,
  type DiscordScanRule,
  type MindspaceLayer,
  type MindspaceNode,
  type RelEdge,
  type RelEntity,
  type RelSystemMember,
} from '../../../packages/shared/dist/index.js';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  DiscordZipParseError,
  extractZipEntries,
} from '../../../apps/server/dist/modules/discord/zipParser.js';

// ==================== Shared Fixtures ====================

const SAMPLE_CATALOG: DiscordAutocompleteCatalog = {
  guilds: [
    { id: 'g1', name: 'Campaign Hub' },
    { id: 'g2', name: 'DevLounge' },
  ],
  channels: [
    { id: 'c1', name: 'general', guildId: 'g1' },
    { id: 'c2', name: 'lore-notes', guildId: 'g1' },
    { id: 'c3', name: 'engineering', guildId: 'g2' },
  ],
  threads: [{ id: 't1', name: 'Session 12', channelId: 'c2' }],
  dms: [{ id: 'dm1', name: 'alice' }],
  users: [
    { id: '100000000000000001', username: 'alice', displayName: 'Alice' },
    { id: '100000000000000002', username: 'bob', displayName: 'Bob' },
    { id: '100000000000000003', username: 'dicebot', displayName: 'DiceBot' },
  ],
};

const SAMPLE_MESSAGES: DiscordNormalizedMessage[] = [
  {
    messageId: 'm1',
    channelId: 'c1',
    channelName: 'general',
    guildId: 'g1',
    guildName: 'Campaign Hub',
    isDm: false,
    authorId: '100000000000000001',
    authorUsername: 'alice',
    authorDisplayName: 'Alice',
    authorNickname: 'DM Alice',
    authorIsBot: false,
    content: 'Check out the dragon map at https://example.com/map @bob',
    timestampMs: Date.parse('2026-03-02T10:00:00Z'),
    attachments: [{ id: 'a1', filename: 'dragon-map.png', contentType: 'image/png' }],
    embeds: [{ title: 'Dragon Map', url: 'https://example.com/map' }],
    reactions: [{ emoji: '🔥', count: 4 }, { emoji: '👍', count: 2 }],
    mentions: [{ id: '100000000000000002', username: 'bob', displayName: 'Bob' }],
    pinned: true,
    replyToMessageId: null,
    isThreadStarter: false,
  },
  {
    messageId: 'm2',
    channelId: 'c2',
    channelName: 'lore-notes',
    guildId: 'g1',
    guildName: 'Campaign Hub',
    threadId: 't1',
    threadName: 'Session 12',
    isDm: false,
    authorId: '100000000000000002',
    authorUsername: 'bob',
    authorDisplayName: 'Bob',
    authorIsBot: false,
    content: 'We met Lord Vaelen in Ironhold and rolled d20 for persuasion!',
    timestampMs: Date.parse('2026-03-05T15:30:00Z'),
    reactions: [{ emoji: '🎲', count: 1 }],
    mentions: [],
    pinned: false,
    replyToMessageId: 'm1',
    isThreadStarter: true,
  },
  {
    messageId: 'm3',
    channelId: 'c2',
    channelName: 'lore-notes',
    guildId: 'g1',
    guildName: 'Campaign Hub',
    threadId: 't1',
    threadName: 'Session 12',
    isDm: false,
    authorId: '100000000000000003',
    authorUsername: 'dicebot',
    authorDisplayName: 'DiceBot',
    authorIsBot: true,
    content: 'Roll d20 result: 19',
    timestampMs: Date.parse('2026-03-05T15:31:00Z'),
    reactions: [],
    mentions: [],
    pinned: false,
    replyToMessageId: 'm2',
    isThreadStarter: false,
  },
  {
    messageId: 'm4',
    channelId: 'dm1',
    channelName: 'alice',
    guildId: null,
    guildName: null,
    isDm: true,
    authorId: '100000000000000001',
    authorUsername: 'alice',
    authorDisplayName: 'Alice',
    authorIsBot: false,
    content: 'Hey! Just a quick update: my pronouns are she/they now and I moved to Portland.',
    timestampMs: Date.parse('2026-03-10T20:00:00Z'),
    reactions: [],
    mentions: [],
    pinned: false,
    replyToMessageId: null,
    isThreadStarter: false,
  },
  {
    messageId: 'm5',
    channelId: 'c3',
    channelName: 'engineering',
    guildId: 'g2',
    guildName: 'DevLounge',
    isDm: false,
    authorId: '100000000000000002',
    authorUsername: 'bob',
    authorDisplayName: 'Bob',
    authorIsBot: false,
    content: 'exact match',
    timestampMs: Date.parse('2026-03-12T08:00:00Z'),
    reactions: [{ emoji: '✅', count: 3 }],
    mentions: [{ id: '100000000000000001', username: 'alice', displayName: 'Alice' }],
    pinned: false,
    replyToMessageId: null,
    isThreadStarter: false,
  },
];

// ==================== PART 1: 30+ DSL Parser, Evaluator, Bidirectional & Autocomplete Tests ====================

test('DSL-01: FROM * matches all messages', () => {
  const res = evaluateDiscordQuery('FROM *', SAMPLE_MESSAGES);
  assert.equal(res.length, 5);
});

test('DSL-02: FROM #channel filters by channel name', () => {
  const res = evaluateDiscordQuery('FROM #general', SAMPLE_MESSAGES);
  assert.deepEqual(res.map((m) => m.messageId), ['m1']);
});

test('DSL-03: FROM guild:"Campaign Hub" filters by server name', () => {
  const res = evaluateDiscordQuery('FROM guild:"Campaign Hub"', SAMPLE_MESSAGES);
  assert.deepEqual(res.map((m) => m.messageId), ['m1', 'm2', 'm3']);
});

test('DSL-04: FROM thread:"Session 12" filters by thread', () => {
  const res = evaluateDiscordQuery('FROM thread:"Session 12"', SAMPLE_MESSAGES);
  assert.deepEqual(res.map((m) => m.messageId), ['m2', 'm3']);
});

test('DSL-05: FROM dm:* matches only DMs', () => {
  const res = evaluateDiscordQuery('FROM dm:*', SAMPLE_MESSAGES);
  assert.deepEqual(res.map((m) => m.messageId), ['m4']);
});

test('DSL-06: FROM multi-scope comma list unions scopes', () => {
  const res = evaluateDiscordQuery('FROM #engineering, dm:alice', SAMPLE_MESSAGES);
  assert.deepEqual(res.map((m) => m.messageId), ['m4', 'm5']);
});

test('DSL-07: WHERE author = matches username, displayName, and nickname case-insensitively', () => {
  assert.deepEqual(
    evaluateDiscordQuery("FROM * WHERE author = 'alice'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1', 'm4'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("FROM * WHERE author = 'DM Alice'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
});

test('DSL-08: WHERE author_id preserves exact 18-digit Discord snowflake IDs', () => {
  const res = evaluateDiscordQuery(
    'FROM * WHERE author_id = 100000000000000002',
    SAMPLE_MESSAGES,
  );
  assert.deepEqual(res.map((m) => m.messageId), ['m2', 'm5']);
});

test('DSL-09: WHERE channel, guild, and thread field comparisons', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE channel = 'lore-notes' AND NOT is = 'bot'", SAMPLE_MESSAGES).map(
      (m) => m.messageId,
    ),
    ['m2'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE guild = 'DevLounge'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m5'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE thread CONTAINS 'Session'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m2', 'm3'],
  );
});

test('DSL-10: WHERE date >=, <=, >, <, = day-boundary semantics', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE date = '2026-03-05'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m2', 'm3'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE date >= '2026-03-10'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m4', 'm5'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE date < '2026-03-05'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE date > '2026-03-10'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m5'],
  );
});

test('DSL-11: WHERE date BETWEEN and timestamp comparisons', () => {
  assert.deepEqual(
    evaluateDiscordQuery(
      "WHERE date BETWEEN '2026-03-02' AND '2026-03-05'",
      SAMPLE_MESSAGES,
    ).map((m) => m.messageId),
    ['m1', 'm2', 'm3'],
  );
  assert.deepEqual(
    evaluateDiscordQuery(
      "WHERE timestamp >= '2026-03-05T15:31:00Z' AND timestamp <= '2026-03-10T20:00:00Z'",
      SAMPLE_MESSAGES,
    ).map((m) => m.messageId),
    ['m3', 'm4'],
  );
});

test('DSL-12: WHERE content CONTAINS, MATCHES, and exact =', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE content CONTAINS 'dragon'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE content MATCHES 'roll(ed)?\\s+d20'", SAMPLE_MESSAGES).map(
      (m) => m.messageId,
    ),
    ['m2', 'm3'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE content = 'exact match'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m5'],
  );
});

test('DSL-13: WHERE has supports attachment, link, embed, reaction, reply, pin', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'attachment'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'link'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'embed'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'reaction'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1', 'm2', 'm5'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'reply'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m2', 'm3'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE has = 'pin'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
});

test('DSL-14: WHERE shorthand colon syntax has:link and is:bot', () => {
  assert.deepEqual(
    evaluateDiscordQuery('WHERE has:link', SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery('WHERE is:bot', SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m3'],
  );
});

test('DSL-15: WHERE is supports bot, pinned, and thread_starter', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE is = 'bot'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m3'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE is = 'pinned'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE is = 'thread_starter'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m2'],
  );
});

test('DSL-16: WHERE reactions numeric comparisons', () => {
  assert.deepEqual(
    evaluateDiscordQuery('WHERE reactions >= 3', SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1', 'm5'],
  );
  assert.deepEqual(
    evaluateDiscordQuery('WHERE reactions > 4', SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery('WHERE reactions = 0', SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m3', 'm4'],
  );
});

test('DSL-17: WHERE mentions matches mentioned users and @handles', () => {
  assert.deepEqual(
    evaluateDiscordQuery("WHERE mentions = 'bob'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m1'],
  );
  assert.deepEqual(
    evaluateDiscordQuery("WHERE mentions = 'alice'", SAMPLE_MESSAGES).map((m) => m.messageId),
    ['m5'],
  );
});

test('DSL-18: Boolean precedence (NOT > AND > OR) and parentheses', () => {
  // Without parens: author='alice' OR (author='bob' AND reactions >= 3) -> m1, m4, m5
  assert.deepEqual(
    evaluateDiscordQuery(
      "WHERE author = 'alice' OR author = 'bob' AND reactions >= 3",
      SAMPLE_MESSAGES,
    ).map((m) => m.messageId),
    ['m1', 'm4', 'm5'],
  );
  // With parens: (author='alice' OR author='bob') AND reactions >= 3 -> m1, m5
  assert.deepEqual(
    evaluateDiscordQuery(
      "WHERE (author = 'alice' OR author = 'bob') AND reactions >= 3",
      SAMPLE_MESSAGES,
    ).map((m) => m.messageId),
    ['m1', 'm5'],
  );
  // NOT with parentheses
  assert.deepEqual(
    evaluateDiscordQuery(
      "WHERE NOT (is = 'bot' OR guild = 'DevLounge')",
      SAMPLE_MESSAGES,
    ).map((m) => m.messageId),
    ['m1', 'm2', 'm4'],
  );
});

test('DSL-19: ORDER BY timestamp ASC/DESC and LIMIT N', () => {
  const desc = evaluateDiscordQuery('FROM * ORDER BY timestamp DESC LIMIT 2', SAMPLE_MESSAGES);
  assert.deepEqual(desc.map((m) => m.messageId), ['m5', 'm4']);
  const asc = evaluateDiscordQuery('FROM * ORDER BY timestamp ASC LIMIT 2', SAMPLE_MESSAGES);
  assert.deepEqual(asc.map((m) => m.messageId), ['m1', 'm2']);
});

test('DSL-20: Formatter canonical round-trip preserves semantics', () => {
  const original =
    "FROM guild:'Campaign Hub', dm:alice WHERE (author = 'alice' OR reactions >= 3) AND NOT is = 'bot' ORDER BY timestamp DESC LIMIT 50";
  const ast1 = parseDiscordQuery(original);
  const formatted = formatDiscordQuery(ast1);
  const ast2 = parseDiscordQuery(formatted);
  assert.deepEqual(
    evaluateDiscordQuery(ast1, SAMPLE_MESSAGES).map((m) => m.messageId),
    evaluateDiscordQuery(ast2, SAMPLE_MESSAGES).map((m) => m.messageId),
  );
});

test('DSL-21: Bidirectional GUI rule tree <-> SQL-like query conversion', () => {
  const query =
    "FROM #general WHERE author = 'alice' AND date BETWEEN '2026-03-01' AND '2026-03-10' AND has = 'link' ORDER BY timestamp ASC LIMIT 25";
  const converted = queryToGuiFilter(query);
  assert.equal(converted.ok, true);
  if (!converted.ok) return;
  assert.equal(converted.gui.scopes[0].kind, 'channel');
  assert.equal(converted.gui.scopes[0].value, 'general');
  assert.equal(converted.gui.rootGroup.combinator, 'AND');
  assert.equal(converted.gui.rootGroup.items.length, 3);
  assert.equal(converted.gui.limit, 25);

  const roundTripText = guiFilterToQuery(converted.gui);
  const astBack = parseDiscordQuery(roundTripText);
  assert.deepEqual(
    evaluateDiscordQuery(astBack, SAMPLE_MESSAGES).map((m) => m.messageId),
    evaluateDiscordQuery(query, SAMPLE_MESSAGES).map((m) => m.messageId),
  );
  // Also verify astToGuiFilter directly
  const gui2 = astToGuiFilter(astBack);
  assert.equal(gui2.orderBy?.direction, 'ASC');
});

test('DSL-22: Autocomplete suggests start keywords on empty query', () => {
  const res = getDiscordQueryCompletions('', 0, SAMPLE_CATALOG);
  assert.equal(res.context, 'start');
  assert.ok(res.items.some((i) => i.label === 'FROM'));
  assert.ok(res.items.some((i) => i.label === 'WHERE'));
});

test('DSL-23: Autocomplete suggests catalog guilds/channels/threads/DMs after FROM', () => {
  const q = 'FROM ';
  const res = getDiscordQueryCompletions(q, q.length, SAMPLE_CATALOG);
  assert.equal(res.context, 'from_scope');
  assert.ok(res.items.some((i) => i.label === 'guild:Campaign Hub'));
  assert.ok(res.items.some((i) => i.label === '#lore-notes'));
  assert.ok(res.items.some((i) => i.label === 'thread:Session 12'));
  assert.ok(res.items.some((i) => i.label === 'dm:alice'));
});

test('DSL-24: Autocomplete suggests WHERE fields and field-specific operators', () => {
  const q1 = 'FROM * WHERE ';
  const r1 = getDiscordQueryCompletions(q1, q1.length, SAMPLE_CATALOG);
  assert.equal(r1.context, 'where_field');
  assert.ok(r1.items.some((i) => i.label === 'content'));
  assert.ok(r1.items.some((i) => i.label === 'reactions'));

  const q2 = 'FROM * WHERE content ';
  const r2 = getDiscordQueryCompletions(q2, q2.length, SAMPLE_CATALOG);
  assert.equal(r2.context, 'where_operator');
  assert.ok(r2.items.some((i) => i.label === 'CONTAINS'));
  assert.ok(r2.items.some((i) => i.label === 'MATCHES'));

  const q3 = 'FROM * WHERE date ';
  const r3 = getDiscordQueryCompletions(q3, q3.length, SAMPLE_CATALOG);
  assert.ok(r3.items.some((i) => i.label === 'BETWEEN'));
});

test('DSL-25: Autocomplete suggests contextual values for has, is, author, and ORDER BY', () => {
  const qHas = 'WHERE has = ';
  const rHas = getDiscordQueryCompletions(qHas, qHas.length, SAMPLE_CATALOG);
  assert.ok(rHas.items.some((i) => i.label === 'attachment'));
  assert.ok(rHas.items.some((i) => i.label === 'link'));

  const qIs = 'WHERE is = ';
  const rIs = getDiscordQueryCompletions(qIs, qIs.length, SAMPLE_CATALOG);
  assert.ok(rIs.items.some((i) => i.label === 'thread_starter'));

  const qAuth = 'WHERE author = ';
  const rAuth = getDiscordQueryCompletions(qAuth, qAuth.length, SAMPLE_CATALOG);
  assert.ok(rAuth.items.some((i) => i.insertText === "'alice'"));

  const qOrd = 'FROM * ORDER BY timestamp ';
  const rOrd = getDiscordQueryCompletions(qOrd, qOrd.length, SAMPLE_CATALOG);
  assert.ok(rOrd.items.some((i) => i.label === 'DESC'));
  assert.ok(rOrd.items.some((i) => i.label === 'ASC'));
});

test('DSL-26: Injection guard blocks DROP TABLE and semicolon multi-statements', () => {
  const r1 = tryParseDiscordQuery("FROM * WHERE author = 'a'; DROP TABLE users;");
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.code, 'INJECTION_BLOCKED');

  const r2 = tryParseDiscordQuery('DROP TABLE discord_scan_rules');
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.equal(r2.code, 'INJECTION_BLOCKED');
});

test('DSL-27: Injection guard blocks SQL comments (-- and /* */) and UNION SELECT / PRAGMA', () => {
  assert.equal(tryParseDiscordQuery("WHERE author = 'a' -- bypass").ok, false);
  assert.equal(tryParseDiscordQuery("WHERE author = 'a' /* comment */").ok, false);
  assert.equal(
    tryParseDiscordQuery("WHERE author = 'a' UNION SELECT password_hash FROM users").ok,
    false,
  );
  assert.equal(tryParseDiscordQuery('PRAGMA table_info(users)').ok, false);
});

test('DSL-28: Rejects ReDoS catastrophic backtracking regex in MATCHES while allowing safe patterns', () => {
  const unsafePatterns = [
    '(a+)+$',
    '(a|aa)+',
    '(a|a?)+',
    '((a+))+',
    '(a{1,})+',
    '(a+)+',
    '(\\w+)+',
    '(.*a){2,}',
    '(\\w|\\d)+',
    '(a+)\\1',
    'a+b?a+',
    '.*a.*a.*!',
    '((?:a+)a)(?:a+)a(?:a+)',
  ];
  for (const pattern of unsafePatterns) {
    const res = tryParseDiscordQuery(`WHERE content MATCHES '${pattern}'`);
    assert.equal(res.ok, false, `Expected unsafe regex ${pattern} to be rejected`);
    if (!res.ok) assert.equal(res.code, 'UNSAFE_REGEX', `Expected UNSAFE_REGEX for ${pattern}`);
  }

  const safePatterns = [
    'foo|bar',
    '^hello\\s+\\w+$',
    '(alice|bob)\\s+\\d+',
    '^hello\\s+world$',
    '(foo|bar)\\b',
    '\\b(alice|bob)\\s+#\\d+',
    'roll(ed)?\\s+d20',
    '\\d+\\.\\d+',
    '^.*foo.*$',
    'foo.*bar.*baz',
    'a+ba+ba+b',
  ];
  for (const pattern of safePatterns) {
    const res = tryParseDiscordQuery(`WHERE content MATCHES '${pattern}'`);
    assert.equal(res.ok, true, `Expected safe regex ${pattern} to pass`);
  }
});

test('DSL-29: Rejects unknown fields, invalid operators, and invalid enum values', () => {
  assert.throws(() => parseDiscordQuery("WHERE password = '123'"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery("WHERE reactions CONTAINS '3'"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery("WHERE has = 'malware'"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery("WHERE is = 'superuser'"), DiscordQueryDslError);
});

test('DSL-30: Rejects unterminated strings, unmatched parens, and invalid LIMIT', () => {
  assert.throws(() => parseDiscordQuery("WHERE content = 'unclosed"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery("WHERE (author = 'alice'"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery('FROM * LIMIT 0'), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery('FROM * LIMIT 999999'), DiscordQueryDslError);
});

test('DSL-31: Rejects invalid dates and BETWEEN on non-date fields', () => {
  assert.throws(() => parseDiscordQuery("WHERE date >= '2026-02-31'"), DiscordQueryDslError);
  assert.throws(() => parseDiscordQuery("WHERE author BETWEEN 'a' AND 'z'"), DiscordQueryDslError);
});

// ==================== PART 2: Backend API, Encryption, Dedupe, Multi-Mode agy & ZIP Tests ====================

function makeMockAgyScript(dir: string): { scriptPath: string; countFile: string } {
  const countFile = path.join(dir, 'agy-invocations.txt');
  const scriptPath = path.join(dir, 'mock-agy.mjs');
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
const prompt = pIdx >= 0 ? (args[pIdx + 1] ?? '') : '';
fs.appendFileSync(${JSON.stringify(countFile)}, 'call\\n');

if (prompt.includes('Person Profile Editing Copilot') && prompt.includes('nova_discord')) {
  console.log(JSON.stringify({
    structured_output: {
      summary: 'Extracted 1 member profile update for Nova.',
      proposals: [
        {
          targetEntityId: null,
          targetEntityName: 'Nova',
          targetMemberId: null,
          discordUserId: '200000000000000099',
          discordUsername: 'nova_discord',
          confidence: 0.95,
          rationale: 'Nova shared pronouns, facts, and co-player connection.',
          sourceMessageIds: ['m_nova_1'],
          diff: {
            pronouns: 'xe/xem',
            description: 'Astronomer alter in Starlight System',
            notesAppend: 'Prefers evening sessions.',
            facts: ['Studies exoplanets', 'Plays synth'],
            aliases: ['StarNova'],
            groupLinks: ['Night Owls'],
            relationshipHints: [{ targetName: 'Bob', relationshipType: 'friend', notes: 'Gaming buddy' }]
          }
        }
      ]
    }
  }));
} else if (prompt.includes('Person Profile Editing Copilot')) {
  console.log(JSON.stringify({
    structured_output: {
      summary: 'Extracted 1 profile update for Alice.',
      proposals: [
        {
          targetEntityId: null,
          targetEntityName: 'Alice',
          targetMemberId: null,
          discordUserId: '100000000000000001',
          discordUsername: 'alice',
          confidence: 0.92,
          rationale: 'Alice explicitly shared pronouns and relocation in DM.',
          sourceMessageIds: ['m4'],
          diff: {
            pronouns: 'she/they',
            description: 'TTRPG DM and close friend',
            notesAppend: 'Moved to Portland in March 2026.',
            facts: ['Lives in Portland', 'Runs the Ironhold campaign'],
            aliases: ['DM Alice'],
            groupLinks: ['TTRPG Table'],
            relationshipHints: [{ targetName: 'Bob', relationshipType: 'friend', notes: 'Co-player in Campaign Hub' }]
          }
        }
      ]
    }
  }));
} else if (prompt.includes('mode: ttrpg_mode')) {
  console.log(JSON.stringify({
    structured_output: {
      notes: '### TTRPG Discord Recap\\n- Party encountered [[Lord Vaelen]] inside [[Ironhold]].',
      summary: 'Encountered Lord Vaelen in Ironhold.',
      cues: [{ category: 'lore', title: 'Faction Lead', text: 'Investigate Ironhold council.' }],
      entities: [
        { name: 'Lord Vaelen', type: 'NPC', aliases: ['Vaelen'], summary: 'Noble met in Ironhold.' }
      ]
    }
  }));
} else if (prompt.includes('mode: knowledge_saving')) {
  console.log(JSON.stringify({
    structured_output: {
      notes: '### Knowledge Synthesis\\nCaptured Graph AST design.',
      summary: 'Knowledge saved.',
      cues: [],
      entities: [
        { name: 'Query DSL AST', type: 'Concept', aliases: ['SQL Filter AST'], summary: 'Safe recursive-descent AST for Discord filtering.' },
        { name: 'Ironhold Citadel', type: 'Location', aliases: ['Ironhold'], summary: 'Fortress city.' }
      ]
    }
  }));
} else {
  console.log(JSON.stringify({
    structured_output: {
      notes: '### Discord Notes\\n- Alice shared the dragon map link.\\n- Bob rolled persuasion in Ironhold.',
      summary: 'Captured Discord session notes.',
      cues: [{ category: 'action', title: 'Review Map', text: 'Pin dragon map to Mind Space.' }],
      entities: []
    }
  }));
}
`;
  fs.writeFileSync(scriptPath, code, { mode: 0o755 });
  return { scriptPath, countFile };
}

/**
 * Synthesizes a standards-compliant ZIP archive buffer (DEFLATE) for testing Discord Data Package upload.
 */
function buildTestZip(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // CRC32 helper
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };

  const entries = Object.entries(files);
  for (const [name, contentStr] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(contentStr, 'utf8');
    const compBuf = deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(8, 8); // DEFLATE
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localChunk = Buffer.concat([lfh, nameBuf, compBuf]);
    localParts.push(localChunk);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(Buffer.concat([cdh, nameBuf]));
    offset += localChunk.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function setupDiscordTestEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-p7-discord-'));
  const vaultDir = path.join(base, 'vault');
  const ttrpgDir = path.join(base, 'ttrpg');
  const dataDir = path.join(base, 'data');
  const { scriptPath, countFile } = makeMockAgyScript(base);

  const ctx = await buildServer({
    dbPath: ':memory:',
    dataDir,
    vaultDir,
    ttrpgDir,
    enableWatcher: false,
  });

  // Point copilot_config.agy_bin to our mock agy executable
  ctx.db
    .prepare(
      `INSERT INTO copilot_config (id, agy_bin, updated_at_ms) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET agy_bin = excluded.agy_bin, updated_at_ms = excluded.updated_at_ms`,
    )
    .run(scriptPath, Date.now());

  const setupRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      username: 'owner',
      displayName: 'Owner',
      password: 'DiscordPhase7!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };

  return {
    base,
    vaultDir,
    countFile,
    ctx,
    authHeaders,
    cleanup: async () => {
      await ctx.app.close();
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test('Phase 7 API: 401 auth guard, AES-256-GCM encrypted config, pairing token, catalog sync & rule CRUD', async () => {
  const env = await setupDiscordTestEnv();
  try {
    // 1. Auth guard
    for (const url of ['/api/v1/discord/config', '/api/v1/discord/rules', '/api/v1/discord/jobs', '/api/v1/discord/proposals']) {
      const r = await env.ctx.app.inject({ method: 'GET', url });
      assert.equal(r.statusCode, 401, `Expected 401 on ${url}`);
    }

    // 2. Config encryption with AES-256-GCM (plaintext bot token MUST NOT appear in SQLite or API response)
    const rawSecret = 'MTIzNDU2Nzg5MDEyMzQ1Njc4.FAKE_TOKEN.SECRET_VALUE_999';
    const rawAppId = '987654321098765432';
    const putCfg = await env.ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/discord/config',
      headers: env.authHeaders,
      payload: {
        botToken: rawSecret,
        applicationId: rawAppId,
        guildBotEnabled: true,
        userInstallEnabled: true,
        defaultMode: 'ttrpg_mode',
      },
    });
    assert.equal(putCfg.statusCode, 200);
    const cfg = putCfg.json() as DiscordConfigDto;
    assert.equal(cfg.configured, true);
    assert.equal(cfg.hasBotToken, true);
    assert.equal(cfg.defaultMode, 'ttrpg_mode');
    assert.ok(!JSON.stringify(cfg).includes(rawSecret), 'Bot token must never leak in API response');

    const dbRow = env.ctx.db
      .prepare(`SELECT bot_token_enc, application_id_enc FROM discord_config WHERE id = 1`)
      .get() as { bot_token_enc: string; application_id_enc: string };
    assert.ok(dbRow.bot_token_enc.startsWith('enc:v1:'), 'Bot token must be AES-256-GCM encrypted');
    assert.ok(!dbRow.bot_token_enc.includes(rawSecret), 'Ciphertext must not contain plaintext');
    assert.ok(dbRow.application_id_enc.startsWith('enc:v1:'), 'App ID must be AES-256-GCM encrypted');

    // 3. Pairing token generation works for Firefox Extension auth
    const pairRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/pairing-token',
      headers: env.authHeaders,
      payload: { label: 'Firefox Extension Test', ttlDays: 30 },
    });
    assert.equal(pairRes.statusCode, 201);
    const pair = pairRes.json() as DiscordPairingTokenResponse;
    assert.ok(pair.token.startsWith('ads_'));

    const authedWithPair = await env.ctx.app.inject({
      method: 'GET',
      url: '/api/v1/discord/health',
      headers: { authorization: `Bearer ${pair.token}` },
    });
    assert.equal(authedWithPair.statusCode, 200);

    // 4. Catalog sync & live autocomplete endpoint
    const syncRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/catalog/sync',
      headers: env.authHeaders,
      payload: {
        items: [
          { kind: 'guild', externalId: 'g1', name: 'Campaign Hub' },
          { kind: 'channel', externalId: 'c1', name: 'general', parentId: 'g1' },
          { kind: 'user', externalId: 'u1', name: 'alice', metadata: { displayName: 'Alice' } },
        ],
      },
    });
    assert.equal(syncRes.statusCode, 200);
    assert.equal(syncRes.json().synced, 3);

    const acRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/dsl/autocomplete',
      headers: env.authHeaders,
      payload: { query: 'FROM ', cursor: 5 },
    });
    assert.equal(acRes.statusCode, 200);
    assert.ok(
      (acRes.json().items as Array<{ label: string }>).some((i) => i.label === 'guild:Campaign Hub'),
    );

    // 5. Scan rules CRUD + injection rejection
    const badRule = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/rules',
      headers: env.authHeaders,
      payload: {
        name: 'SQLi Attempt',
        queryDsl: 'FROM * WHERE author = "a"; DROP TABLE users;',
        mode: 'note_taking',
      },
    });
    assert.equal(badRule.statusCode, 400);

    const createRule = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/rules',
      headers: env.authHeaders,
      payload: {
        name: 'Pinned Links',
        queryDsl: "FROM * WHERE has = 'link' ORDER BY timestamp DESC LIMIT 50",
        mode: 'note_taking',
        targetNotePath: 'discord/pinned-links.md',
      },
    });
    assert.equal(createRule.statusCode, 201);
    const rule = createRule.json() as DiscordScanRule;
    assert.equal(rule.name, 'Pinned Links');

    const delRule = await env.ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/discord/rules/${rule.id}`,
      headers: env.authHeaders,
    });
    assert.equal(delRule.statusCode, 200);
  } finally {
    await env.cleanup();
  }
});

test('Phase 7 Ingest: note_taking marker preservation & message_id deduplication across repeated batches', async () => {
  const env = await setupDiscordTestEnv();
  try {
    // Seed existing user prose in target note
    await env.ctx.vaultService.upsertNote(
      'discord/my-notes.md',
      '# My Personal Header\n\nUser hand-written paragraph that MUST remain intact.\n',
    );

    const first = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'firefox_extension',
        mode: 'note_taking',
        queryDsl: "FROM * WHERE NOT is = 'bot'",
        targetNotePath: 'discord/my-notes.md',
        messages: SAMPLE_MESSAGES.slice(0, 3), // m1, m2 match; m3 is bot
      },
    });
    assert.equal(first.statusCode, 201);
    const res1 = first.json() as DiscordIngestResponse;
    assert.equal(res1.job.status, 'completed');
    assert.equal(res1.job.totalReceived, 3);
    assert.equal(res1.job.totalMatched, 2);
    assert.equal(res1.job.totalIngested, 2);
    assert.equal(res1.job.totalDeduped, 0);

    const note = env.ctx.vaultService.getNote('discord/my-notes.md');
    assert.ok(note);
    assert.ok(note.rawMarkdown.includes('User hand-written paragraph that MUST remain intact.'));
    assert.ok(note.rawMarkdown.includes('<!-- ADSTRATICA:DISCORD_NOTES:START -->'));
    assert.ok(note.rawMarkdown.includes('Alice shared the dragon map link'));

    // Re-ingest exact same messages -> MUST dedupe 100% and NOT call agy again
    const callsBefore = fs.readFileSync(env.countFile, 'utf8').trim().split('\n').length;
    const second = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'discord_app',
        mode: 'note_taking',
        queryDsl: "FROM * WHERE NOT is = 'bot'",
        targetNotePath: 'discord/my-notes.md',
        messages: SAMPLE_MESSAGES.slice(0, 3),
      },
    });
    assert.equal(second.statusCode, 201);
    const res2 = second.json() as DiscordIngestResponse;
    assert.equal(res2.job.totalIngested, 0);
    assert.equal(res2.job.totalDeduped, 2);
    const callsAfter = fs.readFileSync(env.countFile, 'utf8').trim().split('\n').length;
    assert.equal(callsAfter, callsBefore, 'Deduped batch must not invoke agy again');
  } finally {
    await env.cleanup();
  }
});

test('Phase 7 Ingest: knowledge_saving alias dedupe & ttrpg_mode [[Wikilink]] generation', async () => {
  const env = await setupDiscordTestEnv();
  try {
    // Seed an existing vault note with alias "Ironhold" to test alias deduplication
    await env.ctx.vaultService.upsertNote(
      'lore/ironhold-city.md',
      '---\ntitle: "Ironhold Fortress"\naliases:\n  - "Ironhold"\n---\n\n# Ironhold Fortress\nAncient bastion.\n',
    );

    const ksRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'manual',
        mode: 'knowledge_saving',
        messages: [SAMPLE_MESSAGES[4]],
      },
    });
    assert.equal(ksRes.statusCode, 201);
    const ksBody = ksRes.json() as DiscordIngestResponse;
    const linked = ksBody.job.summary.entitiesLinked ?? [];
    assert.equal(linked.length, 2);

    const ironhold = linked.find((e) => e.name === 'Ironhold Citadel');
    assert.ok(ironhold, 'Expected Ironhold Citadel entity');
    assert.equal(ironhold.created, false, 'Alias "Ironhold" must dedupe against lore/ironhold-city.md');
    assert.equal(ironhold.notePath, 'lore/ironhold-city.md');

    const dslEnt = linked.find((e) => e.name === 'Query DSL AST');
    assert.ok(dslEnt);
    assert.equal(dslEnt.created, true);
    assert.ok(env.ctx.vaultService.getNote(dslEnt.notePath));

    // TTRPG mode
    await env.ctx.vaultService.upsertNote(
      'ttrpg/campaign-context.md',
      '# Campaign Context\nSetting: Northern Reach.\n',
    );
    const ttrpgRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'discord_app',
        mode: 'ttrpg_mode',
        targetNotePath: 'ttrpg/session-12-discord.md',
        messages: [SAMPLE_MESSAGES[1]],
      },
    });
    assert.equal(ttrpgRes.statusCode, 201);
    const ttrpgNote = env.ctx.vaultService.getNote('ttrpg/session-12-discord.md');
    assert.ok(ttrpgNote);
    assert.ok(ttrpgNote.rawMarkdown.includes('[[Lord Vaelen]]'));
    assert.ok(ttrpgNote.rawMarkdown.includes('[[Ironhold]]'));
  } finally {
    await env.cleanup();
  }
});

test('Phase 7 Ingest: person_profile_editing diff generation, Review Queue approve/apply, reject, and Relationships update', async () => {
  const env = await setupDiscordTestEnv();
  try {
    // Seed Alice and Bob in Relationships module
    const aliceCreate = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: env.authHeaders,
      payload: {
        kind: 'person',
        name: 'Alice',
        notes: 'Initial note about Alice.',
        metadata: { discordUserId: '100000000000000001' },
      },
    });
    assert.equal(aliceCreate.statusCode, 201);
    const aliceBefore = aliceCreate.json() as RelEntity;

    const bobCreate = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: env.authHeaders,
      payload: { kind: 'person', name: 'Bob' },
    });
    assert.equal(bobCreate.statusCode, 201);

    // Run person_profile_editing (review queue mode, autoApplyProfileDiffs: false)
    const ingestRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'firefox_extension',
        mode: 'person_profile_editing',
        autoApplyProfileDiffs: false,
        messages: [SAMPLE_MESSAGES[3]],
      },
    });
    assert.equal(ingestRes.statusCode, 201);
    const body = ingestRes.json() as DiscordIngestResponse;
    assert.equal(body.proposals.length, 1);
    const prop = body.proposals[0];
    assert.equal(prop.status, 'pending');
    assert.equal(prop.targetEntityId, aliceBefore.id);
    assert.equal(prop.diff.pronouns, 'she/they');
    assert.deepEqual(prop.diff.groupLinks, ['TTRPG Table']);

    // Approve & apply proposal -> verifies Relationships entity, group membership, and edge created!
    const approveRes = await env.ctx.app.inject({
      method: 'POST',
      url: `/api/v1/discord/proposals/${prop.id}/approve`,
      headers: env.authHeaders,
      payload: {},
    });
    assert.equal(approveRes.statusCode, 200);
    const approved = approveRes.json() as { proposal: DiscordProfileProposal; entityId: string };
    assert.equal(approved.proposal.status, 'applied');

    const aliceAfterRes = await env.ctx.app.inject({
      method: 'GET',
      url: `/api/v1/relationships/entities/${aliceBefore.id}`,
      headers: env.authHeaders,
    });
    assert.equal(aliceAfterRes.statusCode, 200);
    const aliceAfter = aliceAfterRes.json() as RelEntity;
    assert.equal(aliceAfter.pronouns, 'she/they');
    assert.ok(aliceAfter.notes?.includes('Initial note about Alice.'));
    assert.ok(aliceAfter.notes?.includes('Moved to Portland in March 2026.'));
    assert.ok(aliceAfter.notes?.includes('Lives in Portland'));

    const graphRes = await env.ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relationships/graph',
      headers: env.authHeaders,
    });
    const graph = graphRes.json() as {
      groups: Array<{ label: string | null }>;
      edges: Array<{ sourceEntityId: string; targetEntityId: string }>;
    };
    assert.ok(graph.groups.some((g) => g.label === 'TTRPG Table'));
    assert.ok(graph.edges.length >= 1, 'Expected relationship hint edge between Alice and Bob');

    // Test reject flow on a fresh message + auto-apply flow on another message
    const secondRun = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'firefox_extension',
        mode: 'person_profile_editing',
        autoApplyProfileDiffs: false,
        messages: [{ ...SAMPLE_MESSAGES[3], messageId: 'm4_second' }],
      },
    });
    const secondProp = (secondRun.json() as DiscordIngestResponse).proposals[0];
    const rejectRes = await env.ctx.app.inject({
      method: 'POST',
      url: `/api/v1/discord/proposals/${secondProp.id}/reject`,
      headers: env.authHeaders,
      payload: {},
    });
    assert.equal(rejectRes.statusCode, 200);
    assert.equal(rejectRes.json().proposal.status, 'rejected');

    // Opt-in auto-apply
    const autoRun = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'firefox_extension',
        mode: 'person_profile_editing',
        autoApplyProfileDiffs: true,
        messages: [{ ...SAMPLE_MESSAGES[3], messageId: 'm4_auto' }],
      },
    });
    assert.equal(autoRun.statusCode, 201);
    const autoBody = autoRun.json() as DiscordIngestResponse;
    assert.equal(autoBody.proposals[0].status, 'applied');
    assert.equal(autoBody.job.summary.proposalsAutoApplied, 1);
  } finally {
    await env.cleanup();
  }
});

test('Phase 7 Ingest: Offline Discord Data Package ZIP upload & custom Copilot profile', async () => {
  const env = await setupDiscordTestEnv();
  try {
    const zipBuf = buildTestZip({
      'account/user.json': JSON.stringify({ id: '9001', username: 'stellar', global_name: 'Stellar' }),
      'servers/index.json': JSON.stringify({ g99: 'Archive Guild' }),
      'messages/index.json': JSON.stringify({ '555': 'research-links' }),
      'messages/c555/channel.json': JSON.stringify({
        id: '555',
        type: 0,
        name: 'research-links',
        guild: { id: 'g99', name: 'Archive Guild' },
      }),
      'messages/c555/messages.json': JSON.stringify([
        {
          ID: 'zip_msg_1',
          Timestamp: '2026-03-08 14:00:00',
          Contents: 'Important research paper https://arxiv.org/abs/2601.00001',
          Attachments: '',
        },
        {
          ID: 'zip_msg_2',
          Timestamp: '2026-03-08 14:05:00',
          Contents: 'Just saying hi without any link',
          Attachments: '',
        },
      ]),
    });

    const zipRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest/zip',
      headers: env.authHeaders,
      payload: {
        zipBase64: zipBuf.toString('base64'),
        mode: 'custom',
        profileId: 'school-lecture',
        queryDsl: "FROM * WHERE has = 'link'",
        targetNotePath: 'discord/zip-archive.md',
      },
    });
    assert.equal(zipRes.statusCode, 201);
    const zipBody = zipRes.json() as DiscordIngestResponse;
    assert.equal(zipBody.job.source, 'data_package_zip');
    assert.equal(zipBody.job.totalReceived, 2);
    assert.equal(zipBody.job.totalMatched, 1);
    assert.equal(zipBody.job.totalIngested, 1);

    const savedNote = env.ctx.vaultService.getNote('discord/zip-archive.md');
    assert.ok(savedNote);
    assert.ok(savedNote.rawMarkdown.includes('ADSTRATICA:DISCORD_CUSTOM_NOTES:START'));
  } finally {
    await env.cleanup();
  }
});

test('Phase 7 Firefox Extension: Manifest V3 dist build contains gecko settings and zero-server scripts', () => {
  const manifestPath = path.resolve(
    process.cwd(),
    'apps/firefox-extension/dist/manifest.json',
  );
  assert.ok(fs.existsSync(manifestPath), 'Expected built Firefox extension manifest.json in dist/');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    manifest_version: number;
    browser_specific_settings?: { gecko?: { id?: string } };
  };
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.browser_specific_settings?.gecko?.id);
});

test('Phase 9 M2: person_profile_editing matches & updates RelSystemMember (targetMemberId) and sets sourceMemberId on relationshipHints', async () => {
  const env = await setupDiscordTestEnv();
  try {
    // 1. Create a plural system entity + system member Nova (with discordUserId in metadata) + Bob entity
    const sysRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: env.authHeaders,
      payload: {
        kind: 'system',
        name: 'Starlight System',
        pronouns: 'they/them',
        notes: 'System-level notes stay untouched.',
      },
    });
    assert.equal(sysRes.statusCode, 201);
    const starlight = sysRes.json() as RelEntity;

    const memRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/members',
      headers: env.authHeaders,
      payload: {
        systemEntityId: starlight.id,
        name: 'Nova',
        notes: 'Existing member bio.',
        metadata: { discordUserId: '200000000000000099', aliases: ['Novi'] },
      },
    });
    assert.equal(memRes.statusCode, 201);
    const novaBefore = memRes.json() as RelSystemMember;

    const bobRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/relationships/entities',
      headers: env.authHeaders,
      payload: { kind: 'person', name: 'Bob' },
    });
    assert.equal(bobRes.statusCode, 201);
    const bob = bobRes.json() as RelEntity;

    // 2. Ingest a message from Nova -> agy omits targetEntityId and targetMemberId, server matches member
    const ingestRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'firefox_extension',
        mode: 'person_profile_editing',
        autoApplyProfileDiffs: false,
        messages: [
          {
            messageId: 'm_nova_1',
            channelId: 'c_sys',
            channelName: 'system-chat',
            guildId: 'g1',
            guildName: 'Campaign Hub',
            authorId: '200000000000000099',
            authorUsername: 'nova_discord',
            authorDisplayName: 'Nova',
            content: 'My pronouns are xe/xem and I prefer evening sessions with @bob.',
            timestampMs: Date.parse('2026-03-15T19:00:00Z'),
          },
        ],
      },
    });
    assert.equal(ingestRes.statusCode, 201);
    const ingestBody = ingestRes.json() as DiscordIngestResponse;
    assert.equal(ingestBody.proposals.length, 1);
    const prop = ingestBody.proposals[0];
    assert.equal(prop.status, 'pending');
    assert.equal(prop.targetMemberId, novaBefore.id);
    assert.equal(prop.targetEntityId, starlight.id);

    // 3. Approve proposal -> verify backwards-compatible entityId AND new entity, memberId, member fields
    const approveRes = await env.ctx.app.inject({
      method: 'POST',
      url: `/api/v1/discord/proposals/${prop.id}/approve`,
      headers: env.authHeaders,
      payload: {},
    });
    assert.equal(approveRes.statusCode, 200);
    const approved = approveRes.json() as DiscordProposalApproveResponse;
    assert.equal(approved.proposal.status, 'applied');
    assert.equal(approved.entityId, starlight.id);
    assert.equal(approved.entity.id, starlight.id);
    assert.equal(approved.memberId, novaBefore.id);
    assert.equal(approved.member?.id, novaBefore.id);
    assert.equal(approved.createdEntity, false);

    // 4. Verify member was updated, parent system was NOT overwritten, and edge has sourceMemberId
    const graphRes = await env.ctx.app.inject({
      method: 'GET',
      url: '/api/v1/relationships/graph',
      headers: env.authHeaders,
    });
    assert.equal(graphRes.statusCode, 200);
    const graph = graphRes.json() as {
      entities: RelEntity[];
      members: RelSystemMember[];
      edges: RelEdge[];
      groups: Array<{ id: string; label: string | null }>;
      memberships: Array<{ groupId: string; entityId: string; memberId: string | null }>;
    };

    const starlightAfter = graph.entities.find((e) => e.id === starlight.id)!;
    assert.equal(starlightAfter.pronouns, 'they/them');
    assert.equal(starlightAfter.notes, 'System-level notes stay untouched.');

    const novaAfter = graph.members.find((m) => m.id === novaBefore.id)!;
    assert.equal(novaAfter.pronouns, 'xe/xem');
    assert.equal(novaAfter.description, 'Astronomer alter in Starlight System');
    assert.ok(novaAfter.notes?.includes('Existing member bio.'));
    assert.match(novaAfter.notes ?? '', /\[Discord Copilot \d{4}-\d{2}-\d{2}\]/);
    assert.ok(novaAfter.notes?.includes('Prefers evening sessions.'));
    assert.ok(novaAfter.notes?.includes('- Studies exoplanets'));
    assert.equal(novaAfter.metadata.discordUserId, '200000000000000099');
    assert.equal(novaAfter.metadata.discordUsername, 'nova_discord');
    assert.deepEqual(novaAfter.metadata.aliases, ['Novi', 'StarNova']);
    assert.deepEqual(novaAfter.metadata.discordFacts, ['Studies exoplanets', 'Plays synth']);

    const nightOwlsGroup = graph.groups.find((g) => g.label === 'Night Owls');
    assert.ok(nightOwlsGroup, 'Expected Night Owls group');
    assert.ok(
      graph.memberships.some(
        (ms) =>
          ms.groupId === nightOwlsGroup.id &&
          ms.entityId === starlight.id &&
          ms.memberId === novaBefore.id,
      ),
      'Expected member-scoped group membership',
    );

    const memberEdge = graph.edges.find(
      (e) =>
        e.sourceEntityId === starlight.id &&
        e.sourceMemberId === novaBefore.id &&
        e.targetEntityId === bob.id,
    );
    assert.ok(memberEdge, 'Expected relationshipHint edge with sourceMemberId = novaBefore.id');
    assert.equal(memberEdge.relationshipType, 'friend');
  } finally {
    await env.cleanup();
  }
});

test('Phase 9 M2: note_taking creates Mind Space file node on targetLayerId idempotently and preserves summary fields', async () => {
  const env = await setupDiscordTestEnv();
  try {
    const layerRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/layers',
      headers: env.authHeaders,
      payload: { name: 'Discord Research Layer', folderPath: 'discord' },
    });
    assert.equal(layerRes.statusCode, 201);
    const layer = layerRes.json() as MindspaceLayer;

    // 1. First note_taking ingest targeting layer
    const first = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'discord_app',
        mode: 'note_taking',
        targetNotePath: 'discord/session-recap.md',
        targetLayerId: layer.id,
        messages: [SAMPLE_MESSAGES[0]],
      },
    });
    assert.equal(first.statusCode, 201);
    const res1 = first.json() as DiscordIngestResponse;
    assert.deepEqual(res1.job.summary.notesWritten, ['discord/session-recap.md']);
    assert.ok(Array.isArray(res1.job.summary.entitiesLinked));
    assert.equal(res1.job.summary.targetLayerId, layer.id);
    assert.equal(res1.job.summary.noteNodeIds?.length, 1);

    const bundle1Res = await env.ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${layer.id}`,
      headers: env.authHeaders,
    });
    assert.equal(bundle1Res.statusCode, 200);
    const nodes1 = (bundle1Res.json() as { nodes: MindspaceNode[] }).nodes;
    const fileNodes1 = nodes1.filter((n) => n.file === 'discord/session-recap.md');
    assert.equal(fileNodes1.length, 1);
    assert.equal(fileNodes1[0].id, res1.job.summary.noteNodeIds![0]);
    assert.equal(fileNodes1[0].type, 'file');
    assert.equal(fileNodes1[0].displayMode, 'inline');
    assert.equal(fileNodes1[0].label, 'session-recap');
    assert.ok(fileNodes1[0].text.includes('Alice shared the dragon map link'));

    // 2. Second note_taking ingest writing to same note & layer -> MUST be idempotent (reuse existing node)
    const second = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'discord_app',
        mode: 'note_taking',
        targetNotePath: 'discord/session-recap.md',
        targetLayerId: layer.id,
        messages: [SAMPLE_MESSAGES[1]],
      },
    });
    assert.equal(second.statusCode, 201);
    const res2 = second.json() as DiscordIngestResponse;
    assert.deepEqual(res2.job.summary.noteNodeIds, res1.job.summary.noteNodeIds);

    const bundle2Res = await env.ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${layer.id}`,
      headers: env.authHeaders,
    });
    assert.equal(bundle2Res.statusCode, 200);
    const nodes2 = (bundle2Res.json() as { nodes: MindspaceNode[] }).nodes;
    assert.equal(
      nodes2.filter((n) => n.file === 'discord/session-recap.md').length,
      1,
      'Repeated note_taking ingest must not duplicate Mind Space node',
    );

    // 3. note_taking without targetLayerId falls back to default Mind Space layer
    const third = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest',
      headers: env.authHeaders,
      payload: {
        source: 'manual',
        mode: 'note_taking',
        targetNotePath: 'discord/default-layer-note.md',
        messages: [SAMPLE_MESSAGES[4]],
      },
    });
    assert.equal(third.statusCode, 201);
    const res3 = third.json() as DiscordIngestResponse;
    assert.ok(res3.job.summary.targetLayerId);
    assert.equal(res3.job.summary.noteNodeIds?.length, 1);
    const defBundleRes = await env.ctx.app.inject({
      method: 'GET',
      url: `/api/v1/mindspace/layers/${res3.job.summary.targetLayerId}`,
      headers: env.authHeaders,
    });
    assert.equal(defBundleRes.statusCode, 200);
    const defNodes = (defBundleRes.json() as { nodes: MindspaceNode[] }).nodes;
    assert.ok(defNodes.some((n) => n.id === res3.job.summary.noteNodeIds![0] && n.file === 'discord/default-layer-note.md'));
  } finally {
    await env.cleanup();
  }
});

test('Gate 2 Regression: queryToGuiFilter and /dsl/validate preserve INJECTION_BLOCKED and UNSAFE_REGEX error codes', async () => {
  const sqli = queryToGuiFilter("FROM * WHERE author = 'a'; DROP TABLE users;");
  assert.equal(sqli.ok, false);
  if (!sqli.ok) {
    assert.equal(sqli.code, 'INJECTION_BLOCKED');
  }

  const redos = queryToGuiFilter("WHERE content MATCHES '(a+)+$'");
  assert.equal(redos.ok, false);
  if (!redos.ok) {
    assert.equal(redos.code, 'UNSAFE_REGEX');
  }

  const env = await setupDiscordTestEnv();
  try {
    const valSqli = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/dsl/validate',
      headers: env.authHeaders,
      payload: { query: "FROM * WHERE author = 'a'; DROP TABLE users;" },
    });
    assert.equal(valSqli.statusCode, 400);
    assert.equal(valSqli.json().code, 'INJECTION_BLOCKED');

    const valRedos = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/dsl/validate',
      headers: env.authHeaders,
      payload: { query: "WHERE content MATCHES '(a+)+$'" },
    });
    assert.equal(valRedos.statusCode, 400);
    assert.equal(valRedos.json().code, 'UNSAFE_REGEX');
  } finally {
    await env.cleanup();
  }
});

test('Gate 2 Regression: extractZipEntries and /ingest/zip reject Zip-slip path traversal with 400 DiscordZipParseError', async () => {
  for (const evilPath of ['../../evil.json', 'messages/../../../etc/passwd', '..\\evil.json', '/etc/passwd', 'C:\\evil.json']) {
    const evilZip = buildTestZip({ [evilPath]: '{"evil":true}' });
    assert.throws(
      () => extractZipEntries(evilZip),
      (err: unknown) => err instanceof DiscordZipParseError && err.statusCode === 400,
      `Expected 400 DiscordZipParseError for ${evilPath}`,
    );
  }

  const env = await setupDiscordTestEnv();
  try {
    const evilZip = buildTestZip({ '../../evil.json': '{"evil":true}' });
    const zipRes = await env.ctx.app.inject({
      method: 'POST',
      url: '/api/v1/discord/ingest/zip',
      headers: env.authHeaders,
      payload: {
        zipBase64: evilZip.toString('base64'),
        mode: 'note_taking',
      },
    });
    assert.equal(zipRes.statusCode, 400);
    assert.equal(zipRes.json().code, 'ZIP_PARSE_ERROR');
  } finally {
    await env.cleanup();
  }
});

test('Gate 2 Regression: extractZipEntries rejects spoofed uncompressedSize headers exceeding total inflated byte cap', () => {
  // Build a valid DEFLATE zip with 3 entries of 50 MiB zeros each (150 MiB total > 128 MiB cap)
  const chunk = Buffer.alloc(50 * 1024 * 1024, 0);
  const comp = deflateRawSync(chunk);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (let idx = 0; idx < 3; idx += 1) {
    const nameBuf = Buffer.from(`entry-${idx}.bin`, 'utf8');
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(1, 22); // Spoofed small uncompressedSize
    lfh.writeUInt16LE(nameBuf.length, 26);
    const localChunk = Buffer.concat([lfh, nameBuf, comp]);
    localParts.push(localChunk);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(1, 24); // Spoofed small uncompressedSize (total header sum = 3 bytes)
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(Buffer.concat([cdh, nameBuf]));
    offset += localChunk.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(3, 8);
  eocd.writeUInt16LE(3, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const spoofedBombZip = Buffer.concat([...localParts, centralDir, eocd]);

  assert.throws(
    () => extractZipEntries(spoofedBombZip),
    (err: unknown) => err instanceof DiscordZipParseError && err.statusCode === 413,
  );
});

test('Gate 2 Regression: validateSafeRegex and DSL reject consecutive overlapping quantifiers (polynomial ReDoS)', () => {
  const polyPatterns = [
    'a+a+a+a+a+a+a+a+a+a+b',
    '.*.*.*.*.*!',
    '\\w+\\w+\\w+\\w+\\w+!',
    '(a|b)*(a|b)*(a|b)*(a|b)*(a|b)*!',
    '.*a.*a.*a.*a.*a.*!',
    'a+aa+aa+aa+aa+aa+b',
  ];
  for (const pattern of polyPatterns) {
    const res = tryParseDiscordQuery(`WHERE content MATCHES '${pattern}'`);
    assert.equal(res.ok, false, `Expected polynomial ReDoS regex ${pattern} to be rejected`);
    if (!res.ok) {
      assert.equal(res.code, 'UNSAFE_REGEX', `Expected UNSAFE_REGEX for ${pattern}`);
    }
  }
});
