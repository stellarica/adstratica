import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import {
  REL_RELATIONSHIP_TYPES,
  type DiscordCopilotMode,
  type DiscordNormalizedMessage,
  type DiscordProfileDiff,
  type DiscordProfileProposal,
  type DiscordScanJobSummary,
  type RelEntity,
  type RelRelationshipType,
  type RelSystemMember,
} from '@adstratica/shared';
import type { VaultService } from '../../vault/syncService.js';
import { collectCopilotContext } from '../copilot/contextCollector.js';
import { dedupeEntitiesAgainstVault } from '../copilot/entityDedupe.js';
import { writeCopilotMarkerSection } from '../copilot/markerWriter.js';
import { MindspaceService } from '../mindspace/service.js';
import { RelationshipsService } from '../relationships/service.js';

const execFileAsync = promisify(execFile);

const DEFAULT_AGY_MODEL = 'gemini-4-hydrogen-medium';
const VALID_REL_TYPE_SET = new Set<string>(REL_RELATIONSHIP_TYPES);

export class DiscordAgyError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'DiscordAgyError';
    this.statusCode = statusCode;
  }
}

const NOTES_AND_ENTITIES_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    notes: { type: 'string' },
    summary: { type: 'string' },
    cues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string' },
          title: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['text'],
      },
    },
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['name', 'type'],
      },
    },
  },
  required: ['notes', 'entities'],
});

const PROFILE_EDIT_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    summary: { type: 'string' },
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          targetEntityId: { type: ['string', 'null'] },
          targetEntityName: { type: 'string' },
          targetMemberId: { type: ['string', 'null'] },
          discordUserId: { type: ['string', 'null'] },
          discordUsername: { type: ['string', 'null'] },
          confidence: { type: 'number' },
          rationale: { type: 'string' },
          sourceMessageIds: { type: 'array', items: { type: 'string' } },
          diff: {
            type: 'object',
            properties: {
              pronouns: { type: ['string', 'null'] },
              description: { type: ['string', 'null'] },
              notesAppend: { type: ['string', 'null'] },
              facts: { type: 'array', items: { type: 'string' } },
              aliases: { type: 'array', items: { type: 'string' } },
              groupLinks: { type: 'array', items: { type: 'string' } },
              relationshipHints: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    targetName: { type: 'string' },
                    relationshipType: { type: 'string' },
                    notes: { type: 'string' },
                  },
                  required: ['targetName'],
                },
              },
            },
          },
        },
        required: ['targetEntityName', 'diff'],
      },
    },
  },
  required: ['proposals'],
});

/**
 * Resolves the local /home/prime/.local/bin/agy CLI binary.
 * Strictly prohibits paid Gemini API keys — all analysis runs through agy CLI.
 */
export function resolveAgyBinary(db: DatabaseSync): string {
  const row = db
    .prepare(`SELECT agy_bin FROM copilot_config WHERE id = 1`)
    .get() as { agy_bin: string | null } | undefined;

  const candidates = [
    row?.agy_bin?.trim(),
    process.env.ADSTRATICA_AGY_BIN?.trim(),
    '/home/prime/.local/bin/agy',
    path.join(os.homedir(), '.local', 'bin', 'agy'),
  ].filter((c): c is string => Boolean(c));

  for (const binPath of candidates) {
    try {
      const st = fs.statSync(binPath);
      if (st.isFile()) {
        fs.accessSync(binPath, fs.constants.X_OK);
        return binPath;
      }
    } catch {
      // try next candidate
    }
  }

  throw new DiscordAgyError(
    503,
    `Agy CLI not found or not executable (checked ${candidates.join(', ')})`,
  );
}

