import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initCoreSchema } from './coreSchema.js';
import { initMihogarSchema } from '../modules/mihogar/schema.js';
import { initDidSchema } from '../modules/did/schema.js';
import { initFinanceSchema } from '../modules/finance/schema.js';
import { initMindspaceSchema } from '../modules/mindspace/schema.js';
import { initCopilotSchema } from '../modules/copilot/schema.js';
import { initRelationshipsSchema } from '../modules/relationships/schema.js';
import { initDiscordSchema } from '../modules/discord/schema.js';
import { initUpdatesSchema } from '../modules/updates/schema.js';
import { initPublishingSchema } from '../modules/publishing/schema.js';

export function initDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  initCoreSchema(db);
  initMihogarSchema(db);
  initDidSchema(db);
  initFinanceSchema(db);
  initMindspaceSchema(db);
  initCopilotSchema(db);
  initRelationshipsSchema(db);
  initDiscordSchema(db);
  initUpdatesSchema(db);
  initPublishingSchema(db);

  return db;
}
