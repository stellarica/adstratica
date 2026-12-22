import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Official Adstratica Ed25519 release verification public key (32-byte raw curve point, base64).
 * Override via ADSTRATICA_UPDATE_PUBLIC_KEY environment variable or Settings -> Updates.
 */
export const DEFAULT_OFFICIAL_PUBLIC_KEY_BASE64 =
  'hICogPKBvmgFcIBNjNoQaJcFzwHsNnsRK28NgoCVCmc=';

/**
 * Default release source for new installs: the signed manifest attached to the latest GitHub release.
 * GitHub redirects `releases/latest/download/<asset>` to the newest non-prerelease release.
 * Override via ADSTRATICA_UPDATE_UPSTREAM_URL or Settings -> Updates (use `local://releases` to serve
 * releases staged under ADSTRATICA_RELEASES_DIR instead).
 */
export const DEFAULT_UPSTREAM_SOURCE_URL =
  'https://github.com/stellarica/adstratica/releases/latest/download/release-manifest.json';

export function initUpdatesSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS updates_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      channel TEXT NOT NULL DEFAULT 'stable',
      upstream_url TEXT NOT NULL,
      public_key_base64 TEXT NOT NULL,
      auto_check_enabled INTEGER NOT NULL DEFAULT 1,
      feed_secret_hex TEXT NOT NULL,
      last_checked_at_ms INTEGER,
      cached_manifest_json TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS updates_history (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      channel TEXT NOT NULL,
      from_version TEXT NOT NULL,
      to_version TEXT NOT NULL,
      status TEXT NOT NULL,
      backup_path TEXT,
      artifact_sha256 TEXT,
      details TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL,
      completed_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_updates_history_created
      ON updates_history(created_at_ms DESC);
  `);

  const existing = db.prepare(`SELECT id FROM updates_config WHERE id = 1`).get() as
    | { id: number }
    | undefined;
  if (!existing) {
    const now = Date.now();
    const envPubKey = process.env.ADSTRATICA_UPDATE_PUBLIC_KEY?.trim();
    const envUpstream = process.env.ADSTRATICA_UPDATE_UPSTREAM_URL?.trim();
    const feedSecretHex = crypto.randomBytes(32).toString('hex');
    db.prepare(
      `INSERT INTO updates_config (
         id, channel, upstream_url, public_key_base64, auto_check_enabled,
         feed_secret_hex, last_checked_at_ms, cached_manifest_json, updated_at_ms
       ) VALUES (1, 'stable', ?, ?, 1, ?, NULL, NULL, ?)`,
    ).run(
      envUpstream || DEFAULT_UPSTREAM_SOURCE_URL,
      envPubKey || DEFAULT_OFFICIAL_PUBLIC_KEY_BASE64,
      feedSecretHex,
      now,
    );
  }
}
