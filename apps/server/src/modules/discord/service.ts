import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateDiscordQuery,
  parseDiscordQuery,
  type CreateDiscordScanRuleRequest,
  type DiscordAutocompleteCatalog,
  type DiscordCatalogEntry,
  type DiscordCatalogKind,
  type DiscordCatalogSyncItem,
  type DiscordConfigDto,
  type DiscordCopilotMode,
  type DiscordIngestRequest,
  type DiscordIngestResponse,
  type DiscordIngestSource,
  type DiscordJobStatus,
  type DiscordNormalizedMessage,
  type DiscordProfileDiff,
  type DiscordProfileProposal,
  type DiscordProfileProposalStatus,
  type DiscordProposalApproveResponse,
  type DiscordScanJob,
  type DiscordScanJobSummary,
  type DiscordScanRule,
  type UpdateDiscordConfigRequest,
  type UpdateDiscordScanRuleRequest,
} from '@adstratica/shared';
import type { ServerConfig } from '../../config.js';
import { VaultPathError, type VaultService } from '../../vault/syncService.js';
import {
  applyProfileProposalToRelationships,
  DiscordAgyError,
  runDiscordCopilotPipeline,
} from './agyPipeline.js';
import {
  decryptSecretAes256Gcm,
  encryptSecretAes256Gcm,
  maskSecretValue,
  resolveDiscordSecretKey,
} from './crypto.js';
import { parseDiscordDataPackageZip } from './zipParser.js';

export class DiscordModuleError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code = 'DISCORD_ERROR') {
    super(message);
    this.name = 'DiscordModuleError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface ConfigRow {
  id: number;
  bot_token_enc: string | null;
  application_id_enc: string | null;
  guild_bot_enabled: number;
  user_install_enabled: number;
  default_mode: string;
  default_profile_id: string | null;
  default_target_note: string | null;
  default_layer_id: string | null;
  auto_apply_profile_diffs: number;
  updated_at_ms: number;
}

interface CatalogRow {
  id: string;
  kind: DiscordCatalogKind;
  external_id: string;
  name: string;
  parent_id: string | null;
  metadata_json: string;
  updated_at_ms: number;
}

