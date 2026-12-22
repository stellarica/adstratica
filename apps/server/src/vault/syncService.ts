import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AdstraticaDiagramDoc,
  JsonCanvasDocument,
  VaultCanvasDto,
  VaultConflictEntry,
  VaultDiagramDto,
  VaultDiagramSummary,
  VaultLinkEdge,
  VaultNoteDto,
  VaultNoteSummary,
  VaultSearchResult,
  VaultSyncReport,
} from '@adstratica/shared';
import {
  createEmptyDiagramDoc,
  parseDiagramJson,
  serializeDiagramDoc,
  validateAndNormalizeDiagramDoc,
} from '@adstratica/shared';
import type { ServerConfig } from '../config.js';
import { parseCanvasDocument, serializeCanvasDocument } from './canvas.js';
import { parseMarkdownDocument, upsertMarkerSectionInMarkdown } from './markdown.js';
import { scanTtrpgDirectory } from './ttrpg.js';

interface NoteRow {
  id: number;
  rel_path: string;
  title: string;
  frontmatter_json: string;
  body: string;
  raw_markdown: string;
  tags_json: string;
  aliases_json: string;
  content_hash: string;
  disk_mtime_ms: number;
  source_origin: 'vault' | 'ttrpg';
  source_external_path: string | null;
  is_deleted: number;
  updated_at_ms: number;
}

interface CanvasRow {
  id: number;
  rel_path: string;
  nodes_json: string;
  edges_json: string;
  extra_json: string;
  raw_json: string;
  content_hash: string;
  disk_mtime_ms: number;
  is_deleted: number;
  updated_at_ms: number;
}

interface DiagramRow {
  id: number;
  rel_path: string;
  title: string;
  doc_json: string;
  raw_json: string;
  content_hash: string;
  disk_mtime_ms: number;
  is_deleted: number;
  updated_at_ms: number;
}

interface SyncStateRow {
  rel_path: string;
  kind: 'note' | 'canvas' | 'diagram';
  last_synced_hash: string;
  last_disk_mtime_ms: number;
  last_synced_at_ms: number;
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function formatConflictStamp(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export class VaultPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultPathError';
  }
}

export class VaultValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultValidationError';
  }
}

export class VaultService {
  private readonly db: DatabaseSync;
  private readonly vaultDir: string;
  private readonly ttrpgDir: string;
  private readonly pendingDiskHashes = new Map<string, { hash: string; expiresAtMs: number }>();
  private syncChain: Promise<unknown> = Promise.resolve();
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(db: DatabaseSync, config: Pick<ServerConfig, 'vaultDir' | 'ttrpgDir'>) {
    this.db = db;
    const resolvedVault = path.resolve(config.vaultDir);
    fs.mkdirSync(resolvedVault, { recursive: true });
    this.vaultDir = fs.realpathSync(resolvedVault);
    this.ttrpgDir = path.resolve(config.ttrpgDir);
  }

  getVaultDir(): string {
    return this.vaultDir;
  }