export async function invokeAgyJson(
  db: DatabaseSync,
  prompt: string,
  opts: { model?: string; jsonSchema?: string; timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const agyBin = resolveAgyBinary(db);
  const model = opts.model || DEFAULT_AGY_MODEL;
  const args = [
    '--model',
    model,
    '--output-format',
    'json',
    '--disable-slash-commands',
    ...(opts.jsonSchema ? ['--json-schema', opts.jsonSchema] : []),
    '-p',
    prompt,
  ];

  let stdout: string;
  try {
    const res = await execFileAsync(agyBin, args, {
      timeout: opts.timeoutMs ?? 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (err) {
    throw new DiscordAgyError(
      502,
      `Agy CLI failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const start = stdout.indexOf('{');
  if (start === -1) {
    throw new DiscordAgyError(502, 'Agy CLI returned non-JSON output');
  }

  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout.slice(start));
  } catch (err) {
    throw new DiscordAgyError(
      502,
      `Agy CLI returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new DiscordAgyError(502, 'Agy CLI JSON output must be an object');
  }

  const envObj = envelope as Record<string, unknown>;
  const payload =
    envObj.structured_output !== undefined && envObj.structured_output !== null
      ? envObj.structured_output
      : (envObj.response ?? envObj);

  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }

  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(trimmed);
    const candidate = fenced ? fenced[1] : trimmed;
    const objStart = candidate.indexOf('{');
    if (objStart !== -1) {
      try {
        const parsed = JSON.parse(candidate.slice(objStart));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // fallback below
      }
    }
    return { notes: trimmed, entities: [], cues: [], proposals: [] };
  }

  return {};
}

function formatMessagesForPrompt(messages: DiscordNormalizedMessage[]): string {
  return messages
    .map((m) => {
      const ts = new Date(m.timestampMs).toISOString();
      const loc = m.isDm
        ? `DM:${m.channelName || m.channelId}`
        : `${m.guildName || m.guildId || 'Server'}/#${m.channelName || m.channelId}${m.threadName ? `/${m.threadName}` : ''}`;
      const authorLabel =
        m.authorNickname || m.authorDisplayName
          ? `${m.authorNickname || m.authorDisplayName} (@${m.authorUsername}, id:${m.authorId})`
          : `@${m.authorUsername} (id:${m.authorId})`;
      const extras: string[] = [];
      if (m.attachments?.length) {
        extras.push(`attachments:[${m.attachments.map((a) => a.filename).join(', ')}]`);
      }
      if (m.reactions?.length) {
        extras.push(
          `reactions:[${m.reactions.map((r) => `${r.emoji}x${r.count}`).join(', ')}]`,
        );
      }
      if (m.mentions?.length) {
        extras.push(
          `mentions:[${m.mentions.map((u) => u.username || u.displayName || u.id).join(', ')}]`,
        );
      }
      if (m.replyToMessageId) {
        extras.push(`replyTo:${m.replyToMessageId}`);
      }
      const extraStr = extras.length > 0 ? ` {${extras.join('; ')}}` : '';
      return `[${ts}] [${loc}] [msg:${m.messageId}] ${authorLabel}: ${m.content}${extraStr}`;
    })
    .join('\n');
}

function slugifyFilename(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s_-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return clean || 'Note';
}

async function upsertKnowledgeEntity(
  db: DatabaseSync,
  vaultService: VaultService,
  opts: {
    name: string;
    entityType: string;
    summary: string;
    aliases: string[];
    layerId?: string | null;
    extraTags?: string[];
  },
): Promise<{ name: string; notePath: string; nodeId: string; created: boolean }> {
  const mindspace = new MindspaceService(db, vaultService);
  const matches = dedupeEntitiesAgainstVault(db, [
    { name: opts.name, type: opts.entityType, aliases: opts.aliases },
  ]);
  const match = matches[0];

  let targetLayerId = opts.layerId?.trim() || '';
  if (!targetLayerId || !mindspace.getLayer(targetLayerId)) {
    const def = await mindspace.ensureDefaultLayer();
    targetLayerId = def.id;
  }

  if (match?.duplicate && match.matchedPath) {
    const notePath = match.matchedPath;
    const existingNodes = mindspace.listNodes(targetLayerId);
    const existingOnLayer = existingNodes.find((n) => n.file === notePath);
    if (existingOnLayer) {
      return { name: opts.name, notePath, nodeId: existingOnLayer.id, created: false };
    }
    const vaultNote = vaultService.getNote(notePath);
    const node = await mindspace.createNode({
      layerId: targetLayerId,
      type: 'file',
      file: notePath,
      text: vaultNote?.rawMarkdown ?? `# ${opts.name}\n\n${opts.summary}\n`,
      label: opts.name,
      displayMode: 'inline',
    });
    return { name: opts.name, notePath, nodeId: node.id, created: false };
  }

  const notePath = `knowledge/${slugifyFilename(opts.name)}.md`;
  const aliasYaml =
    opts.aliases.length > 0
      ? `aliases:\n${opts.aliases.map((a) => `  - ${JSON.stringify(a)}`).join('\n')}\n`
      : '';
  const tags = Array.from(
    new Set([
      'discord',
      'copilot',
      slugifyFilename(opts.entityType).toLowerCase(),
      ...(opts.extraTags ?? []),
    ]),
  );
  const content =
    `---\ntitle: ${JSON.stringify(opts.name)}\ntype: ${JSON.stringify(opts.entityType)}\n${aliasYaml}tags:\n${tags.map((t) => `  - ${t}`).join('\n')}\n---\n\n` +
    `# ${opts.name}\n\n` +
    `${opts.summary || `Extracted ${opts.entityType} from Discord Copilot ingestion.`}\n\n` +
    `Linked reference: [[${opts.name}]]\n`;

  const created = await mindspace.createVaultMindspaceNote({
    path: notePath,
    title: opts.name,
    content,
    layerId: targetLayerId,
    displayMode: 'inline',
  });
  return {
    name: opts.name,
    notePath: created.vaultNote.relPath,
    nodeId: created.node.id,
    created: true,
  };
}

interface CustomProfileRow {
  id: string;
  name: string;
  prompt_instructions: string;
  output_sections_json: string;
  entity_types_json: string;
  note_template: string;
  default_model: string;
}

function loadCopilotProfile(db: DatabaseSync, profileId?: string | null): CustomProfileRow | null {
  if (!profileId) return null;
  return (
    (db
      .prepare(`SELECT * FROM copilot_profiles WHERE id = ?`)
      .get(profileId) as CustomProfileRow | undefined) ?? null
  );
}

function normalizeExtractedEntities(
  raw: unknown,
): Array<{ name: string; type: string; aliases: string[]; summary: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ name: string; type: string; aliases: string[]; summary: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name ?? '').trim();
    if (!name) continue;
    const type = String(obj.type ?? obj.entityType ?? 'Concept').trim() || 'Concept';
    const aliases = Array.isArray(obj.aliases)
      ? obj.aliases.map((a) => String(a).trim()).filter(Boolean)
      : [];
    const summary = String(obj.summary ?? '').trim();
    out.push({ name, type, aliases, summary });
  }
  return out;
}

function normalizeProfileDiff(raw: unknown): DiscordProfileDiff {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const diff: DiscordProfileDiff = {};
  if (typeof obj.pronouns === 'string' && obj.pronouns.trim()) {
    diff.pronouns = obj.pronouns.trim();
  }
  if (typeof obj.description === 'string' && obj.description.trim()) {
    diff.description = obj.description.trim();
  }
  if (typeof obj.notesAppend === 'string' && obj.notesAppend.trim()) {
    diff.notesAppend = obj.notesAppend.trim();
  }
  if (Array.isArray(obj.facts)) {
    const facts = obj.facts.map((f) => String(f).trim()).filter(Boolean);
    if (facts.length > 0) diff.facts = facts;
  }
  if (Array.isArray(obj.aliases)) {
    const aliases = obj.aliases.map((a) => String(a).trim()).filter(Boolean);
    if (aliases.length > 0) diff.aliases = aliases;
  }
  if (Array.isArray(obj.groupLinks)) {
    const groupLinks = obj.groupLinks.map((g) => String(g).trim()).filter(Boolean);
    if (groupLinks.length > 0) diff.groupLinks = groupLinks;
  }
  if (Array.isArray(obj.relationshipHints)) {
    const hints: NonNullable<DiscordProfileDiff['relationshipHints']> = [];
    for (const h of obj.relationshipHints) {
      if (!h || typeof h !== 'object') continue;
      const ho = h as Record<string, unknown>;
      const targetName = String(ho.targetName ?? '').trim();
      if (!targetName) continue;
      hints.push({
        targetName,
        relationshipType: ho.relationshipType ? String(ho.relationshipType).trim() : undefined,
        notes: ho.notes ? String(ho.notes).trim() : undefined,
      });
    }
    if (hints.length > 0) diff.relationshipHints = hints;
  }
  return diff;
}

function hasAnyDiffContent(diff: DiscordProfileDiff): boolean {
  return Boolean(
    diff.pronouns ||
      diff.description ||
      diff.notesAppend ||
      (diff.facts && diff.facts.length > 0) ||
      (diff.aliases && diff.aliases.length > 0) ||
      (diff.groupLinks && diff.groupLinks.length > 0) ||
      (diff.relationshipHints && diff.relationshipHints.length > 0),
  );
}

/**
 * Matches a Discord user/name against existing Relationships entities using
 * metadata.discordUserId, metadata.discordUsername, metadata.aliases, or exact/case-insensitive name.
 */
export function matchRelationshipEntity(
  entities: RelEntity[],
  opts: { targetEntityId?: string | null; discordUserId?: string | null; discordUsername?: string | null; name?: string | null },
): RelEntity | null {
  if (opts.targetEntityId) {
    const byId = entities.find((e) => e.id === opts.targetEntityId);
    if (byId) return byId;
  }
  if (opts.discordUserId) {
    const byDiscordId = entities.find(
      (e) => String(e.metadata?.discordUserId ?? '') === opts.discordUserId,
    );
    if (byDiscordId) return byDiscordId;
  }
  const needles = [opts.discordUsername, opts.name]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().toLowerCase());

  for (const needle of needles) {
    const hit = entities.find((e) => {
      if (e.name.toLowerCase() === needle) return true;
      if (String(e.metadata?.discordUsername ?? '').toLowerCase() === needle) return true;
      const aliases = Array.isArray(e.metadata?.aliases) ? e.metadata.aliases : [];
      return aliases.some((a) => String(a).toLowerCase() === needle);
    });
    if (hit) return hit;
  }
  return null;
}

