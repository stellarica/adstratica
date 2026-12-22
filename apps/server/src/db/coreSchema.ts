import type { DatabaseSync } from 'node:sqlite';

export function initCoreSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_totp (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret_base32 TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      pending_secret_base32 TEXT,
      last_used_step INTEGER,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_backup_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auth_backup_codes_user
      ON auth_backup_codes(user_id);

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT,
      created_at_ms INTEGER NOT NULL,
      last_used_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      revoked_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_auth_sessions_token_hash
      ON auth_sessions(token_hash);

    CREATE TABLE IF NOT EXISTS vault_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      frontmatter_json TEXT NOT NULL DEFAULT '{}',
      body TEXT NOT NULL DEFAULT '',
      raw_markdown TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      tags_text TEXT NOT NULL DEFAULT '',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      content_hash TEXT NOT NULL,
      disk_mtime_ms INTEGER NOT NULL DEFAULT 0,
      source_origin TEXT NOT NULL DEFAULT 'vault',
      source_external_path TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS vault_notes_fts USING fts5(
      title,
      tags_text,
      body,
      content='vault_notes',
      content_rowid='id',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TRIGGER IF NOT EXISTS vault_notes_ai AFTER INSERT ON vault_notes BEGIN
      INSERT INTO vault_notes_fts(rowid, title, tags_text, body)
      VALUES(new.id, new.title, new.tags_text, new.body);
    END;

    CREATE TRIGGER IF NOT EXISTS vault_notes_ad AFTER DELETE ON vault_notes BEGIN
      INSERT INTO vault_notes_fts(vault_notes_fts, rowid, title, tags_text, body)
      VALUES('delete', old.id, old.title, old.tags_text, old.body);
    END;

    CREATE TRIGGER IF NOT EXISTS vault_notes_au AFTER UPDATE ON vault_notes BEGIN
      INSERT INTO vault_notes_fts(vault_notes_fts, rowid, title, tags_text, body)
      VALUES('delete', old.id, old.title, old.tags_text, old.body);
      INSERT INTO vault_notes_fts(rowid, title, tags_text, body)
      VALUES(new.id, new.title, new.tags_text, new.body);
    END;

    CREATE TABLE IF NOT EXISTS vault_canvases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      nodes_json TEXT NOT NULL DEFAULT '[]',
      edges_json TEXT NOT NULL DEFAULT '[]',
      extra_json TEXT NOT NULL DEFAULT '{}',
      raw_json TEXT NOT NULL DEFAULT '{}',
      content_hash TEXT NOT NULL,
      disk_mtime_ms INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_diagrams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL DEFAULT 'Untitled Diagram',
      doc_json TEXT NOT NULL DEFAULT '{}',
      raw_json TEXT NOT NULL DEFAULT '{}',
      content_hash TEXT NOT NULL,
      disk_mtime_ms INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_path TEXT NOT NULL,
      target_raw TEXT NOT NULL,
      target_path TEXT,
      link_type TEXT NOT NULL,
      alias_text TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_vault_links_source
      ON vault_links(source_path);

    CREATE INDEX IF NOT EXISTS idx_vault_links_target
      ON vault_links(target_path);

    CREATE TABLE IF NOT EXISTS vault_sync_state (
      rel_path TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      last_synced_hash TEXT NOT NULL,
      last_disk_mtime_ms INTEGER NOT NULL,
      last_synced_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel_path TEXT NOT NULL,
      conflict_copy_path TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
  `);

  const totpCols = db.prepare(`PRAGMA table_info(auth_totp)`).all() as Array<{ name: string }>;
  if (!totpCols.some((c) => c.name === 'last_used_step')) {
    db.exec(`ALTER TABLE auth_totp ADD COLUMN last_used_step INTEGER;`);
  }
}