  normalizeRelPath(
    inputPath: string,
    options?: { requiredExt?: '.md' | '.canvas' | '.diagram.json' },
  ): string {
    const trimmed = inputPath.replace(/\\/g, '/').trim();
    if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
      throw new VaultPathError(`Invalid or absolute vault path denied: ${inputPath}`);
    }
    const normalized = path.posix.normalize(trimmed);
    if (
      normalized === '.' ||
      normalized === '..' ||
      normalized.startsWith('../') ||
      path.posix.isAbsolute(normalized)
    ) {
      throw new VaultPathError(`Path traversal denied: ${inputPath}`);
    }
    const segments = normalized.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
        throw new VaultPathError(`Hidden or invalid vault path segment denied: ${inputPath}`);
      }
    }
    if (options?.requiredExt && !normalized.toLowerCase().endsWith(options.requiredExt)) {
      throw new VaultPathError(`Vault path must end with ${options.requiredExt}: ${inputPath}`);
    }
    return normalized;
  }

  resolveSafeVaultPath(
    relPath: string,
    options?: { requiredExt?: '.md' | '.canvas' | '.diagram.json' },
  ): { relPath: string; absPath: string } {
    const normalized = this.normalizeRelPath(relPath, options);
    const realVaultDir = fs.realpathSync(this.vaultDir);
    const vaultRootWithSep = realVaultDir.endsWith(path.sep)
      ? realVaultDir
      : `${realVaultDir}${path.sep}`;

    const segments = normalized.split('/');
    let cur = realVaultDir;
    for (const seg of segments) {
      cur = path.join(cur, seg);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(cur);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          break;
        }
        throw new VaultPathError(`Invalid vault path segment: ${relPath}`);
      }
      if (stat.isSymbolicLink()) {
        throw new VaultPathError(`Symlink path segment denied: ${relPath}`);
      }
      const realCur = fs.realpathSync(cur);
      if (realCur !== realVaultDir && !realCur.startsWith(vaultRootWithSep)) {
        throw new VaultPathError(`Path escapes vault directory: ${relPath}`);
      }
    }

    const absPath = path.resolve(realVaultDir, normalized);
    if (absPath !== realVaultDir && !absPath.startsWith(vaultRootWithSep)) {
      throw new VaultPathError(`Path escapes vault directory: ${relPath}`);
    }
    return { relPath: normalized, absPath };
  }

  private runSerialized<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.syncChain.then(fn, fn);
    this.syncChain = next.catch(() => undefined);
    return next;
  }

  private writeAtomic(absPath: string, relPath: string, content: string): number {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const hash = sha256Hex(content);
    this.pendingDiskHashes.set(relPath, { hash, expiresAtMs: Date.now() + 2000 });

    const tmpPath = `${absPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, absPath);
    const stat = fs.statSync(absPath);
    return Math.trunc(stat.mtimeMs);
  }

  private walkDiskFiles(): Map<
    string,
    { kind: 'note' | 'canvas' | 'diagram'; absPath: string; content: string; hash: string; mtimeMs: number }
  > {
    const found = new Map<
      string,
      { kind: 'note' | 'canvas' | 'diagram'; absPath: string; content: string; hash: string; mtimeMs: number }
    >();

    const walk = (dir: string): void => {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (/\.conflict-\d{8}T\d{6}(?:-\d+)?\.(?:md|canvas|diagram\.json)$/i.test(entry.name)) continue;
        if (entry.name.includes('.tmp-')) continue;

        const absPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(absPath);
        } else if (entry.isFile()) {
          const lowerName = entry.name.toLowerCase();
          const isDiagram = lowerName.endsWith('.diagram.json');
          const ext = path.extname(entry.name).toLowerCase();
          if (!isDiagram && ext !== '.md' && ext !== '.canvas') continue;
          const relPath = path.relative(this.vaultDir, absPath).split(path.sep).join('/');
          const content = fs.readFileSync(absPath, 'utf8');
          const stat = fs.statSync(absPath);
          found.set(relPath, {
            kind: isDiagram ? 'diagram' : ext === '.md' ? 'note' : 'canvas',
            absPath,
            content,
            hash: sha256Hex(content),
            mtimeMs: Math.trunc(stat.mtimeMs),
          });
        }
      }
    };

    walk(this.vaultDir);
    return found;
  }

  private upsertNoteDbRecord(
    relPath: string,
    rawMarkdown: string,
    mtimeMs: number,
    options?: {
      sourceOrigin?: 'vault' | 'ttrpg';
      sourceExternalPath?: string | null;
      updatedAtMs?: number;
    },
  ): VaultNoteDto {
    const parsed = parseMarkdownDocument(rawMarkdown, relPath);
    const hash = sha256Hex(rawMarkdown);
    const now = options?.updatedAtMs ?? Date.now();
    const tagsText = parsed.tags.join(' ');
    const sourceOrigin = options?.sourceOrigin ?? 'vault';
    const sourceExternalPath = options?.sourceExternalPath ?? null;

    this.db
      .prepare(
        `INSERT INTO vault_notes (
           rel_path, title, frontmatter_json, body, raw_markdown,
           tags_json, tags_text, aliases_json, content_hash, disk_mtime_ms,
           source_origin, source_external_path, is_deleted, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(rel_path) DO UPDATE SET
           title = excluded.title,
           frontmatter_json = excluded.frontmatter_json,
           body = excluded.body,
           raw_markdown = excluded.raw_markdown,
           tags_json = excluded.tags_json,
           tags_text = excluded.tags_text,
           aliases_json = excluded.aliases_json,
           content_hash = excluded.content_hash,
           disk_mtime_ms = excluded.disk_mtime_ms,
           source_origin = COALESCE(vault_notes.source_origin, excluded.source_origin),
           source_external_path = COALESCE(excluded.source_external_path, vault_notes.source_external_path),
           is_deleted = 0,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        relPath,
        parsed.title,
        JSON.stringify(parsed.frontmatter),
        parsed.body,
        rawMarkdown,
        JSON.stringify(parsed.tags),
        tagsText,
        JSON.stringify(parsed.aliases),
        hash,
        mtimeMs,
        sourceOrigin,
        sourceExternalPath,
        now,
        now,
      );

    this.replaceLinksForSource(relPath, parsed.links);
    return this.getNote(relPath)!;
  }

  private upsertCanvasDbRecord(
    relPath: string,
    rawJson: string,
    mtimeMs: number,
    updatedAtMs = Date.now(),
  ): VaultCanvasDto {
    const parsed = parseCanvasDocument(rawJson);
    const hash = sha256Hex(rawJson);

    this.db
      .prepare(
        `INSERT INTO vault_canvases (
           rel_path, nodes_json, edges_json, extra_json, raw_json,
           content_hash, disk_mtime_ms, is_deleted, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(rel_path) DO UPDATE SET
           nodes_json = excluded.nodes_json,
           edges_json = excluded.edges_json,
           extra_json = excluded.extra_json,
           raw_json = excluded.raw_json,
           content_hash = excluded.content_hash,
           disk_mtime_ms = excluded.disk_mtime_ms,
           is_deleted = 0,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        relPath,
        JSON.stringify(parsed.nodes),
        JSON.stringify(parsed.edges),
        JSON.stringify(parsed.extra),
        rawJson,
        hash,
        mtimeMs,
        updatedAtMs,
        updatedAtMs,
      );

    this.replaceLinksForSource(relPath, parsed.links);
    return this.getCanvas(relPath)!;
  }

  private upsertDiagramDbRecord(
    relPath: string,
    rawJson: string,
    mtimeMs: number,
    updatedAtMs = Date.now(),
  ): VaultDiagramDto {
    const parsed = parseDiagramJson(rawJson);
    const doc = parsed.ok
      ? parsed.doc
      : createEmptyDiagramDoc({
          title: path.posix.basename(relPath).replace(/\.diagram\.json$/i, '') || 'Untitled Diagram',
        });
    const hash = sha256Hex(rawJson);

    this.db
      .prepare(
        `INSERT INTO vault_diagrams (
           rel_path, title, doc_json, raw_json,
           content_hash, disk_mtime_ms, is_deleted, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(rel_path) DO UPDATE SET
           title = excluded.title,
           doc_json = excluded.doc_json,
           raw_json = excluded.raw_json,
           content_hash = excluded.content_hash,
           disk_mtime_ms = excluded.disk_mtime_ms,
           is_deleted = 0,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        relPath,
        doc.title,
        JSON.stringify(doc),
        rawJson,
        hash,
        mtimeMs,
        updatedAtMs,
        updatedAtMs,
      );

    return this.getDiagram(relPath)!;
  }

  private replaceLinksForSource(
    sourcePath: string,
    links: Array<{ targetRaw: string; linkType: 'wikilink' | 'embed' | 'canvas_file'; aliasText: string | null }>,
  ): void {
    this.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(sourcePath);
    const stmt = this.db.prepare(
      `INSERT INTO vault_links (source_path, target_raw, target_path, link_type, alias_text)
       VALUES (?, ?, NULL, ?, ?)`,
    );
    for (const link of links) {
      stmt.run(sourcePath, link.targetRaw, link.linkType, link.aliasText);
    }
  }

  private resolveAllLinkTargets(): void {
    const noteRows = this.db
      .prepare(`SELECT rel_path, title, aliases_json FROM vault_notes WHERE is_deleted = 0`)
      .all() as unknown as Array<{ rel_path: string; title: string; aliases_json: string }>;

    const byExact = new Map<string, string>();
    const byStem = new Map<string, string>();
    const byAlias = new Map<string, string>();

    for (const row of noteRows) {
      const lower = row.rel_path.toLowerCase();
      byExact.set(lower, row.rel_path);
      if (lower.endsWith('.md')) {
        byExact.set(lower.slice(0, -3), row.rel_path);
      }
      const stem = path.posix.basename(row.rel_path, '.md').toLowerCase();
      if (!byStem.has(stem)) {
        byStem.set(stem, row.rel_path);
      }
      if (row.title) {
        byAlias.set(row.title.toLowerCase(), row.rel_path);
      }
      try {
        const aliases = JSON.parse(row.aliases_json) as string[];
        for (const a of aliases) {
          byAlias.set(a.toLowerCase(), row.rel_path);
        }
      } catch {
        // ignore
      }
    }

    const links = this.db
      .prepare(`SELECT id, target_raw FROM vault_links`)
      .all() as unknown as Array<{ id: number; target_raw: string }>;

    const updateStmt = this.db.prepare(`UPDATE vault_links SET target_path = ? WHERE id = ?`);
    for (const link of links) {
      const key = link.target_raw.replace(/\\/g, '/').toLowerCase();
      const stemKey = path.posix.basename(key, '.md');
      const resolved =
        byExact.get(key) ?? byStem.get(key) ?? byStem.get(stemKey) ?? byAlias.get(key) ?? null;
      updateStmt.run(resolved, link.id);
    }
  }

  private setSyncState(
    relPath: string,
    kind: 'note' | 'canvas' | 'diagram',
    hash: string,
    mtimeMs: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO vault_sync_state (rel_path, kind, last_synced_hash, last_disk_mtime_ms, last_synced_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(rel_path) DO UPDATE SET
           kind = excluded.kind,
           last_synced_hash = excluded.last_synced_hash,
           last_disk_mtime_ms = excluded.last_disk_mtime_ms,
           last_synced_at_ms = excluded.last_synced_at_ms`,
      )
      .run(relPath, kind, hash, mtimeMs, Date.now());
  }

  private writeConflictCopy(relPath: string, content: string, reason: string): VaultConflictEntry {
    const isDiagram = relPath.toLowerCase().endsWith('.diagram.json');
    const ext = isDiagram ? '.diagram.json' : path.posix.extname(relPath);
    const stem = relPath.slice(0, relPath.length - ext.length);
    const stamp = formatConflictStamp();
    let conflictRel = `${stem}.conflict-${stamp}${ext}`;
    let counter = 1;
    while (fs.existsSync(path.resolve(this.vaultDir, conflictRel))) {
      conflictRel = `${stem}.conflict-${stamp}-${counter}${ext}`;
      counter += 1;
    }

    const { absPath } = this.resolveSafeVaultPath(conflictRel);
    this.writeAtomic(absPath, conflictRel, content);

    this.db
      .prepare(
        `INSERT INTO vault_conflicts (rel_path, conflict_copy_path, reason, created_at_ms)
         VALUES (?, ?, ?, ?)`,
      )
      .run(relPath, conflictRel, reason, Date.now());

    return {
      relPath,
      conflictCopyPath: conflictRel,
      reason,
    };
  }

  async importTtrpg(): Promise<number> {
    return this.runSerialized(() => this.importTtrpgInternal());
  }

  private importTtrpgInternal(): number {
    const sources = scanTtrpgDirectory(this.ttrpgDir);
    if (sources.length === 0) return 0;

    let importedCount = 0;
    for (const src of sources) {
      const { relPath, absPath } = this.resolveSafeVaultPath(src.vaultRelPath);
      const sourceHash = sha256Hex(src.content);

      const existing = this.db
        .prepare(`SELECT content_hash, is_deleted FROM vault_notes WHERE rel_path = ?`)
        .get(relPath) as { content_hash: string; is_deleted: number } | undefined;

      const diskExists = fs.existsSync(absPath);
      const diskContent = diskExists ? fs.readFileSync(absPath, 'utf8') : null;
      const diskHash = diskContent !== null ? sha256Hex(diskContent) : null;

      if (!existing && !diskExists) {
        const mtimeMs = this.writeAtomic(absPath, relPath, src.content);
        this.upsertNoteDbRecord(relPath, src.content, mtimeMs, {
          sourceOrigin: 'ttrpg',
          sourceExternalPath: src.externalAbsPath,
        });
        this.setSyncState(relPath, 'note', sourceHash, mtimeMs);
        importedCount += 1;
      } else if (existing && existing.is_deleted === 0 && existing.content_hash !== sourceHash) {
        const syncState = this.db
          .prepare(`SELECT last_synced_hash FROM vault_sync_state WHERE rel_path = ?`)
          .get(relPath) as { last_synced_hash: string } | undefined;

        if (!syncState || (existing.content_hash === syncState.last_synced_hash && (!diskHash || diskHash === syncState.last_synced_hash))) {
          const mtimeMs = this.writeAtomic(absPath, relPath, src.content);
          this.upsertNoteDbRecord(relPath, src.content, mtimeMs, {
            sourceOrigin: 'ttrpg',
            sourceExternalPath: src.externalAbsPath,
          });
          this.setSyncState(relPath, 'note', sourceHash, mtimeMs);
          importedCount += 1;
        }
      } else if (!existing && diskExists && diskContent !== null && diskHash !== null) {
        const stat = fs.statSync(absPath);
        this.upsertNoteDbRecord(relPath, diskContent, Math.trunc(stat.mtimeMs), {
          sourceOrigin: 'ttrpg',
          sourceExternalPath: src.externalAbsPath,
        });
        this.setSyncState(relPath, 'note', diskHash, Math.trunc(stat.mtimeMs));
        importedCount += 1;
      }
    }

    if (importedCount > 0) {
      this.resolveAllLinkTargets();
    }
    return importedCount;
  }

  async sync(options?: { importTtrpg?: boolean }): Promise<VaultSyncReport> {
    return this.runSerialized(() => this.syncInternal(options?.importTtrpg ?? false));
  }

  private syncInternal(shouldImportTtrpg: boolean): VaultSyncReport {
    const report: VaultSyncReport = {
      importedFromDisk: 0,
      exportedToDisk: 0,
      updatedFromDisk: 0,
      updatedToDisk: 0,
      deletedFromDb: 0,
      deletedFromDisk: 0,
      conflicts: [],
      ttrpgImported: 0,
      syncedAtMs: Date.now(),
    };

    if (shouldImportTtrpg) {
      report.ttrpgImported = this.importTtrpgInternal();
    }

    const diskFiles = this.walkDiskFiles();
    const noteRows = this.db.prepare(`SELECT * FROM vault_notes`).all() as unknown as NoteRow[];
    const canvasRows = this.db.prepare(`SELECT * FROM vault_canvases`).all() as unknown as CanvasRow[];
    const diagramRows = this.db.prepare(`SELECT * FROM vault_diagrams`).all() as unknown as DiagramRow[];
    const syncRows = this.db.prepare(`SELECT * FROM vault_sync_state`).all() as unknown as SyncStateRow[];

    const dbNotes = new Map<string, NoteRow>();
    for (const r of noteRows) dbNotes.set(r.rel_path, r);

    const dbCanvases = new Map<string, CanvasRow>();
    for (const r of canvasRows) dbCanvases.set(r.rel_path, r);

    const dbDiagrams = new Map<string, DiagramRow>();
    for (const r of diagramRows) dbDiagrams.set(r.rel_path, r);

    const syncStates = new Map<string, SyncStateRow>();
    for (const r of syncRows) syncStates.set(r.rel_path, r);

    const allPaths = new Set<string>([
      ...diskFiles.keys(),
      ...dbNotes.keys(),
      ...dbCanvases.keys(),
      ...dbDiagrams.keys(),
      ...syncStates.keys(),
    ]);

    for (const relPath of allPaths) {
      const disk = diskFiles.get(relPath);
      const lowerRel = relPath.toLowerCase();
      const isDiagram = lowerRel.endsWith('.diagram.json');
      const isCanvas = !isDiagram && lowerRel.endsWith('.canvas');
      const pathKind: 'note' | 'canvas' | 'diagram' = isDiagram
        ? 'diagram'
        : isCanvas
          ? 'canvas'
          : 'note';
      const dbNote = pathKind === 'note' ? dbNotes.get(relPath) : undefined;
      const dbCanvas = pathKind === 'canvas' ? dbCanvases.get(relPath) : undefined;
      const dbDiagram = pathKind === 'diagram' ? dbDiagrams.get(relPath) : undefined;
      const dbEntry = pathKind === 'diagram' ? dbDiagram : pathKind === 'canvas' ? dbCanvas : dbNote;
      const dbDeleted = dbEntry ? Boolean(dbEntry.is_deleted) : false;
      const dbContent =
        pathKind === 'diagram'
          ? dbDiagram?.raw_json
          : pathKind === 'canvas'
            ? dbCanvas?.raw_json
            : dbNote?.raw_markdown;
      const dbHash = dbEntry?.content_hash;
      const base = syncStates.get(relPath);

      const upsertFromDisk = (d: {
        kind: 'note' | 'canvas' | 'diagram';
        content: string;
        mtimeMs: number;
      }) => {
        if (d.kind === 'note') {
          this.upsertNoteDbRecord(relPath, d.content, d.mtimeMs);
        } else if (d.kind === 'canvas') {
          this.upsertCanvasDbRecord(relPath, d.content, d.mtimeMs);
        } else {
          this.upsertDiagramDbRecord(relPath, d.content, d.mtimeMs);
        }
      };

      if (disk && (!dbEntry || dbDeleted)) {
        if (base && dbDeleted && disk.hash === base.last_synced_hash) {
          // Deleted in DB since last sync, unchanged on disk -> remove from disk
          fs.rmSync(disk.absPath, { force: true });
          this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
          report.deletedFromDisk += 1;
        } else {
          // New on disk or modified on disk after DB delete -> import to DB
          upsertFromDisk(disk);
          this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
          report.importedFromDisk += 1;
        }
        continue;
      }

      if (!disk && dbEntry && !dbDeleted && dbContent !== undefined && dbHash !== undefined) {
        if (base && dbHash === base.last_synced_hash) {
          // Deleted on disk since last sync, unchanged in DB -> soft delete in DB
          if (pathKind === 'diagram') {
            this.db.prepare(`UPDATE vault_diagrams SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`).run(Date.now(), relPath);
          } else if (pathKind === 'canvas') {
            this.db.prepare(`UPDATE vault_canvases SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`).run(Date.now(), relPath);
          } else {
            this.db.prepare(`UPDATE vault_notes SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`).run(Date.now(), relPath);
          }
          this.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(relPath);
          this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
          report.deletedFromDb += 1;
        } else {
          // New in DB (or modified in DB while removed on disk) -> export to disk
          const { absPath } = this.resolveSafeVaultPath(relPath);
          const mtimeMs = this.writeAtomic(absPath, relPath, dbContent);
          this.setSyncState(relPath, pathKind, dbHash, mtimeMs);
          report.exportedToDisk += 1;
        }
        continue;
      }

      if (!disk && (!dbEntry || dbDeleted)) {
        if (base) {
          this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
        }
        continue;
      }

      if (disk && dbEntry && !dbDeleted && dbContent !== undefined && dbHash !== undefined) {
        const baseHash = base?.last_synced_hash;
        if (!baseHash) {
          if (disk.hash === dbHash) {
            this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
          } else {
            const conflict = this.writeConflictCopy(
              relPath,
              dbContent,
              'Divergent initial state between disk and database',
            );
            report.conflicts.push(conflict);
            upsertFromDisk(disk);
            this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
            report.updatedFromDisk += 1;
          }
          continue;
        }

        const diskChanged = disk.hash !== baseHash;
        const dbChanged = dbHash !== baseHash;

        if (!diskChanged && !dbChanged) {
          continue;
        }

        if (diskChanged && !dbChanged) {
          upsertFromDisk(disk);
          this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
          report.updatedFromDisk += 1;
        } else if (!diskChanged && dbChanged) {
          const mtimeMs = this.writeAtomic(disk.absPath, relPath, dbContent);
          this.setSyncState(relPath, disk.kind, dbHash, mtimeMs);
          report.updatedToDisk += 1;
        } else if (disk.hash === dbHash) {
          this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
        } else {
          // True 3-way conflict: both disk and DB changed differently since last_synced_hash
          const conflict = this.writeConflictCopy(
            relPath,
            dbContent,
            'Concurrent modification on both disk and database',
          );
          report.conflicts.push(conflict);
          upsertFromDisk(disk);
          this.setSyncState(relPath, disk.kind, disk.hash, disk.mtimeMs);
          report.updatedFromDisk += 1;
        }
      }
    }

    this.resolveAllLinkTargets();
    report.syncedAtMs = Date.now();
    return report;
  }

  listNotes(): VaultNoteSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, rel_path, title, tags_json, aliases_json, source_origin, updated_at_ms
         FROM vault_notes
         WHERE is_deleted = 0
         ORDER BY updated_at_ms DESC, rel_path ASC`,
      )
      .all() as unknown as Array<{
      id: number;
      rel_path: string;
      title: string;
      tags_json: string;
      aliases_json: string;
      source_origin: 'vault' | 'ttrpg';
      updated_at_ms: number;
    }>;

    return rows.map((r) => ({
      id: Number(r.id),
      relPath: r.rel_path,
      title: r.title,
      tags: JSON.parse(r.tags_json) as string[],
      aliases: JSON.parse(r.aliases_json) as string[],
      sourceOrigin: r.source_origin,
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  getNote(relPath: string): VaultNoteDto | null {
    const { relPath: normalized } = this.resolveSafeVaultPath(relPath, { requiredExt: '.md' });
    const row = this.db
      .prepare(`SELECT * FROM vault_notes WHERE rel_path = ? AND is_deleted = 0`)
      .get(normalized) as NoteRow | undefined;
    if (!row) return null;

    return {
      id: Number(row.id),
      relPath: row.rel_path,
      title: row.title,
      frontmatter: JSON.parse(row.frontmatter_json) as Record<string, unknown>,
      body: row.body,
      rawMarkdown: row.raw_markdown,
      tags: JSON.parse(row.tags_json) as string[],
      aliases: JSON.parse(row.aliases_json) as string[],
      contentHash: row.content_hash,
      diskMtimeMs: Number(row.disk_mtime_ms),
      sourceOrigin: row.source_origin,
      sourceExternalPath: row.source_external_path,
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  async upsertNote(
    relPathInput: string,
    rawMarkdown: string,
    options?: { writeToDisk?: boolean },
  ): Promise<VaultNoteDto> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.md' });
      const writeToDisk = options?.writeToDisk ?? true;
      let mtimeMs = Date.now();
      if (writeToDisk) {
        mtimeMs = this.writeAtomic(absPath, relPath, rawMarkdown);
      }
      const note = this.upsertNoteDbRecord(relPath, rawMarkdown, mtimeMs);
      if (writeToDisk) {
        this.setSyncState(relPath, 'note', note.contentHash, mtimeMs);
      }
      this.resolveAllLinkTargets();
      return note;
    });
  }

  async deleteNote(relPathInput: string): Promise<boolean> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.md' });
      const existing = this.db
        .prepare(`SELECT id FROM vault_notes WHERE rel_path = ? AND is_deleted = 0`)
        .get(relPath);
      if (!existing) return false;

      this.db
        .prepare(`UPDATE vault_notes SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`)
        .run(Date.now(), relPath);
      this.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(relPath);
      this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
      fs.rmSync(absPath, { force: true });
      return true;
    });
  }

  async upsertMarkerSection(
    relPathInput: string,
    markerName: string,
    newContent: string,
  ): Promise<VaultNoteDto> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.md' });
      const existingNote = this.getNote(relPath);
      const currentRaw =
        existingNote?.rawMarkdown ??
        (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : `# ${path.posix.basename(relPath, '.md')}\n`);
      const updatedRaw = upsertMarkerSectionInMarkdown(currentRaw, markerName, newContent);
      const mtimeMs = this.writeAtomic(absPath, relPath, updatedRaw);
      const note = this.upsertNoteDbRecord(relPath, updatedRaw, mtimeMs);
      this.setSyncState(relPath, 'note', note.contentHash, mtimeMs);
      this.resolveAllLinkTargets();
      return note;
    });
  }

  listCanvases(): VaultCanvasDto[] {
    const rows = this.db
      .prepare(`SELECT * FROM vault_canvases WHERE is_deleted = 0 ORDER BY updated_at_ms DESC, rel_path ASC`)
      .all() as unknown as CanvasRow[];

    return rows.map((row) => ({
      id: Number(row.id),
      relPath: row.rel_path,
      nodes: JSON.parse(row.nodes_json) as Record<string, unknown>[],
      edges: JSON.parse(row.edges_json) as Record<string, unknown>[],
      extra: JSON.parse(row.extra_json) as Record<string, unknown>,
      contentHash: row.content_hash,
      diskMtimeMs: Number(row.disk_mtime_ms),
      updatedAtMs: Number(row.updated_at_ms),
    }));
  }

  getCanvas(relPathInput: string): VaultCanvasDto | null {
    const { relPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.canvas' });
    const row = this.db
      .prepare(`SELECT * FROM vault_canvases WHERE rel_path = ? AND is_deleted = 0`)
      .get(relPath) as CanvasRow | undefined;
    if (!row) return null;

    return {
      id: Number(row.id),
      relPath: row.rel_path,
      nodes: JSON.parse(row.nodes_json) as Record<string, unknown>[],
      edges: JSON.parse(row.edges_json) as Record<string, unknown>[],
      extra: JSON.parse(row.extra_json) as Record<string, unknown>,
      contentHash: row.content_hash,
      diskMtimeMs: Number(row.disk_mtime_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  async upsertCanvas(
    relPathInput: string,
    doc: JsonCanvasDocument,
    options?: { writeToDisk?: boolean },
  ): Promise<VaultCanvasDto> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.canvas' });
      const rawJson = serializeCanvasDocument(doc);
      const writeToDisk = options?.writeToDisk ?? true;
      let mtimeMs = Date.now();
      if (writeToDisk) {
        mtimeMs = this.writeAtomic(absPath, relPath, rawJson);
      }
      const canvas = this.upsertCanvasDbRecord(relPath, rawJson, mtimeMs);
      if (writeToDisk) {
        this.setSyncState(relPath, 'canvas', canvas.contentHash, mtimeMs);
      }
      this.resolveAllLinkTargets();
      return canvas;
    });
  }

  async deleteCanvas(relPathInput: string): Promise<boolean> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.canvas' });
      const existing = this.db
        .prepare(`SELECT id FROM vault_canvases WHERE rel_path = ? AND is_deleted = 0`)
        .get(relPath);
      if (!existing) return false;

      this.db
        .prepare(`UPDATE vault_canvases SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`)
        .run(Date.now(), relPath);
      this.db.prepare(`DELETE FROM vault_links WHERE source_path = ?`).run(relPath);
      this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
      fs.rmSync(absPath, { force: true });
      return true;
    });
  }

  listDiagrams(): VaultDiagramSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, rel_path, title, doc_json, updated_at_ms
         FROM vault_diagrams
         WHERE is_deleted = 0
         ORDER BY updated_at_ms DESC, rel_path ASC`,
      )
      .all() as unknown as Array<{
      id: number;
      rel_path: string;
      title: string;
      doc_json: string;
      updated_at_ms: number;
    }>;

    return rows.map((row) => {
      let nodeCount = 0;
      let connectorCount = 0;
      try {
        const parsed = JSON.parse(row.doc_json) as { nodes?: unknown[]; connectors?: unknown[] };
        nodeCount = Array.isArray(parsed.nodes) ? parsed.nodes.length : 0;
        connectorCount = Array.isArray(parsed.connectors) ? parsed.connectors.length : 0;
      } catch {
        // ignore
      }
      return {
        id: Number(row.id),
        relPath: row.rel_path,
        title: row.title,
        nodeCount,
        connectorCount,
        updatedAtMs: Number(row.updated_at_ms),
      };
    });
  }

  getDiagram(relPathInput: string): VaultDiagramDto | null {
    const { relPath } = this.resolveSafeVaultPath(relPathInput, { requiredExt: '.diagram.json' });
    const row = this.db
      .prepare(`SELECT * FROM vault_diagrams WHERE rel_path = ? AND is_deleted = 0`)
      .get(relPath) as DiagramRow | undefined;
    if (!row) return null;

    let doc: AdstraticaDiagramDoc;
    try {
      const parsed = validateAndNormalizeDiagramDoc(JSON.parse(row.doc_json));
      doc = parsed.ok ? parsed.doc : createEmptyDiagramDoc({ title: row.title });
    } catch {
      doc = createEmptyDiagramDoc({ title: row.title });
    }

    return {
      id: Number(row.id),
      relPath: row.rel_path,
      title: row.title,
      doc,
      contentHash: row.content_hash,
      diskMtimeMs: Number(row.disk_mtime_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  async upsertDiagram(
    relPathInput: string,
    inputDoc: unknown,
    options?: { writeToDisk?: boolean },
  ): Promise<VaultDiagramDto> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, {
        requiredExt: '.diagram.json',
      });
      const validated = validateAndNormalizeDiagramDoc(inputDoc);
      if (!validated.ok) {
        throw new VaultValidationError(validated.error);
      }
      const rawJson = serializeDiagramDoc(validated.doc);
      const writeToDisk = options?.writeToDisk ?? true;
      let mtimeMs = Date.now();
      if (writeToDisk) {
        mtimeMs = this.writeAtomic(absPath, relPath, rawJson);
      }
      const diagram = this.upsertDiagramDbRecord(relPath, rawJson, mtimeMs);
      if (writeToDisk) {
        this.setSyncState(relPath, 'diagram', diagram.contentHash, mtimeMs);
      }
      return diagram;
    });
  }

  async deleteDiagram(relPathInput: string): Promise<boolean> {
    return this.runSerialized(() => {
      const { relPath, absPath } = this.resolveSafeVaultPath(relPathInput, {
        requiredExt: '.diagram.json',
      });
      const existing = this.db
        .prepare(`SELECT id FROM vault_diagrams WHERE rel_path = ? AND is_deleted = 0`)
        .get(relPath);
      if (!existing) return false;

      this.db
        .prepare(`UPDATE vault_diagrams SET is_deleted = 1, updated_at_ms = ? WHERE rel_path = ?`)
        .run(Date.now(), relPath);
      this.db.prepare(`DELETE FROM vault_sync_state WHERE rel_path = ?`).run(relPath);
      fs.rmSync(absPath, { force: true });
      return true;
    });
  }

  searchNotes(query: string, limit = 25): VaultSearchResult[] {
    const terms = query
      .trim()
      .split(/\s+/)
      .map((t) => t.replace(/"/g, '').trim())
      .filter(Boolean);
    if (terms.length === 0) return [];

    const matchExpr = terms.map((t) => `"${t}"*`).join(' ');
    const rows = this.db
      .prepare(
        `SELECT vn.rel_path, vn.title, vn.tags_json,
                snippet(vault_notes_fts, 2, '<mark>', '</mark>', '...', 24) AS snippet,
                bm25(vault_notes_fts) AS rank
         FROM vault_notes_fts
         JOIN vault_notes vn ON vn.id = vault_notes_fts.rowid
         WHERE vault_notes_fts MATCH ? AND vn.is_deleted = 0
         ORDER BY rank ASC
         LIMIT ?`,
      )
      .all(matchExpr, limit) as unknown as Array<{
      rel_path: string;
      title: string;
      tags_json: string;
      snippet: string;
      rank: number;
    }>;

    return rows.map((r) => ({
      relPath: r.rel_path,
      title: r.title,
      snippet: r.snippet,
      rank: Number(r.rank),
      tags: JSON.parse(r.tags_json) as string[],
    }));
  }

  listLinks(): VaultLinkEdge[] {
    const rows = this.db
      .prepare(
        `SELECT source_path, target_raw, target_path, link_type, alias_text
         FROM vault_links
         ORDER BY source_path ASC, id ASC`,
      )
      .all() as unknown as Array<{
      source_path: string;
      target_raw: string;
      target_path: string | null;
      link_type: 'wikilink' | 'embed' | 'canvas_file';
      alias_text: string | null;
    }>;

    return rows.map((r) => ({
      sourcePath: r.source_path,
      targetRaw: r.target_raw,
      targetPath: r.target_path,
      linkType: r.link_type,
      aliasText: r.alias_text,
    }));
  }

  startWatcher(): void {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.vaultDir, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const rel = filename.split(path.sep).join('/');
        if (rel.includes('.tmp-') || rel.split('/').some((seg) => seg.startsWith('.'))) return;

        const absPath = path.resolve(this.vaultDir, rel);
        const pending = this.pendingDiskHashes.get(rel);
        if (pending) {
          if (pending.expiresAtMs > Date.now() && fs.existsSync(absPath)) {
            try {
              const diskHash = sha256Hex(fs.readFileSync(absPath, 'utf8'));
              if (diskHash === pending.hash) {
                return;
              }
            } catch {
              // Fall through to sync if file vanished mid-read
            }
          }
          this.pendingDiskHashes.delete(rel);
        }

        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          void this.sync({ importTtrpg: false });
        }, 150);
      });
    } catch {
      // Some filesystems do not support recursive fs.watch; manual/periodic sync still works
    }
  }

  stopWatcher(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }
}
