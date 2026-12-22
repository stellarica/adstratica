import type { DatabaseSync } from 'node:sqlite';
import type { CopilotContextCollectResponse } from '@adstratica/shared';
import type { VaultService } from '../../vault/syncService.js';

export interface CollectContextOptions {
  contextFolder?: string;
  contextPaths?: string[];
  contextNotePaths?: string[];
  contextNoteIds?: string[];
  contextLayerIds?: string[];
  includeTtrpgContext?: boolean;
  maxChars?: number;
}

export function collectCopilotContext(
  db: DatabaseSync,
  vaultService: VaultService,
  opts: CollectContextOptions,
): CopilotContextCollectResponse {
  const maxChars = Math.max(1, Math.min(200_000, Number(opts.maxChars ?? 24000) || 24000));
  const seenPaths = new Set<string>();
  const sections: string[] = [];
  const referencedPaths: string[] = [];

  const appendNoteByPath = (relPath: string) => {
    const clean = relPath.trim();
    if (!clean || seenPaths.has(clean)) return;
    try {
      const note = vaultService.getNote(clean);
      if (!note) return;
      seenPaths.add(note.relPath);
      referencedPaths.push(note.relPath);
      sections.push(`## ${note.relPath}\n${note.rawMarkdown.trim()}`);
    } catch {
      // Ignore invalid or missing vault paths
    }
  };

  for (const p of [...(opts.contextPaths ?? []), ...(opts.contextNotePaths ?? [])]) {
    if (typeof p === 'string') appendNoteByPath(p);
  }

  const rawFolder = typeof opts.contextFolder === 'string' ? opts.contextFolder.trim() : '';
  if (rawFolder && !rawFolder.startsWith('/') && !rawFolder.startsWith('\\') && !rawFolder.includes('..')) {
    const cleanFolder = rawFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (cleanFolder) {
      const folderRows = db
        .prepare(
          `SELECT rel_path FROM vault_notes
           WHERE is_deleted = 0
             AND (rel_path LIKE ? OR rel_path = ?)
           ORDER BY rel_path ASC`,
        )
        .all(`${cleanFolder}/%`, `${cleanFolder}.md`) as unknown as Array<{ rel_path: string }>;
      for (const row of folderRows) {
        appendNoteByPath(row.rel_path);
      }
    }
  }

  const nodeStmt = db.prepare(
    `SELECT id, label, text, file_rel_path FROM mindspace_nodes WHERE id = ?`,
  );
  for (const nodeId of opts.contextNoteIds ?? []) {
    if (typeof nodeId !== 'string' || !nodeId.trim()) continue;
    const row = nodeStmt.get(nodeId.trim()) as
      | { id: string; label: string | null; text: string; file_rel_path: string | null }
      | undefined;
    if (!row) continue;
    if (row.file_rel_path) {
      appendNoteByPath(row.file_rel_path);
    } else if (row.text.trim()) {
      const refKey = `mindspace:node:${row.id}`;
      if (!seenPaths.has(refKey)) {
        seenPaths.add(refKey);
        referencedPaths.push(refKey);
        sections.push(`## ${row.label || row.id}\n${row.text.trim()}`);
      }
    }
  }

  const layerNodesStmt = db.prepare(
    `SELECT id, label, text, file_rel_path FROM mindspace_nodes WHERE layer_id = ? ORDER BY z_index ASC, created_at_ms ASC`,
  );
  for (const layerId of opts.contextLayerIds ?? []) {
    if (typeof layerId !== 'string' || !layerId.trim()) continue;
    const rows = layerNodesStmt.all(layerId.trim()) as unknown as Array<{
      id: string;
      label: string | null;
      text: string;
      file_rel_path: string | null;
    }>;
    for (const row of rows) {
      if (row.file_rel_path) {
        appendNoteByPath(row.file_rel_path);
      } else if (row.text.trim()) {
        const refKey = `mindspace:node:${row.id}`;
        if (!seenPaths.has(refKey)) {
          seenPaths.add(refKey);
          referencedPaths.push(refKey);
          sections.push(`## ${row.label || row.id}\n${row.text.trim()}`);
        }
      }
    }
  }

  const hasExplicitSelection =
    Boolean(rawFolder) ||
    (opts.contextPaths?.length ?? 0) > 0 ||
    (opts.contextNotePaths?.length ?? 0) > 0 ||
    (opts.contextNoteIds?.length ?? 0) > 0 ||
    (opts.contextLayerIds?.length ?? 0) > 0;

  const includeTtrpg = opts.includeTtrpgContext ?? !hasExplicitSelection;
  if (includeTtrpg) {
    const ttrpgRows = db
      .prepare(
        `SELECT rel_path FROM vault_notes
         WHERE is_deleted = 0
           AND (rel_path = 'ttrpg/campaign-context.md' OR rel_path LIKE 'ttrpg/context/%')
         ORDER BY rel_path ASC`,
      )
      .all() as unknown as Array<{ rel_path: string }>;
    for (const row of ttrpgRows) {
      appendNoteByPath(row.rel_path);
    }
  }

  let combined = sections.join('\n\n');
  let truncated = false;
  if (combined.length > maxChars) {
    truncated = true;
    const suffix = '\n\n[... truncated ...]';
    if (maxChars > suffix.length + 10) {
      combined = combined.slice(0, maxChars - suffix.length) + suffix;
    } else {
      combined = combined.slice(0, maxChars);
    }
  }

  return {
    contextText: combined,
    text: combined,
    totalChars: combined.length,
    truncated,
    referencedPaths,
  };
}