interface RuleRow {
  id: string;
  name: string;
  description: string;
  query_dsl: string;
  mode: string;
  profile_id: string | null;
  target_note_path: string | null;
  target_layer_id: string | null;
  auto_apply_profile_diffs: number;
  enabled: number;
  last_run_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface JobRow {
  id: string;
  rule_id: string | null;
  source: string;
  mode: string;
  profile_id: string | null;
  query_dsl: string | null;
  target_note_path: string | null;
  target_layer_id: string | null;
  status: string;
  total_received: number;
  total_matched: number;
  total_ingested: number;
  total_deduped: number;
  summary_json: string;
  error_message: string | null;
  started_at_ms: number;
  finished_at_ms: number | null;
}

interface ProposalRow {
  id: string;
  job_id: string | null;
  target_entity_id: string | null;
  target_entity_name: string;
  target_member_id: string | null;
  discord_user_id: string | null;
  discord_username: string | null;
  diff_json: string;
  rationale: string;
  confidence: number;
  source_message_ids_json: string;
  status: string;
  created_at_ms: number;
  reviewed_at_ms: number | null;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapCatalogRow(r: CatalogRow): DiscordCatalogEntry {
  return {
    id: r.id,
    kind: r.kind,
    externalId: r.external_id,
    name: r.name,
    parentId: r.parent_id,
    metadata: safeJson<Record<string, unknown>>(r.metadata_json, {}),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapRuleRow(r: RuleRow): DiscordScanRule {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    queryDsl: r.query_dsl,
    mode: r.mode as DiscordCopilotMode,
    profileId: r.profile_id,
    targetNotePath: r.target_note_path,
    targetLayerId: r.target_layer_id,
    autoApplyProfileDiffs: Boolean(r.auto_apply_profile_diffs),
    enabled: Boolean(r.enabled),
    lastRunAtMs: r.last_run_at_ms !== null ? Number(r.last_run_at_ms) : null,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapJobRow(r: JobRow): DiscordScanJob {
  return {
    id: r.id,
    ruleId: r.rule_id,
    source: r.source as DiscordIngestSource,
    mode: r.mode as DiscordCopilotMode,
    profileId: r.profile_id,
    queryDsl: r.query_dsl,
    targetNotePath: r.target_note_path,
    targetLayerId: r.target_layer_id,
    status: r.status as DiscordJobStatus,
    totalReceived: Number(r.total_received),
    totalMatched: Number(r.total_matched),
    totalIngested: Number(r.total_ingested),
    totalDeduped: Number(r.total_deduped),
    summary: safeJson<DiscordScanJobSummary>(r.summary_json, {}),
    errorMessage: r.error_message,
    startedAtMs: Number(r.started_at_ms),
    finishedAtMs: r.finished_at_ms !== null ? Number(r.finished_at_ms) : null,
  };
}

function mapProposalRow(r: ProposalRow): DiscordProfileProposal {
  return {
    id: r.id,
    jobId: r.job_id,
    targetEntityId: r.target_entity_id,
    targetEntityName: r.target_entity_name,
    targetMemberId: r.target_member_id,
    discordUserId: r.discord_user_id,
    discordUsername: r.discord_username,
    diff: safeJson<DiscordProfileDiff>(r.diff_json, {}),
    rationale: r.rationale,
    confidence: Number(r.confidence),
    sourceMessageIds: safeJson<string[]>(r.source_message_ids_json, []),
    status: r.status as DiscordProfileProposalStatus,
    createdAtMs: Number(r.created_at_ms),
    reviewedAtMs: r.reviewed_at_ms !== null ? Number(r.reviewed_at_ms) : null,
  };
}

export class DiscordJobEventHub {
  private readonly subscribers = new Map<string, Set<ServerResponse>>();
  private readonly cleanups = new Set<() => void>();

  add(jobId: string, res: ServerResponse, cleanup?: () => void): void {
    let set = this.subscribers.get(jobId);
    if (!set) {
      set = new Set();
      this.subscribers.set(jobId, set);
    }
    set.add(res);
    if (cleanup) this.cleanups.add(cleanup);
  }

  remove(jobId: string, res: ServerResponse, cleanup?: () => void): void {
    const set = this.subscribers.get(jobId);
    if (set) {
      set.delete(res);
      if (set.size === 0) this.subscribers.delete(jobId);
    }
    if (cleanup) this.cleanups.delete(cleanup);
  }

  emit(jobId: string, event: string, data: Record<string, unknown>): void {
    const targets = [
      ...(this.subscribers.get(jobId) ?? []),
      ...(this.subscribers.get('*') ?? []),
    ];
    if (targets.length === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of targets) {
      if (res.writableEnded || res.destroyed) continue;
      try {
        res.write(frame);
      } catch {
        // ignore broken pipe
      }
    }
  }

  closeAll(): void {
    for (const fn of Array.from(this.cleanups)) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    this.cleanups.clear();
    this.subscribers.clear();
  }
}

export class DiscordService {
  private readonly db: DatabaseSync;
  private readonly vaultService: VaultService;
  private readonly secretKey: Buffer;
  readonly eventHub: DiscordJobEventHub;

  constructor(
    db: DatabaseSync,
    vaultService: VaultService,
    config: ServerConfig,
    eventHub?: DiscordJobEventHub,
  ) {
    this.db = db;
    this.vaultService = vaultService;
    this.secretKey = resolveDiscordSecretKey(config.dataDir, config.dbPath);
    this.eventHub = eventHub ?? new DiscordJobEventHub();
  }

  private validateOptionalNotePath(raw?: string | null): string | null {
    if (!raw || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
      throw new VaultPathError(`Absolute vault path denied: ${raw}`);
    }
    return this.vaultService.normalizeRelPath(trimmed, { requiredExt: '.md' });
  }

  // ==================== Config (AES-256-GCM Encrypted Secrets) ====================

  getConfig(): DiscordConfigDto {
    const row = this.db
      .prepare(`SELECT * FROM discord_config WHERE id = 1`)
      .get() as ConfigRow | undefined;

    if (!row) {
      return {
        configured: false,
        hasBotToken: false,
        applicationIdMasked: null,
        guildBotEnabled: true,
        userInstallEnabled: true,
        defaultMode: 'note_taking',
        defaultProfileId: null,
        defaultTargetNote: null,
        defaultLayerId: null,
        autoApplyProfileDiffs: false,
        updatedAtMs: 0,
      };
    }

    let appIdPlain: string | null = null;
    if (row.application_id_enc) {
      try {
        appIdPlain = decryptSecretAes256Gcm(row.application_id_enc, this.secretKey);
      } catch {
        appIdPlain = null;
      }
    }

    return {
      configured: Boolean(row.bot_token_enc || row.application_id_enc),
      hasBotToken: Boolean(row.bot_token_enc),
      applicationIdMasked: maskSecretValue(appIdPlain),
      guildBotEnabled: Boolean(row.guild_bot_enabled),
      userInstallEnabled: Boolean(row.user_install_enabled),
      defaultMode: (row.default_mode as DiscordCopilotMode) || 'note_taking',
      defaultProfileId: row.default_profile_id,
      defaultTargetNote: row.default_target_note,
      defaultLayerId: row.default_layer_id,
      autoApplyProfileDiffs: Boolean(row.auto_apply_profile_diffs),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  updateConfig(input: UpdateDiscordConfigRequest): DiscordConfigDto {
    const existing = this.db
      .prepare(`SELECT * FROM discord_config WHERE id = 1`)
      .get() as ConfigRow | undefined;

    const now = Date.now();
    let botTokenEnc = existing?.bot_token_enc ?? null;
    if (input.botToken !== undefined) {
      botTokenEnc =
        input.botToken && input.botToken.trim()
          ? encryptSecretAes256Gcm(input.botToken.trim(), this.secretKey)
          : null;
    }

    let appIdEnc = existing?.application_id_enc ?? null;
    if (input.applicationId !== undefined) {
      appIdEnc =
        input.applicationId && input.applicationId.trim()
          ? encryptSecretAes256Gcm(input.applicationId.trim(), this.secretKey)
          : null;
    }

    const defaultTargetNote =
      input.defaultTargetNote !== undefined
        ? this.validateOptionalNotePath(input.defaultTargetNote)
        : (existing?.default_target_note ?? null);

    this.db
      .prepare(
        `INSERT INTO discord_config (
          id, bot_token_enc, application_id_enc, guild_bot_enabled, user_install_enabled,
          default_mode, default_profile_id, default_target_note, default_layer_id,
          auto_apply_profile_diffs, updated_at_ms
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          bot_token_enc = excluded.bot_token_enc,
          application_id_enc = excluded.application_id_enc,
          guild_bot_enabled = excluded.guild_bot_enabled,
          user_install_enabled = excluded.user_install_enabled,
          default_mode = excluded.default_mode,
          default_profile_id = excluded.default_profile_id,
          default_target_note = excluded.default_target_note,
          default_layer_id = excluded.default_layer_id,
          auto_apply_profile_diffs = excluded.auto_apply_profile_diffs,
          updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        botTokenEnc,
        appIdEnc,
        (input.guildBotEnabled ?? Boolean(existing?.guild_bot_enabled ?? 1)) ? 1 : 0,
        (input.userInstallEnabled ?? Boolean(existing?.user_install_enabled ?? 1)) ? 1 : 0,
        input.defaultMode ?? existing?.default_mode ?? 'note_taking',
        input.defaultProfileId !== undefined
          ? input.defaultProfileId
          : (existing?.default_profile_id ?? null),
        defaultTargetNote,
        input.defaultLayerId !== undefined
          ? input.defaultLayerId
          : (existing?.default_layer_id ?? null),
        (input.autoApplyProfileDiffs ?? Boolean(existing?.auto_apply_profile_diffs ?? 0)) ? 1 : 0,
        now,
      );

    return this.getConfig();
  }

  /**
   * Decrypts stored credentials for internal server/Discord-app use only.
   */
  getDecryptedCredentials(): { botToken: string | null; applicationId: string | null } {
    const row = this.db
      .prepare(`SELECT bot_token_enc, application_id_enc FROM discord_config WHERE id = 1`)
      .get() as { bot_token_enc: string | null; application_id_enc: string | null } | undefined;
    return {
      botToken: row?.bot_token_enc ? decryptSecretAes256Gcm(row.bot_token_enc, this.secretKey) : null,
      applicationId: row?.application_id_enc
        ? decryptSecretAes256Gcm(row.application_id_enc, this.secretKey)
        : null,
    };
  }

  // ==================== Catalog ====================

  listCatalog(kind?: DiscordCatalogKind): DiscordCatalogEntry[] {
    const rows = kind
      ? (this.db
          .prepare(`SELECT * FROM discord_catalog WHERE kind = ? ORDER BY name ASC`)
          .all(kind) as unknown as CatalogRow[])
      : (this.db
          .prepare(`SELECT * FROM discord_catalog ORDER BY kind ASC, name ASC`)
          .all() as unknown as CatalogRow[]);
    return rows.map(mapCatalogRow);
  }

  getAutocompleteCatalog(): DiscordAutocompleteCatalog {
    const entries = this.listCatalog();
    const guilds: NonNullable<DiscordAutocompleteCatalog['guilds']> = [];
    const channels: NonNullable<DiscordAutocompleteCatalog['channels']> = [];
    const threads: NonNullable<DiscordAutocompleteCatalog['threads']> = [];
    const dms: NonNullable<DiscordAutocompleteCatalog['dms']> = [];
    const users: NonNullable<DiscordAutocompleteCatalog['users']> = [];

    for (const e of entries) {
      if (e.kind === 'guild') {
        guilds.push({ id: e.externalId, name: e.name });
      } else if (e.kind === 'channel') {
        channels.push({ id: e.externalId, name: e.name, guildId: e.parentId ?? null });
      } else if (e.kind === 'thread') {
        threads.push({ id: e.externalId, name: e.name, channelId: e.parentId ?? null });
      } else if (e.kind === 'dm') {
        dms.push({ id: e.externalId, name: e.name });
      } else if (e.kind === 'user') {
        users.push({
          id: e.externalId,
          username: e.name,
          displayName: e.metadata?.displayName ? String(e.metadata.displayName) : undefined,
        });
      }
    }

    return { guilds, channels, threads, dms, users };
  }

  syncCatalog(items: DiscordCatalogSyncItem[]): { synced: number; entries: DiscordCatalogEntry[] } {
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO discord_catalog (id, kind, external_id, name, parent_id, metadata_json, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(kind, external_id) DO UPDATE SET
         name = excluded.name,
         parent_id = COALESCE(excluded.parent_id, discord_catalog.parent_id),
         metadata_json = excluded.metadata_json,
         updated_at_ms = excluded.updated_at_ms`,
    );

    let synced = 0;
    for (const item of items) {
      const extId = item.externalId.trim();
      const name = item.name.trim();
      if (!extId || !name) continue;
      const rowId = `cat_${item.kind}_${extId}`;
      stmt.run(
        rowId,
        item.kind,
        extId,
        name,
        item.parentId ?? null,
        JSON.stringify(item.metadata ?? {}),
        now,
      );
      synced += 1;
    }

    return { synced, entries: this.listCatalog() };
  }

  private harvestCatalogFromMessages(messages: DiscordNormalizedMessage[]): void {
    const seen = new Set<string>();
    const items: DiscordCatalogSyncItem[] = [];
    const pushUnique = (item: DiscordCatalogSyncItem) => {
      const key = `${item.kind}:${item.externalId}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push(item);
    };

    for (const m of messages) {
      if (m.guildId && m.guildName) {
        pushUnique({ kind: 'guild', externalId: m.guildId, name: m.guildName });
      }
      if (m.channelId) {
        pushUnique({
          kind: m.isDm || !m.guildId ? 'dm' : 'channel',
          externalId: m.channelId,
          name: m.channelName || m.channelId,
          parentId: m.guildId ?? null,
        });
      }
      if (m.threadId) {
        pushUnique({
          kind: 'thread',
          externalId: m.threadId,
          name: m.threadName || m.threadId,
          parentId: m.channelId,
        });
      }
      if (m.authorId && m.authorUsername) {
        pushUnique({
          kind: 'user',
          externalId: m.authorId,
          name: m.authorUsername,
          metadata: m.authorDisplayName ? { displayName: m.authorDisplayName } : {},
        });
      }
    }

    if (items.length > 0) {
      this.syncCatalog(items);
    }
  }

  // ==================== Scan Rules CRUD ====================

  listRules(): DiscordScanRule[] {
    const rows = this.db
      .prepare(`SELECT * FROM discord_scan_rules ORDER BY updated_at_ms DESC`)
      .all() as unknown as RuleRow[];
    return rows.map(mapRuleRow);
  }

  getRule(id: string): DiscordScanRule | null {
    const row = this.db
      .prepare(`SELECT * FROM discord_scan_rules WHERE id = ?`)
      .get(id) as RuleRow | undefined;
    return row ? mapRuleRow(row) : null;
  }

  createRule(input: CreateDiscordScanRuleRequest): DiscordScanRule {
    // Strictly validate DSL AST — never executed against SQLite
    parseDiscordQuery(input.queryDsl);
    const targetNotePath = this.validateOptionalNotePath(input.targetNotePath);

    const id = `drule_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO discord_scan_rules (
          id, name, description, query_dsl, mode, profile_id, target_note_path,
          target_layer_id, auto_apply_profile_diffs, enabled, last_run_at_ms,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        (input.description ?? '').trim(),
        input.queryDsl.trim(),
        input.mode,
        input.profileId ?? null,
        targetNotePath,
        input.targetLayerId ?? null,
        input.autoApplyProfileDiffs ? 1 : 0,
        input.enabled === false ? 0 : 1,
        now,
        now,
      );

    return this.getRule(id)!;
  }

  updateRule(id: string, input: UpdateDiscordScanRuleRequest): DiscordScanRule {
    const existing = this.getRule(id);
    if (!existing) {
      throw new DiscordModuleError(404, 'Scan rule not found', 'NOT_FOUND');
    }
    const nextQuery = input.queryDsl !== undefined ? input.queryDsl.trim() : existing.queryDsl;
    parseDiscordQuery(nextQuery);
    const nextTargetNote =
      input.targetNotePath !== undefined
        ? this.validateOptionalNotePath(input.targetNotePath)
        : existing.targetNotePath;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE discord_scan_rules SET
          name = ?,
          description = ?,
          query_dsl = ?,
          mode = ?,
          profile_id = ?,
          target_note_path = ?,
          target_layer_id = ?,
          auto_apply_profile_diffs = ?,
          enabled = ?,
          updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        input.name !== undefined ? input.name.trim() : existing.name,
        input.description !== undefined ? input.description.trim() : existing.description,
        nextQuery,
        input.mode ?? existing.mode,
        input.profileId !== undefined ? input.profileId : existing.profileId,
        nextTargetNote,
        input.targetLayerId !== undefined ? input.targetLayerId : existing.targetLayerId,
        (input.autoApplyProfileDiffs ?? existing.autoApplyProfileDiffs) ? 1 : 0,
        (input.enabled ?? existing.enabled) ? 1 : 0,
        now,
        id,
      );

    return this.getRule(id)!;
  }

  deleteRule(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM discord_scan_rules WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  // ==================== Jobs & Ingestion ====================

  listJobs(limit = 50): DiscordScanJob[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM discord_scan_jobs ORDER BY started_at_ms DESC LIMIT ?`)
      .all(safeLimit) as unknown as JobRow[];
    return rows.map(mapJobRow);
  }

  getJob(id: string): DiscordScanJob | null {
    const row = this.db
      .prepare(`SELECT * FROM discord_scan_jobs WHERE id = ?`)
      .get(id) as JobRow | undefined;
    return row ? mapJobRow(row) : null;
  }

  async ingestMessages(req: DiscordIngestRequest): Promise<DiscordIngestResponse> {
    const cfg = this.getConfig();
    const rule = req.ruleId ? this.getRule(req.ruleId) : null;

    const mode: DiscordCopilotMode = req.mode ?? rule?.mode ?? cfg.defaultMode ?? 'note_taking';
    const profileId = req.profileId !== undefined ? req.profileId : (rule?.profileId ?? cfg.defaultProfileId);
    const queryDsl = req.queryDsl !== undefined ? req.queryDsl : (rule?.queryDsl ?? null);
    const targetNotePath = this.validateOptionalNotePath(
      req.targetNotePath !== undefined
        ? req.targetNotePath
        : (rule?.targetNotePath ?? cfg.defaultTargetNote),
    );
    const targetLayerId =
      req.targetLayerId !== undefined
        ? req.targetLayerId
        : (rule?.targetLayerId ?? cfg.defaultLayerId);
    const autoApplyProfileDiffs =
      req.autoApplyProfileDiffs ?? rule?.autoApplyProfileDiffs ?? cfg.autoApplyProfileDiffs;

    // Validate & compile AST safely before creating job
    const compiledAst = queryDsl && queryDsl.trim() ? parseDiscordQuery(queryDsl.trim()) : null;

    const jobId = `djob_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const totalReceived = req.messages.length;

    // 1. Evaluate DSL filter safely in memory (never against SQLite!)
    const matchedMessages = compiledAst
      ? evaluateDiscordQuery(compiledAst, req.messages)
      : [...req.messages];

    // 2. Harvest catalog metadata from received messages
    this.harvestCatalogFromMessages(req.messages);

    // 3. Create job record
    this.db
      .prepare(
        `INSERT INTO discord_scan_jobs (
          id, rule_id, source, mode, profile_id, query_dsl, target_note_path, target_layer_id,
          status, total_received, total_matched, total_ingested, total_deduped,
          summary_json, error_message, started_at_ms, finished_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, 0, 0, '{}', NULL, ?, NULL)`,
      )
      .run(
        jobId,
        rule?.id ?? null,
        req.source,
        mode,
        profileId,
        queryDsl,
        targetNotePath,
        targetLayerId,
        totalReceived,
        matchedMessages.length,
        now,
      );

    this.eventHub.emit(jobId, 'job_started', {
      jobId,
      status: 'running',
      totalReceived,
      totalMatched: matchedMessages.length,
    });

    // 4. Deduplicate against discord_ingested_messages by message_id
    const freshMessages: DiscordNormalizedMessage[] = [];
    let dedupedCount = 0;
    const seenInBatch = new Set<string>();
    const checkStmt = this.db.prepare(
      `SELECT message_id FROM discord_ingested_messages WHERE message_id = ?`,
    );

    for (const msg of matchedMessages) {
      const mid = String(msg.messageId ?? '').trim();
      if (!mid) continue;
      if (seenInBatch.has(mid) || checkStmt.get(mid)) {
        dedupedCount += 1;
        continue;
      }
      seenInBatch.add(mid);
      freshMessages.push(msg);
    }

    try {
      let summary: DiscordScanJobSummary = {};
      let proposals: DiscordProfileProposal[] = [];

      if (freshMessages.length > 0) {
        const result = await runDiscordCopilotPipeline({
          db: this.db,
          vaultService: this.vaultService,
          jobId,
          mode,
          profileId,
          targetNotePath,
          targetLayerId,
          autoApplyProfileDiffs,
          messages: freshMessages,
        });
        summary = result.summary;
        proposals = result.proposals;

        // Persist deduplication receipts ONLY after pipeline succeeds
        const insertMsgStmt = this.db.prepare(
          `INSERT OR IGNORE INTO discord_ingested_messages (
            message_id, job_id, channel_id, guild_id, thread_id, author_id, author_name,
            content, timestamp_ms, source, payload_json, ingested_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const ingestedAt = Date.now();
        for (const msg of freshMessages) {
          insertMsgStmt.run(
            msg.messageId,
            jobId,
            msg.channelId,
            msg.guildId ?? null,
            msg.threadId ?? null,
            msg.authorId,
            msg.authorDisplayName || msg.authorUsername,
            msg.content,
            msg.timestampMs,
            req.source,
            JSON.stringify(msg),
            ingestedAt,
          );
        }
      }

      const finishedAt = Date.now();
      this.db
        .prepare(
          `UPDATE discord_scan_jobs SET
            status = 'completed',
            total_ingested = ?,
            total_deduped = ?,
            summary_json = ?,
            finished_at_ms = ?
           WHERE id = ?`,
        )
        .run(freshMessages.length, dedupedCount, JSON.stringify(summary), finishedAt, jobId);

      if (rule) {
        this.db
          .prepare(`UPDATE discord_scan_rules SET last_run_at_ms = ? WHERE id = ?`)
          .run(finishedAt, rule.id);
      }

      const job = this.getJob(jobId)!;
      this.eventHub.emit(jobId, 'job_completed', { job, proposalsCount: proposals.length });
      return { job, proposals };
    } catch (err) {
      const finishedAt = Date.now();
      const errMsg = err instanceof Error ? err.message : String(err);
      this.db
        .prepare(
          `UPDATE discord_scan_jobs SET
            status = 'failed',
            total_deduped = ?,
            error_message = ?,
            finished_at_ms = ?
           WHERE id = ?`,
        )
        .run(dedupedCount, errMsg, finishedAt, jobId);

      this.eventHub.emit(jobId, 'job_failed', { jobId, status: 'failed', error: errMsg });

      if (err instanceof DiscordAgyError) {
        throw new DiscordModuleError(err.statusCode, err.message, 'AGY_PIPELINE_ERROR');
      }
      throw err;
    }
  }

  async ingestDataPackageZip(
    zipBuf: Buffer,
    opts: Omit<DiscordIngestRequest, 'source' | 'messages'>,
  ): Promise<DiscordIngestResponse> {
    const parsed = parseDiscordDataPackageZip(zipBuf);
    if (parsed.catalog.length > 0) {
      this.syncCatalog(parsed.catalog);
    }
    return this.ingestMessages({
      ...opts,
      source: 'data_package_zip',
      messages: parsed.messages,
    });
  }

  // ==================== Profile Edit Proposals (Review Queue) ====================

  listProposals(status?: DiscordProfileProposalStatus): DiscordProfileProposal[] {
    const rows = status
      ? (this.db
          .prepare(`SELECT * FROM discord_profile_proposals WHERE status = ? ORDER BY created_at_ms DESC`)
          .all(status) as unknown as ProposalRow[])
      : (this.db
          .prepare(`SELECT * FROM discord_profile_proposals ORDER BY created_at_ms DESC`)
          .all() as unknown as ProposalRow[]);
    return rows.map(mapProposalRow);
  }

  getProposal(id: string): DiscordProfileProposal | null {
    const row = this.db
      .prepare(`SELECT * FROM discord_profile_proposals WHERE id = ?`)
      .get(id) as ProposalRow | undefined;
    return row ? mapProposalRow(row) : null;
  }

  async approveProposal(id: string): Promise<DiscordProposalApproveResponse> {
    const proposal = this.getProposal(id);
    if (!proposal) {
      throw new DiscordModuleError(404, 'Profile proposal not found', 'NOT_FOUND');
    }
    if (proposal.status === 'applied') {
      throw new DiscordModuleError(409, 'Proposal has already been applied', 'ALREADY_APPLIED');
    }
    if (proposal.status === 'rejected') {
      throw new DiscordModuleError(409, 'Rejected proposal cannot be approved', 'ALREADY_REJECTED');
    }

    const applied = await applyProfileProposalToRelationships(
      this.db,
      this.vaultService,
      proposal,
    );
    const now = Date.now();
    const nextEntityName = applied.member ? proposal.targetEntityName : applied.entity.name;
    const nextMemberId = applied.member?.id ?? proposal.targetMemberId ?? null;
    this.db
      .prepare(
        `UPDATE discord_profile_proposals
         SET status = 'applied', target_entity_id = ?, target_entity_name = ?, target_member_id = ?, reviewed_at_ms = ?
         WHERE id = ?`,
      )
      .run(applied.entity.id, nextEntityName, nextMemberId, now, id);

    return {
      proposal: this.getProposal(id)!,
      entityId: applied.entity.id,
      entity: applied.entity,
      memberId: applied.member?.id ?? null,
      member: applied.member ?? null,
      createdEntity: applied.createdEntity,
    };
  }

  rejectProposal(id: string): DiscordProfileProposal {
    const proposal = this.getProposal(id);
    if (!proposal) {
      throw new DiscordModuleError(404, 'Profile proposal not found', 'NOT_FOUND');
    }
    if (proposal.status === 'applied') {
      throw new DiscordModuleError(409, 'Applied proposal cannot be rejected', 'ALREADY_APPLIED');
    }
    const now = Date.now();
    this.db
      .prepare(`UPDATE discord_profile_proposals SET status = 'rejected', reviewed_at_ms = ? WHERE id = ?`)
      .run(now, id);
    return this.getProposal(id)!;
  }
}