/**
 * Matches a Discord user/name against existing Relationships system members using
 * id, metadata.discordUserId, metadata.discordUsername, metadata.aliases, or exact/case-insensitive name.
 */
export function matchRelationshipMember(
  members: RelSystemMember[],
  opts: {
    targetMemberId?: string | null;
    discordUserId?: string | null;
    discordUsername?: string | null;
    name?: string | null;
  },
): RelSystemMember | null {
  if (opts.targetMemberId) {
    const byId = members.find((m) => m.id === opts.targetMemberId);
    if (byId) return byId;
  }
  if (opts.discordUserId) {
    const byDiscordId = members.find(
      (m) => String(m.metadata?.discordUserId ?? '') === opts.discordUserId,
    );
    if (byDiscordId) return byDiscordId;
  }
  const needles = [opts.discordUsername, opts.name]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().toLowerCase());

  for (const needle of needles) {
    const hit = members.find((m) => {
      if (m.name.toLowerCase() === needle) return true;
      if (String(m.metadata?.discordUsername ?? '').toLowerCase() === needle) return true;
      const aliases = Array.isArray(m.metadata?.aliases) ? m.metadata.aliases : [];
      return aliases.some((a) => String(a).toLowerCase() === needle);
    });
    if (hit) return hit;
  }
  return null;
}

