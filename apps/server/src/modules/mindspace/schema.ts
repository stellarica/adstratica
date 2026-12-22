import type { DatabaseSync } from 'node:sqlite';

export function initMindspaceSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mindspace_layers (
      id TEXT PRIMARY KEY,
      parent_layer_id TEXT REFERENCES mindspace_layers(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      folder_path TEXT NOT NULL DEFAULT '',
      canvas_rel_path TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      global_notes_visible INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_layers_parent
      ON mindspace_layers(parent_layer_id);

    CREATE TABLE IF NOT EXISTS mindspace_nodes (
      id TEXT PRIMARY KEY,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'text',
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      width REAL NOT NULL DEFAULT 280,
      height REAL NOT NULL DEFAULT 160,
      color TEXT,
      text TEXT NOT NULL DEFAULT '',
      file_rel_path TEXT,
      subpath TEXT,
      url TEXT,
      label TEXT,
      background TEXT,
      background_style TEXT,
      display_mode TEXT NOT NULL DEFAULT 'sticky',
      child_layer_id TEXT REFERENCES mindspace_layers(id) ON DELETE SET NULL,
      linked_note_id TEXT,
      linked_from_node_id TEXT,
      z_index INTEGER NOT NULL DEFAULT 1,
      show_ghost_preview INTEGER NOT NULL DEFAULT 0,
      extra_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_nodes_layer
      ON mindspace_nodes(layer_id);

    CREATE TABLE IF NOT EXISTS mindspace_edges (
      id TEXT PRIMARY KEY,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      from_node TEXT NOT NULL,
      to_node TEXT NOT NULL,
      from_side TEXT,
      to_side TEXT,
      from_end TEXT,
      to_end TEXT,
      color TEXT,
      label TEXT,
      extra_json TEXT NOT NULL DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_edges_layer
      ON mindspace_edges(layer_id);

    CREATE TABLE IF NOT EXISTS mindspace_cross_links (
      id TEXT PRIMARY KEY,
      source_layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      source_node_id TEXT NOT NULL,
      target_layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      target_node_id TEXT NOT NULL,
      is_invisible INTEGER NOT NULL DEFAULT 1,
      is_shared INTEGER NOT NULL DEFAULT 1,
      shared_entity TEXT,
      label TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_cross_links_source
      ON mindspace_cross_links(source_layer_id, source_node_id);

    CREATE INDEX IF NOT EXISTS idx_mindspace_cross_links_target
      ON mindspace_cross_links(target_layer_id, target_node_id);

    CREATE TABLE IF NOT EXISTS mindspace_drawings (
      id TEXT PRIMARY KEY,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      color TEXT NOT NULL DEFAULT '#38BDF8',
      width REAL NOT NULL DEFAULT 3,
      opacity REAL NOT NULL DEFAULT 1.0,
      points_json TEXT NOT NULL,
      z_index INTEGER NOT NULL DEFAULT 10,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_drawings_layer
      ON mindspace_drawings(layer_id);

    CREATE TABLE IF NOT EXISTS mindspace_z_notes (
      id TEXT PRIMARY KEY,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL DEFAULT 'node',
      target_id TEXT NOT NULL,
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      width REAL NOT NULL DEFAULT 220,
      height REAL NOT NULL DEFAULT 140,
      z_index INTEGER NOT NULL DEFAULT 10,
      content TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#FEF08A',
      is_visible INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_z_notes_layer_target
      ON mindspace_z_notes(layer_id, target_id);

    CREATE TABLE IF NOT EXISTS mindspace_latex_cache (
      cache_key TEXT PRIMARY KEY,
      engine TEXT NOT NULL,
      output_format TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      artifact_base64 TEXT NOT NULL,
      log TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mindspace_calendar_links (
      id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      home_id TEXT,
      layer_id TEXT NOT NULL REFERENCES mindspace_layers(id) ON DELETE CASCADE,
      node_id TEXT,
      note_rel_path TEXT,
      link_role TEXT NOT NULL DEFAULT 'reference',
      label TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mindspace_cal_links_source
      ON mindspace_calendar_links(source_kind, source_id);

    CREATE INDEX IF NOT EXISTS idx_mindspace_cal_links_layer_node
      ON mindspace_calendar_links(layer_id, node_id);
  `);
}
