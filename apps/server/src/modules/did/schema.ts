import type { DatabaseSync } from 'node:sqlite';

export function initDidSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS did_subsystems (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      color TEXT NOT NULL DEFAULT '#6366f1',
      emoji TEXT,
      parent_subsystem_id TEXT REFERENCES did_subsystems(id) ON DELETE SET NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS did_alters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      display_name TEXT,
      pronouns TEXT,
      role TEXT,
      description TEXT,
      color TEXT NOT NULL DEFAULT '#6366f1',
      avatar_url TEXT,
      birthday TEXT,
      subsystem_id TEXT REFERENCES did_subsystems(id) ON DELETE SET NULL,
      privacy TEXT NOT NULL DEFAULT 'private',
      is_archived INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_did_alters_subsystem ON did_alters(subsystem_id);

    CREATE TABLE IF NOT EXISTS did_subsystem_members (
      subsystem_id TEXT NOT NULL REFERENCES did_subsystems(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES did_alters(id) ON DELETE CASCADE,
      PRIMARY KEY (subsystem_id, member_id)
    );

    CREATE INDEX IF NOT EXISTS idx_did_subsystem_members_member ON did_subsystem_members(member_id);

    CREATE TABLE IF NOT EXISTS did_custom_fields (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      field_type INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS did_custom_fronts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#94a3b8',
      description TEXT,
      avatar_url TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS did_switches (
      id TEXT PRIMARY KEY,
      member_ids_json TEXT NOT NULL DEFAULT '[]',
      custom_front_ids_json TEXT NOT NULL DEFAULT '[]',
      custom_status TEXT,
      note TEXT,
      start_time_ms INTEGER NOT NULL,
      end_time_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_did_switches_time ON did_switches(start_time_ms, end_time_ms);
    CREATE INDEX IF NOT EXISTS idx_did_switches_live ON did_switches(end_time_ms) WHERE end_time_ms IS NULL;

    CREATE TABLE IF NOT EXISTS did_journals (
      id TEXT PRIMARY KEY,
      author_member_ids_json TEXT NOT NULL DEFAULT '[]',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      mood TEXT,
      is_private INTEGER NOT NULL DEFAULT 0,
      vault_rel_path TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_did_journals_created ON did_journals(created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS did_polls (
      id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      description TEXT,
      allow_multiple INTEGER NOT NULL DEFAULT 0,
      is_closed INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS did_poll_options (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES did_polls(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_did_poll_options_poll ON did_poll_options(poll_id, sort_order);

    CREATE TABLE IF NOT EXISTS did_poll_votes (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES did_polls(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES did_alters(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL REFERENCES did_poll_options(id) ON DELETE CASCADE,
      comment TEXT,
      voted_at_ms INTEGER NOT NULL,
      UNIQUE(poll_id, member_id, option_id)
    );

    CREATE INDEX IF NOT EXISTS idx_did_poll_votes_poll ON did_poll_votes(poll_id);
  `);
}