/**
 * Clean adapter applying an approved DiscordProfileProposal diff onto the Relationships module.
 */
export async function applyProfileProposalToRelationships(
  db: DatabaseSync,
  vaultService: VaultService,
  proposal: DiscordProfileProposal,
): Promise<{ entity: RelEntity; member: RelSystemMember | null; createdEntity: boolean }> {
  const relService = new RelationshipsService(db, vaultService);
  const existingEntities = relService.listEntities();
  const targetMember = proposal.targetMemberId
    ? relService.getMember(proposal.targetMemberId)
    : null;

  let entity: RelEntity | null = null;
  if (targetMember) {
    entity =
      (proposal.targetEntityId ? relService.getEntity(proposal.targetEntityId) : null) ??
      relService.getEntity(targetMember.systemEntityId);
  }
  if (!entity) {
    entity = matchRelationshipEntity(existingEntities, {
      targetEntityId: proposal.targetEntityId,
      discordUserId: proposal.discordUserId,
      discordUsername: proposal.discordUsername,
      name: proposal.targetEntityName,
    });
  }

  const diff = proposal.diff;
  const noteLines: string[] = [];
  if (diff.notesAppend) {
    noteLines.push(diff.notesAppend.trim());
  }
  if (diff.facts && diff.facts.length > 0) {
    noteLines.push(...diff.facts.map((f) => `- ${f}`));
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const appendedSection =
    noteLines.length > 0 ? `[Discord Copilot ${stamp}]\n${noteLines.join('\n')}` : '';

  let createdEntity = false;
  let updatedMember: RelSystemMember | null = null;

  if (targetMember && entity) {
    const mergedNotes = appendedSection
      ? targetMember.notes?.trim()
        ? `${targetMember.notes.trim()}\n\n${appendedSection}`
        : appendedSection
      : targetMember.notes;

    const existingAliases = Array.isArray(targetMember.metadata?.aliases)
      ? targetMember.metadata.aliases.map(String)
      : [];
    const mergedAliases = Array.from(new Set([...existingAliases, ...(diff.aliases ?? [])]));
    const existingFacts = Array.isArray(targetMember.metadata?.discordFacts)
      ? targetMember.metadata.discordFacts.map(String)
      : [];
    const mergedFacts = Array.from(new Set([...existingFacts, ...(diff.facts ?? [])]));

    const mergedMetadata: Record<string, unknown> = {
      ...targetMember.metadata,
      ...(proposal.discordUserId ? { discordUserId: proposal.discordUserId } : {}),
      ...(proposal.discordUsername ? { discordUsername: proposal.discordUsername } : {}),
      ...(mergedAliases.length > 0 ? { aliases: mergedAliases } : {}),
      ...(mergedFacts.length > 0 ? { discordFacts: mergedFacts } : {}),
    };

    updatedMember = relService.updateMember(targetMember.id, {
      pronouns: diff.pronouns ?? targetMember.pronouns,
      description: diff.description ?? targetMember.description,
      notes: mergedNotes,
      metadata: mergedMetadata,
    });
  } else if (!entity) {
    createdEntity = true;
    const metadata: Record<string, unknown> = {
      source: 'discord_copilot',
      ...(proposal.discordUserId ? { discordUserId: proposal.discordUserId } : {}),
      ...(proposal.discordUsername ? { discordUsername: proposal.discordUsername } : {}),
      ...(diff.aliases?.length ? { aliases: diff.aliases } : {}),
      ...(diff.facts?.length ? { discordFacts: diff.facts } : {}),
    };
    entity = await relService.createEntity({
      kind: 'person',
      name: proposal.targetEntityName,
      pronouns: diff.pronouns ?? null,
      description: diff.description ?? null,
      notes: appendedSection || null,
      metadata,
    });
  } else {
    const mergedNotes = appendedSection
      ? entity.notes?.trim()
        ? `${entity.notes.trim()}\n\n${appendedSection}`
        : appendedSection
      : entity.notes;

    const existingAliases = Array.isArray(entity.metadata?.aliases)
      ? entity.metadata.aliases.map(String)
      : [];
    const mergedAliases = Array.from(new Set([...existingAliases, ...(diff.aliases ?? [])]));
    const existingFacts = Array.isArray(entity.metadata?.discordFacts)
      ? entity.metadata.discordFacts.map(String)
      : [];
    const mergedFacts = Array.from(new Set([...existingFacts, ...(diff.facts ?? [])]));

    const mergedMetadata: Record<string, unknown> = {
      ...entity.metadata,
      ...(proposal.discordUserId ? { discordUserId: proposal.discordUserId } : {}),
      ...(proposal.discordUsername ? { discordUsername: proposal.discordUsername } : {}),
      ...(mergedAliases.length > 0 ? { aliases: mergedAliases } : {}),
      ...(mergedFacts.length > 0 ? { discordFacts: mergedFacts } : {}),
    };

    entity = await relService.updateEntity(entity.id, {
      pronouns: diff.pronouns ?? entity.pronouns,
      description: diff.description ?? entity.description,
      notes: mergedNotes,
      metadata: mergedMetadata,
    });
  }

  const effectiveMemberId =
    updatedMember && updatedMember.systemEntityId === entity.id ? updatedMember.id : null;

  // Apply group links (create group if not found, then attach membership idempotently)
  if (diff.groupLinks && diff.groupLinks.length > 0) {
    const existingGroups = relService.listGroups();
    for (const groupLabel of diff.groupLinks) {
      const clean = groupLabel.trim();
      if (!clean) continue;
      let grp = existingGroups.find(
        (g) => g.id === clean || (g.label && g.label.toLowerCase() === clean.toLowerCase()),
      );
      if (!grp) {
        grp = relService.createGroup({ label: clean });
        existingGroups.push(grp);
      }
      relService.addMembership({
        groupId: grp.id,
        entityId: entity.id,
        memberId: effectiveMemberId,
      });
    }
  }

  // Apply relationship hints (link to existing entity or system member if matched)
  if (diff.relationshipHints && diff.relationshipHints.length > 0) {
    const allEntities = relService.listEntities();
    const allMembers = relService.listMembers();
    const existingEdges = relService.listEdges();
    for (const hint of diff.relationshipHints) {
      let other = matchRelationshipEntity(allEntities, { name: hint.targetName });
      let targetMemberId: string | null = null;
      if (!other) {
        const matchedHintMember = matchRelationshipMember(allMembers, { name: hint.targetName });
        if (matchedHintMember) {
          other = allEntities.find((e) => e.id === matchedHintMember.systemEntityId) ?? null;
          targetMemberId = matchedHintMember.id;
        }
      }
      if (!other) continue;
      if (other.id === entity.id && targetMemberId === effectiveMemberId) continue;
      const alreadyLinked = existingEdges.some(
        (edge) =>
          (edge.sourceEntityId === entity.id &&
            (edge.sourceMemberId ?? null) === effectiveMemberId &&
            edge.targetEntityId === other!.id &&
            (edge.targetMemberId ?? null) === targetMemberId) ||
          (edge.sourceEntityId === other!.id &&
            (edge.sourceMemberId ?? null) === targetMemberId &&
            edge.targetEntityId === entity.id &&
            (edge.targetMemberId ?? null) === effectiveMemberId),
      );
      if (!alreadyLinked) {
        const rawType = (hint.relationshipType ?? 'friend').toLowerCase();
        const relType: RelRelationshipType = VALID_REL_TYPE_SET.has(rawType)
          ? (rawType as RelRelationshipType)
          : 'custom';
        const createdEdge = relService.createEdge({
          sourceEntityId: entity.id,
          sourceMemberId: effectiveMemberId,
          targetEntityId: other.id,
          targetMemberId,
          relationshipType: relType,
          label: relType === 'custom' ? hint.relationshipType ?? null : null,
          notes: hint.notes ?? `Inferred from Discord Copilot proposal ${proposal.id}`,
        });
        existingEdges.push(createdEdge);
      }
    }
  }

  return { entity, member: updatedMember, createdEntity };
}

export interface RunDiscordCopilotPipelineParams {
  db: DatabaseSync;
  vaultService: VaultService;
  jobId: string;
  mode: DiscordCopilotMode;
  profileId?: string | null;
  targetNotePath?: string | null;
  targetLayerId?: string | null;
  autoApplyProfileDiffs?: boolean;
  messages: DiscordNormalizedMessage[];
}

export interface RunDiscordCopilotPipelineResult {
  summary: DiscordScanJobSummary;
  proposals: DiscordProfileProposal[];
}

export async function runDiscordCopilotPipeline(
  params: RunDiscordCopilotPipelineParams,
): Promise<RunDiscordCopilotPipelineResult> {
  const { db, vaultService, jobId, mode, messages } = params;
  if (messages.length === 0) {
    return { summary: {}, proposals: [] };
  }

  const transcript = formatMessagesForPrompt(messages);
  const dateSlug = new Date().toISOString().slice(0, 10);

  // ==================== Mode 3: Person Profile Editing ====================
  if (mode === 'person_profile_editing') {
    const relService = new RelationshipsService(db, vaultService);
    const entities = relService.listEntities();
    const members = relService.listMembers();
    const groups = relService.listGroups();

    const entityById = new Map(entities.map((e) => [e.id, e]));
    const entityDirectory = entities
      .map((e) => {
        const dId = e.metadata?.discordUserId ? ` discordId=${e.metadata.discordUserId}` : '';
        const dUser = e.metadata?.discordUsername ? ` discord=@${e.metadata.discordUsername}` : '';
        const aliases =
          Array.isArray(e.metadata?.aliases) && e.metadata.aliases.length > 0
            ? ` aliases=[${e.metadata.aliases.map(String).join(', ')}]`
            : '';
        const pronouns = e.pronouns ? ` pronouns=${e.pronouns}` : '';
        return `- id=${e.id} kind=${e.kind} name="${e.name}"${pronouns}${dId}${dUser}${aliases}`;
      })
      .join('\n');
    const memberDirectory = members
      .map((m) => {
        const sys = entityById.get(m.systemEntityId);
        const dId = m.metadata?.discordUserId ? ` discordId=${m.metadata.discordUserId}` : '';
        const dUser = m.metadata?.discordUsername ? ` discord=@${m.metadata.discordUsername}` : '';
        const aliases =
          Array.isArray(m.metadata?.aliases) && m.metadata.aliases.length > 0
            ? ` aliases=[${m.metadata.aliases.map(String).join(', ')}]`
            : '';
        const pronouns = m.pronouns ? ` pronouns=${m.pronouns}` : '';
        return `- memberId=${m.id} systemEntityId=${m.systemEntityId} systemName="${sys?.name ?? m.systemEntityId}" name="${m.name}"${pronouns}${dId}${dUser}${aliases}`;
      })
      .join('\n');
    const groupDirectory = groups.map((g) => `- id=${g.id} label="${g.label ?? g.id}"`).join('\n');

    const prompt =
      `You are Adstratica's Person Profile Editing Copilot analyzing filtered Discord messages.\n` +
      `Do NOT invoke any tools or inspect files. Return ONLY valid JSON matching the schema.\n` +
      `Match Discord authors and mentioned people to existing Relationships profiles or system members when possible (supply targetEntityId and targetMemberId if matched to a system member, or null for a new person).\n` +
      `Produce concise, reviewable profile diffs: pronouns, description, notesAppend, facts (list of concrete facts), aliases, groupLinks, and relationshipHints.\n` +
      `Only propose concrete facts grounded in the messages. Include sourceMessageIds.\n\n` +
      `=== EXISTING RELATIONSHIPS PROFILES ===\n${entityDirectory || '(none yet)'}\n` +
      `=== EXISTING SYSTEM MEMBERS ===\n${memberDirectory || '(none yet)'}\n` +
      `=== EXISTING GROUPS ===\n${groupDirectory || '(none yet)'}\n\n` +
      `=== DISCORD MESSAGES ===\n${transcript}`;

    const result = await invokeAgyJson(db, prompt, {
      jsonSchema: PROFILE_EDIT_SCHEMA,
      timeoutMs: 120_000,
    });

    const rawProposals = Array.isArray(result.proposals) ? result.proposals : [];
    const createdProposals: DiscordProfileProposal[] = [];
    let autoAppliedCount = 0;
    const now = Date.now();

    for (const rawItem of rawProposals) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const targetEntityName = String(item.targetEntityName ?? '').trim();
      if (!targetEntityName) continue;
      const diff = normalizeProfileDiff(item.diff);
      if (!hasAnyDiffContent(diff)) continue;

      const discordUserId = item.discordUserId ? String(item.discordUserId).trim() : null;
      const discordUsername = item.discordUsername ? String(item.discordUsername).trim() : null;
      const rawTargetEntityId = item.targetEntityId ? String(item.targetEntityId).trim() : null;
      const rawTargetMemberId = item.targetMemberId ? String(item.targetMemberId).trim() : null;

      const matchedMember = matchRelationshipMember(members, {
        targetMemberId: rawTargetMemberId,
        discordUserId,
        discordUsername,
        name: targetEntityName,
      });

      const matchedEntity = matchRelationshipEntity(entities, {
        targetEntityId: rawTargetEntityId ?? matchedMember?.systemEntityId ?? null,
        discordUserId: matchedMember ? null : discordUserId,
        discordUsername: matchedMember ? null : discordUsername,
        name: matchedMember ? null : targetEntityName,
      });

      const confidenceRaw = Number(item.confidence);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.max(0, Math.min(1, confidenceRaw))
        : 0.75;
      const sourceMessageIds = Array.isArray(item.sourceMessageIds)
        ? item.sourceMessageIds.map(String).filter(Boolean)
        : messages.map((m) => m.messageId);
      const rationale = String(item.rationale ?? '').trim();
      const proposalId = `prop_${crypto.randomUUID().slice(0, 12)}`;

      let status: DiscordProfileProposal['status'] = 'pending';
      let reviewedAtMs: number | null = null;
      let resolvedEntityId = matchedEntity?.id ?? null;

      const proposal: DiscordProfileProposal = {
        id: proposalId,
        jobId,
        targetEntityId: resolvedEntityId,
        targetEntityName: matchedMember
          ? matchedMember.name
          : (matchedEntity?.name ?? targetEntityName),
        targetMemberId: matchedMember?.id ?? rawTargetMemberId ?? null,
        discordUserId,
        discordUsername,
        diff,
        rationale,
        confidence,
        sourceMessageIds,
        status,
        createdAtMs: now,
        reviewedAtMs,
      };

      if (params.autoApplyProfileDiffs) {
        const applied = await applyProfileProposalToRelationships(db, vaultService, proposal);
        resolvedEntityId = applied.entity.id;
        status = 'applied';
        reviewedAtMs = Date.now();
        proposal.targetEntityId = resolvedEntityId;
        proposal.targetMemberId = applied.member?.id ?? proposal.targetMemberId;
        proposal.status = status;
        proposal.reviewedAtMs = reviewedAtMs;
        autoAppliedCount += 1;
      }

      db.prepare(
        `INSERT INTO discord_profile_proposals (
          id, job_id, target_entity_id, target_entity_name, target_member_id,
          discord_user_id, discord_username, diff_json, rationale, confidence,
          source_message_ids_json, status, created_at_ms, reviewed_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        proposal.id,
        proposal.jobId,
        proposal.targetEntityId,
        proposal.targetEntityName,
        proposal.targetMemberId,
        proposal.discordUserId,
        proposal.discordUsername,
        JSON.stringify(proposal.diff),
        proposal.rationale,
        proposal.confidence,
        JSON.stringify(proposal.sourceMessageIds),
        proposal.status,
        proposal.createdAtMs,
        proposal.reviewedAtMs,
      );

      createdProposals.push(proposal);
    }

    return {
      summary: {
        proposalsCreated: createdProposals.length,
        proposalsAutoApplied: autoAppliedCount,
        markdownPreview: typeof result.summary === 'string' ? result.summary : undefined,
      },
      proposals: createdProposals,
    };
  }

  // ==================== Modes: note_taking, knowledge_saving, ttrpg_mode, custom ====================
  const customProfile =
    mode === 'custom'
      ? loadCopilotProfile(db, params.profileId)
      : mode === 'ttrpg_mode'
        ? loadCopilotProfile(db, 'ttrpg-session')
        : loadCopilotProfile(db, params.profileId ?? 'general-notes');

  let contextBlock = '';
  if (mode === 'ttrpg_mode') {
    const ctx = collectCopilotContext(db, vaultService, {
      includeTtrpgContext: true,
      maxChars: 16_000,
    });
    if (ctx.contextText) {
      contextBlock = `\n=== TTRPG CAMPAIGN CONTEXT ===\n${ctx.contextText}\n=== END CONTEXT ===\n`;
    }
  }

  let modeDirective = '';
  let defaultNotePath = `discord/notes-${dateSlug}.md`;
  let markerName = 'DISCORD_NOTES';

  if (mode === 'note_taking') {
    modeDirective =
      'Produce clean, well-structured Markdown notes summarizing the Discord discussion (key takeaways, decisions, links, and action items).';
    defaultNotePath = `discord/notes-${dateSlug}.md`;
    markerName = 'DISCORD_NOTES';
  } else if (mode === 'knowledge_saving') {
    modeDirective =
      'Extract reusable knowledge entities (Concept, Resource, Person, Project, Tool) with aliases and concise summaries for Mind Space, plus a brief Markdown synthesis.';
    defaultNotePath = `discord/knowledge-${dateSlug}.md`;
    markerName = 'DISCORD_KNOWLEDGE';
  } else if (mode === 'ttrpg_mode') {
    modeDirective =
      'Act as a TTRPG campaign scribe. Use [[Wikilink]] syntax (e.g. [[Valeria]], [[Ironhold]]) for NPCs, Locations, Factions, Quests, and Items in the Markdown notes, and list every detected entity.';
    defaultNotePath = `ttrpg/discord-session-${dateSlug}.md`;
    markerName = 'DISCORD_TTRPG_NOTES';
  } else {
    const instr =
      customProfile?.prompt_instructions ??
      'Summarize key takeaways, action items, and notable entities.';
    const sections = customProfile
      ? (JSON.parse(customProfile.output_sections_json) as string[]).join(', ')
      : 'Notes, Cues';
    const entityTypes = customProfile
      ? (JSON.parse(customProfile.entity_types_json) as string[]).join(', ')
      : 'Concept, Person, Task';
    modeDirective = `Use custom Copilot profile '${customProfile?.name ?? params.profileId ?? 'Custom'}'. Instructions: ${instr}. Output sections: ${sections}. Entity types: ${entityTypes}.`;
    defaultNotePath = `discord/custom-${slugifyFilename(customProfile?.name ?? 'notes').toLowerCase()}-${dateSlug}.md`;
    markerName = 'DISCORD_CUSTOM_NOTES';
  }

  const prompt =
    `You are Adstratica's Discord Ingestion Copilot (mode: ${mode}).\n` +
    `${modeDirective}\n` +
    `Do NOT invoke any tools or inspect files. Respond in the same language as the messages.\n` +
    `Return valid JSON matching the schema with 'notes' (Markdown), 'summary', 'cues', and 'entities'.\n` +
    `${contextBlock}\n=== DISCORD MESSAGES ===\n${transcript}`;

  const result = await invokeAgyJson(db, prompt, {
    model: customProfile?.default_model || DEFAULT_AGY_MODEL,
    jsonSchema: NOTES_AND_ENTITIES_SCHEMA,
    timeoutMs: 120_000,
  });

  const notesMd = String(result.notes ?? result.summary ?? '').trim();
  const extractedEntities = normalizeExtractedEntities(result.entities);
  const cuesCount = Array.isArray(result.cues) ? result.cues.length : 0;

  const notesWritten: string[] = [];
  const noteNodeIds: string[] = [];
  let resolvedLayerId: string | null = params.targetLayerId?.trim() || null;
  const entitiesLinked: Array<{ name: string; notePath: string; nodeId?: string; created: boolean }> = [];

  const targetNote = params.targetNotePath?.trim() || defaultNotePath;
  if (notesMd && (mode === 'note_taking' || mode === 'ttrpg_mode' || mode === 'custom' || Boolean(params.targetNotePath))) {
    // Append cleanly inside the marker section so previous Discord imports in the same note aren't lost
    const existingNote = vaultService.getNote(targetNote);
    const startTag = `<!-- ADSTRATICA:${markerName}:START -->`;
    const endTag = `<!-- ADSTRATICA:${markerName}:END -->`;
    let combinedMd = notesMd;
    if (existingNote) {
      const norm = existingNote.rawMarkdown.replace(/\r\n/g, '\n');
      const sIdx = norm.indexOf(startTag);
      const eIdx = norm.indexOf(endTag);
      if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
        const existingInside = norm.slice(sIdx + startTag.length, eIdx).trim();
        if (existingInside && !existingInside.includes(notesMd)) {
          combinedMd = `${existingInside}\n\n---\n\n${notesMd}`;
        }
      }
    }
    const savedNote = await writeCopilotMarkerSection(vaultService, targetNote, markerName, combinedMd);
    notesWritten.push(savedNote.relPath);

    const mindspace = new MindspaceService(db, vaultService);
    if (!resolvedLayerId || !mindspace.getLayer(resolvedLayerId)) {
      const def = await mindspace.ensureDefaultLayer();
      resolvedLayerId = def.id;
    }
    const existingNodes = mindspace.listNodes(resolvedLayerId);
    let noteNode = existingNodes.find((n) => n.file === savedNote.relPath);
    if (noteNode) {
      noteNode = await mindspace.updateNode(noteNode.id, {
        text: savedNote.rawMarkdown,
      });
    } else {
      const offset = existingNodes.length;
      noteNode = await mindspace.createNode({
        layerId: resolvedLayerId,
        type: 'file',
        file: savedNote.relPath,
        text: savedNote.rawMarkdown,
        label: path.basename(savedNote.relPath, '.md'),
        displayMode: 'inline',
        x: 100 + (offset % 3) * 340,
        y: 100 + Math.floor(offset / 3) * 240,
        width: 420,
        height: 280,
      });
    }
    noteNodeIds.push(noteNode.id);
  }

  if (mode === 'knowledge_saving' || mode === 'ttrpg_mode' || (mode === 'custom' && extractedEntities.length > 0)) {
    for (const ent of extractedEntities) {
      const linked = await upsertKnowledgeEntity(db, vaultService, {
        name: ent.name,
        entityType: ent.type,
        summary: ent.summary,
        aliases: ent.aliases,
        layerId: resolvedLayerId ?? params.targetLayerId,
        extraTags: mode === 'ttrpg_mode' ? ['ttrpg'] : undefined,
      });
      entitiesLinked.push(linked);
    }
  }

  return {
    summary: {
      notesWritten,
      noteNodeIds,
      ...(resolvedLayerId ? { targetLayerId: resolvedLayerId } : {}),
      entitiesLinked,
      cuesCount,
      markdownPreview: notesMd.slice(0, 600),
    },
    proposals: [],
  };
}
