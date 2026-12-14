import crypto from 'node:crypto';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CopilotEntity,
  CopilotEntityDedupeInput,
  CopilotEntityDedupeMatch,
} from '@adstratica/shared';
import { VaultPathError, type VaultService } from '../../vault/syncService.js';
import { MindspaceService } from '../mindspace/service.js';

export function normalizeEntityKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

interface VaultNoteLookupRow {
  id: number;
  rel_path: string;
  title: string;
  aliases_json: string;
}

export function dedupeEntitiesAgainstVault(
  db: DatabaseSync,
  candidates: CopilotEntityDedupeInput[],
): CopilotEntityDedupeMatch[] {
  const rows = db
    .prepare(
      `SELECT id, rel_path, title, aliases_json FROM vault_notes WHERE is_deleted = 0`,
    )
    .all() as unknown as VaultNoteLookupRow[];

  const index = new Map<string, { id: number; relPath: string; title: string }>();

  for (const row of rows) {
    const info = {
      id: Number(row.id),
      relPath: row.rel_path,
      title: row.title,
    };
    const keys: string[] = [row.title, path.posix.basename(row.rel_path, '.md')];
    try {
      const aliases = JSON.parse(row.aliases_json);
      if (Array.isArray(aliases)) {
        for (const a of aliases) {
          if (typeof a === 'string') keys.push(a);
        }
      }
    } catch {
      // ignore malformed aliases_json
    }
    for (const k of keys) {
      const norm = normalizeEntityKey(k);
      if (norm && !index.has(norm)) {
        index.set(norm, info);
      }
    }
  }

  return candidates.map((cand) => {
    const namesToCheck = [cand.name, ...(cand.aliases ?? [])];
    let hit: { id: number; relPath: string; title: string } | undefined;
    for (const n of namesToCheck) {
      const norm = normalizeEntityKey(n);
      if (norm && index.has(norm)) {
        hit = index.get(norm);
        break;
      }
    }
    return {
      name: cand.name,
      type: cand.type ?? cand.entityType ?? 'Concept',
      duplicate: Boolean(hit),
      matchedPath: hit?.relPath ?? null,
      existingNoteId: hit ? hit.id : null,
      matchedTitle: hit?.title ?? null,
    };
  });
}

function slugifyEntityFilename(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return clean || 'Entity';
}

export async function createMindspaceNodeForEntity(
  db: DatabaseSync,
  vaultService: VaultService,
  opts: {
    sessionId: string;
    entityId?: string;
    name: string;
    entityType: string;
    summary: string;
    aliases: string[];
    layerId?: string | null;
    explicitNotePath?: string;
  },
): Promise<{
  created: boolean;
  notePath: string;
  node: Record<string, unknown>;
  entity: CopilotEntity;
}> {
  const mindspace = new MindspaceService(db, vaultService);
  const matches = dedupeEntitiesAgainstVault(db, [
    { name: opts.name, type: opts.entityType, aliases: opts.aliases },
  ]);
  const match = matches[0];

  let targetLayerId = opts.layerId?.trim() || '';
  if (!targetLayerId) {
    const def = await mindspace.ensureDefaultLayer();
    targetLayerId = def.id;
  } else if (!mindspace.getLayer(targetLayerId)) {
    const def = await mindspace.ensureDefaultLayer();
    targetLayerId = def.id;
  }

  let created = false;
  let notePath: string;
  let node: Record<string, unknown>;

  if (match?.duplicate && match.matchedPath) {
    notePath = match.matchedPath;
    const existingNodes = mindspace.listNodes(targetLayerId);
    const existingOnLayer = existingNodes.find((n) => n.file === notePath);
    if (existingOnLayer) {
      node = existingOnLayer as unknown as Record<string, unknown>;
    } else {
      const vaultNote = vaultService.getNote(notePath);
      const createdNode = await mindspace.createNode({
        layerId: targetLayerId,
        type: 'file',
        file: notePath,
        text: vaultNote?.rawMarkdown ?? `# ${opts.name}\n\n${opts.summary}\n`,
        label: opts.name,
        displayMode: 'inline',
      });
      node = createdNode as unknown as Record<string, unknown>;
    }
  } else {
    created = true;
    const rawExplicit = opts.explicitNotePath?.trim() ?? '';
    if (
      rawExplicit &&
      (rawExplicit.startsWith('/') || rawExplicit.startsWith('\\') || /^[a-zA-Z]:/.test(rawExplicit))
    ) {
      throw new VaultPathError(`Absolute vault path denied: ${opts.explicitNotePath}`);
    }
    notePath = rawExplicit || `entities/${slugifyEntityFilename(opts.name)}.md`;
    if (!notePath.endsWith('.md')) {
      notePath = `${notePath}.md`;
    }
    const aliasYaml =
      opts.aliases.length > 0
        ? `aliases:\n${opts.aliases.map((a) => `  - ${JSON.stringify(a)}`).join('\n')}\n`
        : '';
    const content =
      `---\ntitle: ${JSON.stringify(opts.name)}\ntype: ${JSON.stringify(opts.entityType)}\n${aliasYaml}tags:\n  - copilot\n  - ${slugifyEntityFilename(opts.entityType).toLowerCase()}\n---\n\n` +
      `# ${opts.name}\n\n` +
      `${opts.summary || `Detected ${opts.entityType} from Live Audio Copilot.`}\n\n` +
      `Linked reference: [[${opts.name}]]\n`;

    const res = await mindspace.createVaultMindspaceNote({
      path: notePath,
      title: opts.name,
      content,
      layerId: targetLayerId,
      displayMode: 'inline',
    });
    notePath = res.vaultNote.relPath;
    node = res.node as unknown as Record<string, unknown>;
  }

  const nodeId = String(node.id);
  const now = Date.now();
  let entityRow:
    | {
        id: string;
        session_id: string;
        name: string;
        aliases_json: string;
        entity_type: string;
        summary: string;
        linked_note_path: string | null;
        linked_node_id: string | null;
        created_at_ms: number;
      }
    | undefined;

  if (opts.entityId && opts.entityId !== 'new') {
    entityRow = db
      .prepare(`SELECT * FROM copilot_entities WHERE id = ? AND session_id = ?`)
      .get(opts.entityId, opts.sessionId) as typeof entityRow;
  }

  const resolvedEntityId =
    entityRow?.id ??
    (opts.entityId && opts.entityId !== 'new'
      ? opts.entityId
      : `ent_${crypto.randomUUID().slice(0, 12)}`);

  if (entityRow) {
    db.prepare(
      `UPDATE copilot_entities SET linked_note_path = ?, linked_node_id = ? WHERE id = ? AND session_id = ?`,
    ).run(notePath, nodeId, resolvedEntityId, opts.sessionId);
  } else {
    db.prepare(
      `INSERT INTO copilot_entities (id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      resolvedEntityId,
      opts.sessionId,
      opts.name,
      JSON.stringify(opts.aliases),
      opts.entityType,
      opts.summary,
      notePath,
      nodeId,
      now,
    );
  }

  const entity: CopilotEntity = {
    id: resolvedEntityId,
    sessionId: opts.sessionId,
    name: opts.name,
    aliases: opts.aliases,
    type: opts.entityType,
    entityType: opts.entityType,
    summary: opts.summary,
    matchedPath: notePath,
    existingNoteId: match?.existingNoteId ?? null,
    linkedNotePath: notePath,
    linkedNodeId: nodeId,
    duplicate: Boolean(match?.duplicate),
    createdAtMs: entityRow ? Number(entityRow.created_at_ms) : now,
  };

  return { created, notePath, node, entity };
}
