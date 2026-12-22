import type { DatabaseSync } from 'node:sqlite';

export function initDiscordSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discord_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      bot_token_enc TEXT,
      application_id_enc TEXT,
      guild_bot_enabled INTEGER NOT NULL DEFAULT 1,
      user_install_enabled INTEGER NOT NULL DEFAULT 1,
      default_mode TEXT NOT NULL DEFAULT 'note_taking',
      default_profile_id TEXT,
      default_target_note TEXT,
      default_layer_id TEXT,
      auto_apply_profile_diffs INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS discord_catalog (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('guild', 'channel', 'thread', 'dm', 'user')),
      external_id TEXT NOT NULL,
      name TEXT NOT NULL,
      parent_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at_ms INTEGER NOT NULL,
      UNIQUE(kind, external_id)
    );

    CREATE INDEX IF NOT EXISTS idx_discord_catalog_kind
      ON discord_catalog(kind, name);

    CREATE TABLE IF NOT EXISTS discord_scan_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      query_dsl TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'note_taking',
      profile_id TEXT,
      target_note_path TEXT,
      target_layer_id TEXT,
      auto_apply_profile_diffs INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS discord_scan_jobs (
      id TEXT PRIMARY KEY,
      rule_id TEXT REFERENCES discord_scan_rules(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      mode TEXT NOT NULL,
      profile_id TEXT,
      query_dsl TEXT,
      target_note_path TEXT,
      target_layer_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      total_received INTEGER NOT NULL DEFAULT 0,
      total_matched INTEGER NOT NULL DEFAULT 0,
      total_ingested INTEGER NOT NULL DEFAULT 0,
      total_deduped INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT,
      started_at_ms INTEGER NOT NULL,
      finished_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_discord_scan_jobs_started
      ON discord_scan_jobs(started_at_ms DESC);

    CREATE TABLE IF NOT EXISTS discord_ingested_messages (
      message_id TEXT PRIMARY KEY,
      job_id TEXT REFERENCES discord_scan_jobs(id) ON DELETE SET NULL,
      channel_id TEXT NOT NULL,
      guild_id TEXT,
      thread_id TEXT,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      source TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      ingested_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_discord_ingested_channel_ts
      ON discord_ingested_messages(channel_id, timestamp_ms DESC);

    CREATE TABLE IF NOT EXISTS discord_profile_proposals (
      id TEXT PRIMARY KEY,
      job_id TEXT REFERENCES discord_scan_jobs(id) ON DELETE SET NULL,
      target_entity_id TEXT,
      target_entity_name TEXT NOT NULL,
      target_member_id TEXT,
      discord_user_id TEXT,
      discord_username TEXT,
      diff_json TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 0.7,
      source_message_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'applied')),
      created_at_ms INTEGER NOT NULL,
      reviewed_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_discord_proposals_status
      ON discord_profile_proposals(status, created_at_ms DESC);
  `);
}
