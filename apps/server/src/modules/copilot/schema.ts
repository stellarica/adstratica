import type { DatabaseSync } from 'node:sqlite';
import type { CopilotLanguage, CopilotProfile } from '@adstratica/shared';

export const BUILTIN_PROFILES: ReadonlyArray<Omit<CopilotProfile, 'createdAtMs' | 'updatedAtMs'>> = [
  {
    id: 'school-lecture',
    name: 'School Class / Lecture',
    description: 'Structured lecture notes, theorems, formulas, deadlines, and study cues.',
    builtIn: true,
    isBuiltin: true,
    promptInstructions:
      'Extract definitions, theorems/formulas, assignments/deadlines, and study cues.',
    systemPrompt:
      'Extract definitions, theorems/formulas, assignments/deadlines, and study cues.',
    outputSections: ['Definitions', 'Formulas', 'Deadlines', 'Study Cues'],
    entityTypes: ['Concept', 'Formula', 'Theorem', 'Assignment'],
    noteTemplate: '## Lecture Notes\n{notes}\n',
    speakerLabels: ['[Lecturer]', '[Student]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
  },
  {
    id: 'general-notes',
    name: 'General Note-Taking',
    description: 'Key takeaways, action items, topics/entities, and follow-up cues.',
    builtIn: true,
    isBuiltin: true,
    promptInstructions: 'Summarize key takeaways, action items, and relevant entities.',
    systemPrompt: 'Summarize key takeaways, action items, and relevant entities.',
    outputSections: ['Key Takeaways', 'Action Items', 'Follow-Up Cues'],
    entityTypes: ['Topic', 'Person', 'Task', 'Concept'],
    noteTemplate: '## Notes\n{notes}\n',
    speakerLabels: ['[Me]', '[Other]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
  },
  {
    id: 'meeting',
    name: 'Meeting',
    description: 'Decisions, action items with owners/dates, open questions, and blockers.',
    builtIn: true,
    isBuiltin: true,
    promptInstructions:
      'Capture decisions, action items with owners, blockers, and open questions.',
    systemPrompt:
      'Capture decisions, action items with owners, blockers, and open questions.',
    outputSections: ['Decisions', 'Action Items', 'Blockers', 'Open Questions'],
    entityTypes: ['Person', 'Project', 'Decision', 'Blocker'],
    noteTemplate: '## Meeting Notes\n{notes}\n',
    speakerLabels: ['[Me]', '[Participant]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
  },
  {
    id: 'ttrpg-session',
    name: 'TTRPG Session',
    description:
      'First-class TTRPG copilot with [Me]/[Party] framing, NPCs, quests, lore & tactical cues.',
    builtIn: true,
    isBuiltin: true,
    promptInstructions:
      'Track plot developments, NPCs, locations, clues, loot, quests, and tactical cues.',
    systemPrompt:
      'Track plot developments, NPCs, locations, clues, loot, quests, and tactical cues.',
    outputSections: ['Session Notes', 'Quests & Clues', 'Tactical & Lore Cues'],
    entityTypes: ['NPC', 'Location', 'Quest', 'Item', 'Faction'],
    noteTemplate: '## TTRPG Session Notes\n{notes}\n',
    speakerLabels: ['[Me]', '[Party]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
  },
];

interface TableInfoRow {
  name: string;
  pk: number;
}

function hasLegacySingleColumnPk(db: DatabaseSync, tableName: 'copilot_cues' | 'copilot_entities'): boolean {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as unknown as TableInfoRow[];
  const idCol = cols.find((c) => c.name === 'id');
  const sessionCol = cols.find((c) => c.name === 'session_id');
  return Boolean(idCol && idCol.pk > 0 && sessionCol && sessionCol.pk === 0);
}

function migrateLegacySinglePkTables(db: DatabaseSync): void {
  const migrateCues = hasLegacySingleColumnPk(db, 'copilot_cues');
  const migrateEntities = hasLegacySingleColumnPk(db, 'copilot_entities');
  if (!migrateCues && !migrateEntities) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (migrateCues) {
      db.exec(`
        DROP TABLE IF EXISTS copilot_cues_legacy;
        ALTER TABLE copilot_cues RENAME TO copilot_cues_legacy;
        CREATE TABLE copilot_cues (
          id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
          category TEXT NOT NULL DEFAULT 'cue',
          title TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL,
          is_pinned INTEGER NOT NULL DEFAULT 0,
          is_dismissed INTEGER NOT NULL DEFAULT 0,
          created_at_ms INTEGER NOT NULL,
          PRIMARY KEY (session_id, id)
        );
        INSERT INTO copilot_cues (id, session_id, category, title, body, is_pinned, is_dismissed, created_at_ms)
        SELECT id, session_id, category, title, body, is_pinned, is_dismissed, created_at_ms
        FROM copilot_cues_legacy;
        DROP TABLE copilot_cues_legacy;
        CREATE INDEX IF NOT EXISTS idx_copilot_cues_session ON copilot_cues(session_id, created_at_ms);
      `);
    }

    if (migrateEntities) {
      db.exec(`
        DROP TABLE IF EXISTS copilot_entities_legacy;
        ALTER TABLE copilot_entities RENAME TO copilot_entities_legacy;
        CREATE TABLE copilot_entities (
          id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          entity_type TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          linked_note_path TEXT,
          linked_node_id TEXT,
          created_at_ms INTEGER NOT NULL,
          PRIMARY KEY (session_id, id)
        );
        INSERT INTO copilot_entities (id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms)
        SELECT id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms
        FROM copilot_entities_legacy;
        DROP TABLE copilot_entities_legacy;
        CREATE INDEX IF NOT EXISTS idx_copilot_entities_session ON copilot_entities(session_id, created_at_ms);
      `);
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function initCopilotSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS copilot_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      daemon_url TEXT,
      token_path TEXT,
      token_override TEXT,
      whisper_url TEXT,
      agy_bin TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS copilot_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_builtin INTEGER NOT NULL DEFAULT 0,
      prompt_instructions TEXT NOT NULL,
      output_sections_json TEXT NOT NULL,
      entity_types_json TEXT NOT NULL,
      note_template TEXT NOT NULL,
      speaker_labels_json TEXT NOT NULL,
      default_language TEXT NOT NULL DEFAULT 'auto',
      default_model TEXT NOT NULL,
      recap_model TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS copilot_sessions (
      id TEXT PRIMARY KEY,
      daemon_session_id TEXT,
      profile_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'auto',
      audio_source TEXT NOT NULL DEFAULT 'client_stream',
      vault_note_path TEXT,
      layer_id TEXT,
      context_text TEXT NOT NULL DEFAULT '',
      referenced_paths_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      started_at_ms INTEGER NOT NULL,
      stopped_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS copilot_transcripts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      speaker TEXT NOT NULL,
      text TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'auto',
      flushed INTEGER NOT NULL DEFAULT 0,
      timestamp_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS copilot_cues (
      id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      category TEXT NOT NULL DEFAULT 'cue',
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_dismissed INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (session_id, id)
    );

    CREATE TABLE IF NOT EXISTS copilot_entities (
      id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      entity_type TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      linked_note_path TEXT,
      linked_node_id TEXT,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (session_id, id)
    );

    CREATE TABLE IF NOT EXISTS copilot_notes_log (
      session_id TEXT PRIMARY KEY REFERENCES copilot_sessions(id) ON DELETE CASCADE,
      markdown TEXT NOT NULL DEFAULT '',
      recap_markdown TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_copilot_transcripts_session ON copilot_transcripts(session_id, timestamp_ms);
    CREATE INDEX IF NOT EXISTS idx_copilot_cues_session ON copilot_cues(session_id, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_copilot_entities_session ON copilot_entities(session_id, created_at_ms);
  `);

  try {
    db.exec(`ALTER TABLE copilot_config ADD COLUMN agy_bin TEXT`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE copilot_transcripts ADD COLUMN flushed INTEGER NOT NULL DEFAULT 0`);
  } catch {
    // column already exists
  }

  migrateLegacySinglePkTables(db);

  const now = Date.now();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO copilot_profiles (
      id, name, description, is_builtin, prompt_instructions,
      output_sections_json, entity_types_json, note_template,
      speaker_labels_json, default_language, default_model, recap_model,
      created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of BUILTIN_PROFILES) {
    stmt.run(
      p.id,
      p.name,
      p.description,
      1,
      p.promptInstructions,
      JSON.stringify(p.outputSections),
      JSON.stringify(p.entityTypes),
      p.noteTemplate,
      JSON.stringify(p.speakerLabels),
      p.defaultLanguage satisfies CopilotLanguage,
      p.defaultModel,
      p.recapModel,
      now,
      now,
    );
  }
}
