import type { DatabaseSync } from 'node:sqlite';

export function initPublishingSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS published_shares (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      passphrase_hash TEXT,
      is_published INTEGER NOT NULL DEFAULT 1,
      allow_floating_notes INTEGER NOT NULL DEFAULT 1,
      include_calendar_cards INTEGER NOT NULL DEFAULT 1,
      include_diagrams INTEGER NOT NULL DEFAULT 1,
      include_manim_snapshots INTEGER NOT NULL DEFAULT 1,
      expires_at_ms INTEGER,
      view_count INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_published_shares_slug
      ON published_shares(slug);

    CREATE INDEX IF NOT EXISTS idx_published_shares_layer
      ON published_shares(layer_id);
  `);
}
