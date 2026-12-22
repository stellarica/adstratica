import type { DatabaseSync } from 'node:sqlite';

export function initRelationshipsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rel_entities (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('system', 'person')),
      name TEXT NOT NULL,
      affinity_level INTEGER,
      pronouns TEXT,
      description TEXT,
      notes TEXT,
      color TEXT NOT NULL DEFAULT '#6366f1',
      avatar_url TEXT,
      is_self INTEGER NOT NULL DEFAULT 0,
      did_sync_enabled INTEGER NOT NULL DEFAULT 0,
      enclosed_layer_id TEXT REFERENCES mindspace_layers(id) ON DELETE SET NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_rel_entities_single_self
      ON rel_entities(is_self)
      WHERE is_self = 1;

    CREATE INDEX IF NOT EXISTS idx_rel_entities_kind
      ON rel_entities(kind);

    CREATE TABLE IF NOT EXISTS rel_system_members (
      id TEXT PRIMARY KEY,
      system_entity_id TEXT NOT NULL REFERENCES rel_entities(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      affinity_level INTEGER,
      pronouns TEXT,
      role TEXT,
      description TEXT,
      notes TEXT,
      color TEXT NOT NULL DEFAULT '#818cf8',
      avatar_url TEXT,
      did_member_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rel_members_system
      ON rel_system_members(system_entity_id);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_rel_members_system_did
      ON rel_system_members(system_entity_id, did_member_id)
      WHERE did_member_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS rel_edges (
      id TEXT PRIMARY KEY,
      source_entity_id TEXT NOT NULL REFERENCES rel_entities(id) ON DELETE CASCADE,
      source_member_id TEXT REFERENCES rel_system_members(id) ON DELETE CASCADE,
      target_entity_id TEXT NOT NULL REFERENCES rel_entities(id) ON DELETE CASCADE,
      target_member_id TEXT REFERENCES rel_system_members(id) ON DELETE CASCADE,
      relationship_type TEXT NOT NULL DEFAULT 'partner',
      label TEXT,
      status TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      directed INTEGER NOT NULL DEFAULT 0,
      source_to_target_affinity INTEGER,
      target_to_source_affinity INTEGER,
      color TEXT,
      weight REAL NOT NULL DEFAULT 1.0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rel_edges_source
      ON rel_edges(source_entity_id, source_member_id);

    CREATE INDEX IF NOT EXISTS idx_rel_edges_target
      ON rel_edges(target_entity_id, target_member_id);

    CREATE TABLE IF NOT EXISTS rel_groups (
      id TEXT PRIMARY KEY,
      label TEXT,
      color TEXT NOT NULL DEFAULT '#10b981',
      description TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rel_group_memberships (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES rel_groups(id) ON DELETE CASCADE,
      entity_id TEXT NOT NULL REFERENCES rel_entities(id) ON DELETE CASCADE,
      member_id TEXT REFERENCES rel_system_members(id) ON DELETE CASCADE,
      created_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_rel_gm_entity_only
      ON rel_group_memberships(group_id, entity_id)
      WHERE member_id IS NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_rel_gm_member
      ON rel_group_memberships(group_id, entity_id, member_id)
      WHERE member_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_rel_gm_group
      ON rel_group_memberships(group_id);

    CREATE INDEX IF NOT EXISTS idx_rel_gm_entity
      ON rel_group_memberships(entity_id);
  `);
}
