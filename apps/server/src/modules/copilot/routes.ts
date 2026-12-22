import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import fastifyMultipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  CopilotAskRequest,
  CopilotAudioCancelResponse,
  CopilotAudioJobProgress,
  CopilotAudioSource,
  CopilotAudioUploadResponse,
  CopilotConfigUpdateRequest,
  CopilotContextCollectRequest,
  CopilotCreateNodeRequest,
  CopilotCue,
  CopilotEntity,
  CopilotEntityDedupeInput,
  CopilotLanguage,
  CopilotProfile,
  CopilotProfileCreateRequest,
  CopilotProfileUpdateRequest,
  CopilotRecapRequest,
  CopilotSession,
  CopilotSessionCreateRequest,
  CopilotTranscriptSegment,
} from '@adstratica/shared';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import { MindspaceError } from '../mindspace/service.js';
import { VaultPathError } from '../../vault/syncService.js';
import {
  AudioUploadValidationError,
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_CHUNK_SECONDS,
  type ManagedBatchJob,
  normalizeJobStatus,
  normalizeStage,
  type ProbedAudioMetadata,
  probeAudioFileWithFfprobe,
  receiveMultipartAudioStream,
  startPythonBatchSubprocess,
  type StreamedMultipartUpload,
} from './audioUpload.js';
import { collectCopilotContext } from './contextCollector.js';
import {
  computeRmsS16le,
  CopilotDaemonBridge,
  DaemonUpstreamError,
  extractPcmInMemory,
  isHallucinationText,
} from './daemonClient.js';
import { createMindspaceNodeForEntity, dedupeEntitiesAgainstVault } from './entityDedupe.js';
import { writeCopilotMarkerSection } from './markerWriter.js';

interface ProfileRow {
  id: string;
  name: string;
  description: string;
  is_builtin: number;
  prompt_instructions: string;
  output_sections_json: string;
  entity_types_json: string;
  note_template: string;
  speaker_labels_json: string;
  default_language: string;
  default_model: string;
  recap_model: string;
  created_at_ms: number;
  updated_at_ms: number;
}

interface SessionRow {
  id: string;
  daemon_session_id: string | null;
  profile_id: string;
  title: string;
  language: string;
  audio_source: string;
  vault_note_path: string | null;
  layer_id: string | null;
  context_text: string;
  referenced_paths_json: string;
  status: string;
  started_at_ms: number;
  stopped_at_ms: number | null;
}

interface CueRow {
  id: string;
  session_id: string;
  category: string;
  title: string;
  body: string;
  is_pinned: number;
  is_dismissed: number;
  created_at_ms: number;
}

interface EntityRow {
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

function mapProfileRow(r: ProfileRow): CopilotProfile {
  const builtIn = Boolean(r.is_builtin);
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    builtIn,
    isBuiltin: builtIn,
    promptInstructions: r.prompt_instructions,
    systemPrompt: r.prompt_instructions,
    outputSections: JSON.parse(r.output_sections_json) as string[],
    entityTypes: JSON.parse(r.entity_types_json) as string[],
    noteTemplate: r.note_template,
    speakerLabels: JSON.parse(r.speaker_labels_json) as string[],
    defaultLanguage: (r.default_language as CopilotLanguage) || 'auto',
    defaultModel: r.default_model,
    llmModel: r.default_model,
    recapModel: r.recap_model,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapSessionRow(r: SessionRow): CopilotSession {
  const audioSource: CopilotAudioSource =
    r.audio_source === 'pipewire_host'
      ? 'pipewire_host'
      : r.audio_source === 'file_upload'
        ? 'file_upload'
        : 'client_stream';
  return {
    id: r.id,
    sessionId: r.id,
    profileId: r.profile_id,
    title: r.title,
    language: (r.language as CopilotLanguage) || 'auto',
    audioSource,
    vaultNotePath: r.vault_note_path,
    notePath: r.vault_note_path,
    targetNotePath: r.vault_note_path,
    layerId: r.layer_id,
    status: (r.status as CopilotSession['status']) || 'active',
    startedAtMs: Number(r.started_at_ms),
    stoppedAtMs: r.stopped_at_ms ? Number(r.stopped_at_ms) : null,
  };
}

function mapCueRow(r: CueRow): CopilotCue {
  const pinned = Boolean(r.is_pinned);
  const dismissed = Boolean(r.is_dismissed);
  return {
    id: r.id,
    sessionId: r.session_id,
    category: r.category,
    title: r.title,
    text: r.body,
    body: r.body,
    pinned,
    isPinned: pinned,
    dismissed,
    isDismissed: dismissed,
    createdAtMs: Number(r.created_at_ms),
  };
}

function mapEntityRow(r: EntityRow): CopilotEntity {
  return {
    id: r.id,
    sessionId: r.session_id,
    name: r.name,
    aliases: JSON.parse(r.aliases_json) as string[],
    type: r.entity_type,
    entityType: r.entity_type,
    summary: r.summary,
    matchedPath: r.linked_note_path,
    existingNoteId: null,
    linkedNotePath: r.linked_note_path,
    linkedNodeId: r.linked_node_id,
    duplicate: Boolean(r.linked_note_path),
    createdAtMs: Number(r.created_at_ms),
  };
}

class SessionEventHub {
  private readonly subscribers = new Map<string, Set<ServerResponse>>();
  private readonly cleanups = new Set<() => void>();

  add(sessionId: string, res: ServerResponse, cleanup?: () => void): void {
    let set = this.subscribers.get(sessionId);
    if (!set) {
      set = new Set();
      this.subscribers.set(sessionId, set);
    }
    set.add(res);
    if (cleanup) {
      this.cleanups.add(cleanup);
    }
  }

  remove(sessionId: string, res: ServerResponse, cleanup?: () => void): void {
    const set = this.subscribers.get(sessionId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        this.subscribers.delete(sessionId);
      }
    }
    if (cleanup) {
      this.cleanups.delete(cleanup);
    }
  }

  closeAll(): void {
    for (const fn of Array.from(this.cleanups)) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    this.cleanups.clear();
    this.subscribers.clear();
  }

  emit(sessionId: string, event: string, data: Record<string, unknown>): void {
    const set = this.subscribers.get(sessionId);
    if (!set || set.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of Array.from(set)) {
      if (res.writableEnded || res.destroyed) {
        set.delete(res);
        continue;
      }
      try {
        res.write(frame);
      } catch {
        set.delete(res);
      }
    }
  }
}

interface DaemonBridgeHandle {
  abort: AbortController;
  isConnected: () => boolean;
  waitIdle: (ms?: number) => Promise<void>;
}

export function persistDaemonCueAndEntityLists(
  db: DatabaseSync,
  sessionId: string,
  cuesRaw: unknown,
  entitiesRaw: unknown,
): { cues: CopilotCue[]; entities: CopilotEntity[] } {
  const now = Date.now();
  if (Array.isArray(cuesRaw)) {
    for (const item of cuesRaw) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const body = String(c.text ?? c.body ?? '').trim();
      if (!body) continue;
      const title = String(c.title ?? 'Copilot Cue').trim() || 'Copilot Cue';
      const rawCid = c.id ? String(c.id) : '';
      const scopedCid = rawCid ? `${sessionId}_${rawCid}` : '';
      const exists = rawCid
        ? db
            .prepare(`SELECT id FROM copilot_cues WHERE (id = ? OR id = ?) AND session_id = ?`)
            .get(rawCid, scopedCid, sessionId)
        : db
            .prepare(
              `SELECT id FROM copilot_cues WHERE session_id = ? AND lower(title) = lower(?) AND lower(body) = lower(?)`,
            )
            .get(sessionId, title, body);
      if (!exists) {
        const cid = rawCid || `cue_${crypto.randomUUID().slice(0, 8)}`;
        const insertCue = db.prepare(
          `INSERT INTO copilot_cues (id, session_id, category, title, body, is_pinned, is_dismissed, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const cueArgs = [
          sessionId,
          String(c.category ?? 'cue'),
          title,
          body,
          c.pinned || c.isPinned ? 1 : 0,
          c.dismissed || c.isDismissed ? 1 : 0,
          now,
        ] as const;
        try {
          insertCue.run(cid, ...cueArgs);
        } catch (err) {
          if (rawCid && String(err).includes('UNIQUE')) {
            insertCue.run(scopedCid, ...cueArgs);
          } else {
            throw err;
          }
        }
      }
    }
  }

  if (Array.isArray(entitiesRaw)) {
    for (const item of entitiesRaw) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const name = String(e.name ?? '').trim();
      if (!name) continue;
      const rawEid = e.id ? String(e.id) : '';
      const scopedEid = rawEid ? `${sessionId}_${rawEid}` : '';
      const existingByName = db
        .prepare(`SELECT id FROM copilot_entities WHERE session_id = ? AND lower(name) = lower(?)`)
        .get(sessionId, name);
      const existingById = rawEid
        ? db
            .prepare(`SELECT id FROM copilot_entities WHERE (id = ? OR id = ?) AND session_id = ?`)
            .get(rawEid, scopedEid, sessionId)
        : undefined;
      if (!existingByName && !existingById) {
        const eid = rawEid || `ent_${crypto.randomUUID().slice(0, 8)}`;
        const aliases = Array.isArray(e.aliases) ? e.aliases.map(String) : [];
        const etype = String(e.type ?? e.entityType ?? 'Concept');
        const deduped = dedupeEntitiesAgainstVault(db, [{ name, type: etype, aliases }])[0];
        const insertEntity = db.prepare(
          `INSERT INTO copilot_entities (id, session_id, name, aliases_json, entity_type, summary, linked_note_path, linked_node_id, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        );
        const entArgs = [
          sessionId,
          name,
          JSON.stringify(aliases),
          etype,
          String(e.summary ?? ''),
          deduped?.matchedPath ?? null,
          now,
        ] as const;
        try {
          insertEntity.run(eid, ...entArgs);
        } catch (err) {
          if (rawEid && String(err).includes('UNIQUE')) {
            insertEntity.run(scopedEid, ...entArgs);
          } else {
            throw err;
          }
        }
      }
    }
  }

  const cues = (
    db
      .prepare(`SELECT * FROM copilot_cues WHERE session_id = ? AND is_dismissed = 0 ORDER BY created_at_ms ASC`)
      .all(sessionId) as unknown as CueRow[]
  ).map(mapCueRow);
  const entities = (
    db
      .prepare(`SELECT * FROM copilot_entities WHERE session_id = ? ORDER BY created_at_ms ASC`)
      .all(sessionId) as unknown as EntityRow[]
  ).map(mapEntityRow);

  return { cues, entities };
}

export async function copilotRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const { db, vaultService } = opts;
  const bridge = new CopilotDaemonBridge(db);
  const hub = new SessionEventHub();
  const daemonBridges = new Map<string, DaemonBridgeHandle>();
  const batchJobs = new Map<string, ManagedBatchJob>();
  const latestSessionJob = new Map<string, string>();
  const sessionNoteWriteChains = new Map<string, Promise<void>>();

  await fastify.register(fastifyMultipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: MAX_AUDIO_UPLOAD_BYTES,
      files: 1,
      fields: 32,
      fieldSize: 256 * 1024,
    },
  });

  function enqueueSessionNoteWrite(sid: string, task: () => Promise<void>): Promise<void> {
    const prev = sessionNoteWriteChains.get(sid) ?? Promise.resolve();
    const next = prev
      .then(task)
      .catch(() => {
        // prevent chain poison on individual write failure
      });
    sessionNoteWriteChains.set(sid, next);
    return next;
  }

  async function waitSessionNoteWrites(sid: string): Promise<void> {
    const pending = sessionNoteWriteChains.get(sid);
    if (pending) {
      await pending;
    }
  }

  fastify.setErrorHandler((err, _request, reply) => {
    if (err instanceof AudioUploadValidationError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    }
    if (err instanceof VaultPathError) {
      return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
    }
    if (err instanceof MindspaceError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    }
    if (err instanceof DaemonUpstreamError) {
      return reply.code(err.statusCode).send({ error: err.message, code: 'UPSTREAM_ERROR' });
    }
    const errCode = (err as { code?: string })?.code;
    if (errCode === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.code(413).send({
        error: 'Audio file exceeds 500 MiB upload limit',
        code: 'PAYLOAD_TOO_LARGE',
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    return reply.code(statusCode).send({
      error: err instanceof Error ? err.message : String(err),
      code: statusCode >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
    });
  });

  fastify.addHook('onClose', async () => {
    for (const job of batchJobs.values()) {
      job.cancelRequested = true;
      if (job.childProc && !job.childProc.killed) {
        try {
          job.childProc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      job.cleanupTemp();
      job.resolveDone();
    }
    batchJobs.clear();
    latestSessionJob.clear();
    for (const handle of daemonBridges.values()) {
      handle.abort.abort();
    }
    daemonBridges.clear();
    hub.closeAll();
  });

  function validateOptionalVaultNotePath(raw?: string | null): string | null {
    if (!raw || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
      throw new VaultPathError(`Absolute vault path denied: ${raw}`);
    }
    return vaultService.normalizeRelPath(trimmed, { requiredExt: '.md' });
  }

  function getSessionRow(id: string): SessionRow | undefined {
    return db
      .prepare(`SELECT * FROM copilot_sessions WHERE id = ?`)
      .get(id) as SessionRow | undefined;
  }

  function getProfileRow(id: string): ProfileRow | undefined {
    return db
      .prepare(`SELECT * FROM copilot_profiles WHERE id = ?`)
      .get(id) as ProfileRow | undefined;
  }

  async function startDaemonBridge(sid: string, daemonSessionId: string): Promise<DaemonBridgeHandle> {
    const abort = new AbortController();
    let connected = false;
    let lastTranscriptText = '';
    let lastEmittedNotes = '';
    let lastEmittedCueSig = '';
    let lastEmittedEntSig = '';
    let waiters: Array<() => void> = [];
    let initialResolved = false;
    let resolveInitial: () => void = () => {};
    const initialReady = new Promise<void>((resolve) => {
      resolveInitial = () => {
        if (!initialResolved) {
          initialResolved = true;
          resolve();
        }
      };
    });

    const notifyEvent = () => {
      const pending = waiters;
      waiters = [];
      for (const w of pending) w();
    };

    const handle: DaemonBridgeHandle = {
      abort,
      isConnected: () => connected,
      waitIdle: (ms = 60) =>
        new Promise<void>((resolve) => {
          if (!connected) {
            resolve();
            return;
          }
          let done = false;
          const finish = () => {
            if (!done) {
              done = true;
              clearTimeout(timer);
              resolve();
            }
          };
          const timer = setTimeout(finish, ms);
          waiters.push(() => {
            setTimeout(finish, 5);
          });
        }),
    };
    daemonBridges.set(sid, handle);

    void (async () => {
      let reconnectCount = 0;
      while (!abort.signal.aborted) {
        const sessRow = getSessionRow(sid);
        if (!sessRow || sessRow.status !== 'active') break;

        let upstream: Response | null = null;
        try {
          upstream = await bridge.openDaemonSse(
            `/sessions/${encodeURIComponent(daemonSessionId)}/events`,
            abort.signal,
          );
        } catch {
          upstream = null;
        }
        if (!upstream?.body) {
          connected = false;
          resolveInitial();
          if (abort.signal.aborted) break;
          await new Promise((r) => setTimeout(r, 150));
          reconnectCount += 1;
          if (reconnectCount > 10) break;
          continue;
        }

        connected = true;
        resolveInitial();
        let skipSnapshotTranscript = reconnectCount > 0 ? lastTranscriptText : null;
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        try {
          while (!abort.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              let evName = '';
              const dataLines: string[] = [];
              for (const line of block.split('\n')) {
                if (line.startsWith(':')) continue;
                if (line.startsWith('event:')) evName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
              }
              if (dataLines.length === 0) continue;
              let parsed: Record<string, unknown>;
              try {
                parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              } catch {
                continue;
              }

              if (evName === 'status') {
                if (parsed.status === 'stopped') {
                  db.prepare(
                    `UPDATE copilot_sessions SET status = 'stopped', stopped_at_ms = COALESCE(stopped_at_ms, ?) WHERE id = ?`,
                  ).run(Date.now(), sid);
                  hub.emit(sid, 'status', { sessionId: sid, status: 'stopped' });
                  notifyEvent();
                }
                continue;
              }

              if (evName === 'progress') {
                const jid = String(parsed.jobId ?? latestSessionJob.get(sid) ?? '');
                const managed = jid ? batchJobs.get(jid) : undefined;
                const nextStage = normalizeStage(parsed.stage);
                const nextStatus = normalizeJobStatus(parsed.status);
                const payloadOut: Record<string, unknown> = {
                  ...parsed,
                  sessionId: sid,
                  stage: nextStage,
                  status: nextStatus,
                };
                if (managed) {
                  managed.progress = {
                    ...managed.progress,
                    stage: nextStage,
                    status: nextStatus,
                    percent: Number(parsed.percent ?? managed.progress.percent),
                    chunkIndex: Number(parsed.chunkIndex ?? managed.progress.chunkIndex),
                    totalChunks: Number(parsed.totalChunks ?? managed.progress.totalChunks),
                    ...(parsed.durationSec !== undefined
                      ? { durationSec: Number(parsed.durationSec) }
                      : {}),
                  };
                }
                if (nextStage === 'done' || nextStatus === 'done' || nextStatus === 'cancelled') {
                  await waitSessionNoteWrites(sid);
                  if (managed) {
                    managed.cleanupTemp();
                    managed.resolveDone();
                  }
                }
                hub.emit(sid, 'progress', payloadOut);
                notifyEvent();
                continue;
              }

              if (evName === 'transcript') {
                const text = String(parsed.text ?? '').trim();
                if (!text) continue;
                if (skipSnapshotTranscript !== null && text === skipSnapshotTranscript) {
                  skipSnapshotTranscript = null;
                  continue;
                }
                skipSnapshotTranscript = null;
                lastTranscriptText = text;
                const currentSess = getSessionRow(sid);
                const speaker = text.includes('[Party]')
                  ? 'Party'
                  : /^\[\d{2}:\d{2}:\d{2}\]/.test(text)
                    ? 'Audio'
                    : 'Me';
                db.prepare(
                  `INSERT INTO copilot_transcripts (id, session_id, speaker, text, language, flushed, timestamp_ms)
                   VALUES (?, ?, ?, ?, ?, 1, ?)`,
                ).run(
                  `tr_${crypto.randomUUID().slice(0, 10)}`,
                  sid,
                  speaker,
                  text,
                  currentSess?.language ?? 'auto',
                  Date.now(),
                );
                hub.emit(sid, 'transcript', parsed);
                notifyEvent();
                continue;
              }

              if (evName === 'notes') {
                const md = String(parsed.markdown ?? '');
                if (md) {
                  db.prepare(
                    `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
                     VALUES (?, ?, '', ?)
                     ON CONFLICT(session_id) DO UPDATE SET markdown = excluded.markdown, updated_at_ms = excluded.updated_at_ms`,
                  ).run(sid, md, Date.now());
                  const currentSess = getSessionRow(sid);
                  if (currentSess?.vault_note_path) {
                    const targetNote = currentSess.vault_note_path;
                    void enqueueSessionNoteWrite(sid, async () => {
                      await writeCopilotMarkerSection(vaultService, targetNote, 'COPILOT_NOTES', md);
                    });
                  }
                }
                if (md !== lastEmittedNotes || parsed.flushed === true) {
                  lastEmittedNotes = md;
                  hub.emit(sid, 'notes', parsed);
                }
                notifyEvent();
                continue;
              }

              if (evName === 'cues') {
                const { cues } = persistDaemonCueAndEntityLists(db, sid, parsed.cues, undefined);
                const sig = JSON.stringify(
                  cues.map((c) => [c.id, c.text, c.pinned, c.dismissed]),
                );
                if (cues.length > 0 && sig !== lastEmittedCueSig) {
                  lastEmittedCueSig = sig;
                  hub.emit(sid, 'cues', { cues });
                }
                notifyEvent();
                continue;
              }

              if (evName === 'entities') {
                const { entities } = persistDaemonCueAndEntityLists(db, sid, undefined, parsed.entities);
                const sig = JSON.stringify(
                  entities.map((e) => [e.id, e.name, e.linkedNotePath, e.linkedNodeId]),
                );
                if (entities.length > 0 && sig !== lastEmittedEntSig) {
                  lastEmittedEntSig = sig;
                  hub.emit(sid, 'entities', { entities });
                }
                notifyEvent();
                continue;
              }

              if (evName === 'ask') {
                hub.emit(sid, 'ask', parsed);
                notifyEvent();
                continue;
              }

              if (evName === 'recap') {
                const recapMd = String(parsed.markdown ?? parsed.recap ?? '');
                if (recapMd) {
                  db.prepare(
                    `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
                     VALUES (?, '', ?, ?)
                     ON CONFLICT(session_id) DO UPDATE SET recap_markdown = excluded.recap_markdown, updated_at_ms = excluded.updated_at_ms`,
                  ).run(sid, recapMd, Date.now());
                  const currentSess = getSessionRow(sid);
                  if (currentSess?.vault_note_path) {
                    const targetNote = currentSess.vault_note_path;
                    void enqueueSessionNoteWrite(sid, async () => {
                      await writeCopilotMarkerSection(vaultService, targetNote, 'COPILOT_RECAP', recapMd);
                    });
                  }
                }
                hub.emit(sid, 'recap', parsed);
                notifyEvent();
                continue;
              }

              if (evName === 'error') {
                const jid = String(parsed.jobId ?? latestSessionJob.get(sid) ?? '');
                const managed = jid ? batchJobs.get(jid) : undefined;
                if (managed) {
                  managed.progress = {
                    ...managed.progress,
                    status: 'failed',
                    error: String(parsed.message ?? parsed.error ?? 'Batch audio error'),
                  };
                  managed.cleanupTemp();
                  managed.resolveDone();
                }
                hub.emit(sid, 'error', parsed);
                notifyEvent();
              }
            }
          }
        } catch {
          // ignore stream read error / abort
        } finally {
          connected = false;
        }

        if (abort.signal.aborted) break;
        const latest = getSessionRow(sid);
        if (!latest || latest.status !== 'active') break;
        reconnectCount += 1;
        await new Promise((r) => setTimeout(r, 100));
      }
    })();

    await Promise.race([
      initialReady,
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
    ]);
    return handle;
  }

  async function processInMemoryAudio(
    sess: SessionRow,
    pcm: Buffer,
  ): Promise<{ status: number; payload: Record<string, unknown> }> {
    if (sess.status !== 'active') {
      return {
        status: 409,
        payload: { error: 'Session is stopped', code: 'SESSION_STOPPED' },
      };
    }
    const vadThreshold = 300.0;
    const rms = computeRmsS16le(pcm);

    // 1. If connected to daemon session, proxy raw PCM in-memory
    if (sess.daemon_session_id) {
      const bridgeHandle = daemonBridges.get(sess.id);
      const daemonRes = await bridge.requestDaemon<Record<string, unknown>>(
        `/sessions/${encodeURIComponent(sess.daemon_session_id)}/audio`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(pcm),
          timeoutMs: 60_000,
        },
      );
      if (daemonRes.reached) {
        if (daemonRes.status >= 400) {
          const errMsg = String(daemonRes.data?.error ?? `Daemon audio error ${daemonRes.status}`);
          if (!bridgeHandle?.isConnected()) {
            hub.emit(sess.id, 'error', { message: errMsg, statusCode: daemonRes.status });
          }
          return { status: daemonRes.status, payload: { error: errMsg } };
        }
        const data = daemonRes.data ?? {};
        const transcript = typeof data.transcript === 'string' ? data.transcript : '';
        if (transcript) {
          if (bridgeHandle?.isConnected()) {
            await bridgeHandle.waitIdle(60);
          } else {
            db.prepare(
              `INSERT INTO copilot_transcripts (id, session_id, speaker, text, language, flushed, timestamp_ms)
               VALUES (?, ?, ?, ?, ?, 1, ?)`,
            ).run(
              `tr_${crypto.randomUUID().slice(0, 10)}`,
              sess.id,
              transcript.includes('[Party]') ? 'Party' : 'Me',
              transcript,
              sess.language,
              Date.now(),
            );
            hub.emit(sess.id, 'transcript', { text: transcript, rms });
          }
        }
        return {
          status: daemonRes.status,
          payload: { ...data, audioFilesWritten: 0 },
        };
      }
    }

    // 2. In-process server-only transcription via whisper-server (strictly in RAM, zero audio files written)
    if (rms < vadThreshold) {
      return {
        status: 202,
        payload: {
          accepted: true,
          vadTriggered: false,
          rms: Number(rms.toFixed(2)),
          audioFilesWritten: 0,
        },
      };
    }

    let transcriptText: string;
    try {
      transcriptText = await bridge.transcribeViaWhisperFallback(pcm, sess.language);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = err instanceof DaemonUpstreamError ? err.statusCode : 502;
      hub.emit(sess.id, 'error', { message: msg, statusCode: code });
      return { status: code, payload: { error: msg } };
    }

    if (isHallucinationText(transcriptText)) {
      return {
        status: 202,
        payload: {
          accepted: true,
          vadTriggered: true,
          hallucinationDropped: true,
          rms: Number(rms.toFixed(2)),
          audioFilesWritten: 0,
        },
      };
    }

    const now = Date.now();
    db.prepare(
      `INSERT INTO copilot_transcripts (id, session_id, speaker, text, language, flushed, timestamp_ms)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      `tr_${crypto.randomUUID().slice(0, 10)}`,
      sess.id,
      transcriptText.includes('[Party]') ? 'Party' : 'Me',
      transcriptText,
      sess.language,
      now,
    );

    hub.emit(sess.id, 'transcript', { text: transcriptText, rms: Number(rms.toFixed(2)) });

    return {
      status: 200,
      payload: {
        accepted: true,
        vadTriggered: true,
        transcript: transcriptText,
        rms: Number(rms.toFixed(2)),
        audioFilesWritten: 0,
      },
    };
  }

  // Health
  fastify.get('/health', async (_request, reply) => {
    const dHealth = await bridge.checkDaemonHealth();
    return reply.send({
      ok: true,
      module: 'copilot',
      milestone: 'M6',
      daemonReachable: dHealth.reachable,
      audioFilesWritten: 0,
    });
  });

  // Config / Settings (runtime override for daemonUrl / token / whisperUrl)
  fastify.get('/config', async (_request, reply) => {
    return reply.send(bridge.getConfigDto());
  });
  const handleConfigUpdate = async (
    request: { body: unknown },
    reply: FastifyReply,
  ) => {
    const body = (request.body ?? {}) as CopilotConfigUpdateRequest;
    const dto = bridge.updateConfig(body);
    return reply.send({ ok: true, ...dto });
  };
  fastify.put('/config', handleConfigUpdate);
  fastify.post('/config', handleConfigUpdate);
  fastify.put('/settings', handleConfigUpdate);
  fastify.post('/settings', handleConfigUpdate);

  // Profiles CRUD
  fastify.get('/profiles', async (_request, reply) => {
    const daemonRes = await bridge.requestDaemon<{ profiles?: Array<Record<string, unknown>> }>(
      '/profiles',
    );
    if (daemonRes.reached && daemonRes.status === 200 && Array.isArray(daemonRes.data?.profiles)) {
      const now = Date.now();
      const upsert = db.prepare(`
        INSERT INTO copilot_profiles (
          id, name, description, is_builtin, prompt_instructions,
          output_sections_json, entity_types_json, note_template,
          speaker_labels_json, default_language, default_model, recap_model,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          prompt_instructions = excluded.prompt_instructions,
          output_sections_json = excluded.output_sections_json,
          entity_types_json = excluded.entity_types_json,
          note_template = excluded.note_template,
          speaker_labels_json = excluded.speaker_labels_json,
          default_model = excluded.default_model,
          recap_model = excluded.recap_model,
          updated_at_ms = excluded.updated_at_ms
      `);
      for (const dp of daemonRes.data.profiles) {
        const pid = String(dp.id ?? '').trim();
        if (!pid) continue;
        upsert.run(
          pid,
          String(dp.name ?? pid),
          String(dp.description ?? ''),
          dp.builtIn ? 1 : 0,
          String(dp.promptInstructions ?? ''),
          JSON.stringify(Array.isArray(dp.outputSections) ? dp.outputSections : ['Notes', 'Cues']),
          JSON.stringify(Array.isArray(dp.entityTypes) ? dp.entityTypes : ['Concept']),
          String(dp.noteTemplate ?? '## Notes\n{notes}\n'),
          JSON.stringify(Array.isArray(dp.speakerLabels) ? dp.speakerLabels : ['[Me]', '[Other]']),
          'auto',
          String(dp.defaultModel ?? 'gemini-4-hydrogen-medium'),
          String(dp.recapModel ?? 'gemini-4-neon-medium'),
          now,
          now,
        );
      }
    }

    const rows = db
      .prepare(`SELECT * FROM copilot_profiles ORDER BY is_builtin DESC, created_at_ms ASC`)
      .all() as unknown as ProfileRow[];
    return reply.send({ profiles: rows.map(mapProfileRow) });
  });

  fastify.post('/profiles', async (request, reply) => {
    const body = (request.body ?? {}) as CopilotProfileCreateRequest;
    const name = String(body.name ?? '').trim();
    const promptInstructions = String(body.promptInstructions ?? body.systemPrompt ?? '').trim();
    if (!name || !promptInstructions) {
      return reply.code(400).send({
        error: 'name and promptInstructions are required',
        code: 'VALIDATION_ERROR',
      });
    }

    const pid =
      String(body.id ?? '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '-') || `custom-${crypto.randomUUID().slice(0, 8)}`;

    if (getProfileRow(pid)) {
      return reply.code(409).send({ error: `Profile '${pid}' already exists`, code: 'CONFLICT' });
    }

    const now = Date.now();
    const outputSections = Array.isArray(body.outputSections) && body.outputSections.length > 0
      ? body.outputSections.map(String)
      : ['Notes', 'Cues'];
    const entityTypes = Array.isArray(body.entityTypes) && body.entityTypes.length > 0
      ? body.entityTypes.map(String)
      : ['Concept'];
    const speakerLabels = Array.isArray(body.speakerLabels) && body.speakerLabels.length > 0
      ? body.speakerLabels.map(String)
      : ['[Me]', '[Other]'];
    const noteTemplate = String(body.noteTemplate ?? '## Notes\n{notes}\n');
    const defaultLanguage: CopilotLanguage = body.defaultLanguage ?? 'auto';
    const defaultModel = String(body.defaultModel ?? body.llmModel ?? 'gemini-4-hydrogen-medium');
    const recapModel = String(body.recapModel ?? 'gemini-4-neon-medium');
    const description = String(body.description ?? '');

    db.prepare(
      `INSERT INTO copilot_profiles (
        id, name, description, is_builtin, prompt_instructions,
        output_sections_json, entity_types_json, note_template,
        speaker_labels_json, default_language, default_model, recap_model,
        created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      pid,
      name,
      description,
      promptInstructions,
      JSON.stringify(outputSections),
      JSON.stringify(entityTypes),
      noteTemplate,
      JSON.stringify(speakerLabels),
      defaultLanguage,
      defaultModel,
      recapModel,
      now,
      now,
    );

    const created = mapProfileRow(getProfileRow(pid)!);

    await bridge.requestDaemon('/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(created),
    });

    return reply.code(201).send(created);
  });

  fastify.put<{ Params: { id: string } }>('/profiles/:id', async (request, reply) => {
    const existingRow = getProfileRow(request.params.id);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Profile not found', code: 'NOT_FOUND' });
    }
    const existing = mapProfileRow(existingRow);
    const patch = (request.body ?? {}) as CopilotProfileUpdateRequest;

    const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    const promptInstructions =
      patch.promptInstructions !== undefined || patch.systemPrompt !== undefined
        ? String(patch.promptInstructions ?? patch.systemPrompt ?? '').trim()
        : existing.promptInstructions;

    if (!name || !promptInstructions) {
      return reply.code(400).send({
        error: 'name and promptInstructions cannot be blank',
        code: 'VALIDATION_ERROR',
      });
    }

    const updatedAtMs = Date.now();
    const description = patch.description !== undefined ? String(patch.description) : existing.description;
    const outputSections = patch.outputSections ?? existing.outputSections;
    const entityTypes = patch.entityTypes ?? existing.entityTypes;
    const noteTemplate = patch.noteTemplate ?? existing.noteTemplate;
    const speakerLabels = patch.speakerLabels ?? existing.speakerLabels;
    const defaultLanguage = patch.defaultLanguage ?? existing.defaultLanguage;
    const defaultModel = patch.defaultModel ?? patch.llmModel ?? existing.defaultModel;
    const recapModel = patch.recapModel ?? existing.recapModel;

    db.prepare(
      `UPDATE copilot_profiles SET
         name = ?, description = ?, prompt_instructions = ?,
         output_sections_json = ?, entity_types_json = ?,
         note_template = ?, speaker_labels_json = ?,
         default_language = ?, default_model = ?, recap_model = ?,
         updated_at_ms = ?
       WHERE id = ?`,
    ).run(
      name,
      description,
      promptInstructions,
      JSON.stringify(outputSections),
      JSON.stringify(entityTypes),
      noteTemplate,
      JSON.stringify(speakerLabels),
      defaultLanguage,
      defaultModel,
      recapModel,
      updatedAtMs,
      request.params.id,
    );

    const updated = mapProfileRow(getProfileRow(request.params.id)!);
    await bridge.requestDaemon(`/profiles/${encodeURIComponent(request.params.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    });

    return reply.send(updated);
  });

  fastify.delete<{ Params: { id: string } }>('/profiles/:id', async (request, reply) => {
    const existingRow = getProfileRow(request.params.id);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Profile not found', code: 'NOT_FOUND' });
    }
    if (existingRow.is_builtin) {
      return reply.code(403).send({
        error: `Built-in profile '${request.params.id}' cannot be deleted`,
        code: 'FORBIDDEN',
      });
    }
    db.prepare(`DELETE FROM copilot_profiles WHERE id = ?`).run(request.params.id);
    await bridge.requestDaemon(`/profiles/${encodeURIComponent(request.params.id)}`, {
      method: 'DELETE',
    });
    return reply.send({ ok: true, status: 'deleted', id: request.params.id });
  });

  // Context collector
  fastify.post('/context/collect', async (request, reply) => {
    const body = (request.body ?? {}) as CopilotContextCollectRequest;
    const result = collectCopilotContext(db, vaultService, body);
    return reply.send(result);
  });

  // Entity alias deduplication
  fastify.post('/entities/dedupe', async (request, reply) => {
    const body = (request.body ?? {}) as { entities?: CopilotEntityDedupeInput[] };
    const list = Array.isArray(body.entities) ? body.entities : [];
    const results = dedupeEntitiesAgainstVault(db, list);
    return reply.send({ results, entities: results });
  });

  async function resolveOrSyncProfileRow(profileIdInput?: string): Promise<ProfileRow | undefined> {
    const profileId = String(profileIdInput ?? 'ttrpg-session').trim() || 'ttrpg-session';
    let profileRow = getProfileRow(profileId);
    if (!profileRow) {
      const dProfs = await bridge.requestDaemon<{ profiles?: Array<Record<string, unknown>> }>('/profiles');
      const found = dProfs.data?.profiles?.find((p) => String(p.id) === profileId);
      if (!found) {
        return undefined;
      }
      const now = Date.now();
      db.prepare(
        `INSERT OR IGNORE INTO copilot_profiles (
          id, name, description, is_builtin, prompt_instructions,
          output_sections_json, entity_types_json, note_template,
          speaker_labels_json, default_language, default_model, recap_model,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?, ?)`,
      ).run(
        profileId,
        String(found.name ?? profileId),
        String(found.description ?? ''),
        found.builtIn ? 1 : 0,
        String(found.promptInstructions ?? ''),
        JSON.stringify(found.outputSections ?? ['Notes', 'Cues']),
        JSON.stringify(found.entityTypes ?? ['Concept']),
        String(found.noteTemplate ?? '## Notes\n{notes}\n'),
        JSON.stringify(found.speakerLabels ?? ['[Me]', '[Other]']),
        String(found.defaultModel ?? 'gemini-4-hydrogen-medium'),
        String(found.recapModel ?? 'gemini-4-neon-medium'),
        now,
        now,
      );
      profileRow = getProfileRow(profileId);
    }
    return profileRow;
  }

  function firstMultipartField(fields: Record<string, string[]>, ...names: string[]): string | undefined {
    for (const name of names) {
      const arr = fields[name];
      if (arr && arr.length > 0 && arr[0] !== undefined) {
        return arr[0];
      }
    }
    return undefined;
  }

  function parseMultipartContextPaths(fields: Record<string, string[]>): string[] {
    const rawValues = [...(fields.contextPaths ?? []), ...(fields.contextNotePaths ?? [])];
    const out: string[] = [];
    for (const raw of rawValues) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (typeof item === 'string' && item.trim()) out.push(item.trim());
            }
            continue;
          }
        } catch {
          // fall through
        }
      }
      for (const piece of trimmed.split(/[\n,]/)) {
        if (piece.trim()) out.push(piece.trim());
      }
    }
    return out;
  }

  function parseMaxChunkSecField(raw?: string): number {
    if (!raw || !raw.trim()) return MAX_CHUNK_SECONDS;
    const num = Number(raw.trim());
    if (!Number.isFinite(num) || num <= 0) {
      throw new AudioUploadValidationError('maxChunkSec must be a positive number');
    }
    return Math.min(MAX_CHUNK_SECONDS, Math.max(0.5, num));
  }

  async function launchBatchAudioJob(
    sess: SessionRow,
    upload: StreamedMultipartUpload,
    probe: ProbedAudioMetadata,
    maxChunkSec: number,
  ): Promise<CopilotAudioUploadResponse> {
    const profileRow = getProfileRow(sess.profile_id);
    const profile = profileRow
      ? mapProfileRow(profileRow)
      : mapProfileRow(getProfileRow('ttrpg-session')!);

    const jobId = `job_${crypto.randomUUID().slice(0, 12)}`;
    let resolveDone: () => void = () => {};
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const initialProgress: CopilotAudioJobProgress = {
      jobId,
      sessionId: sess.id,
      stage: 'decoding',
      status: 'running',
      percent: 0,
      chunkIndex: 0,
      totalChunks: 0,
      filename: upload.filename,
      durationSec: probe.durationSec,
    };

    const managed: ManagedBatchJob = {
      jobId,
      sessionId: sess.id,
      daemonSessionId: sess.daemon_session_id,
      progress: initialProgress,
      cleanupTemp: upload.cleanup,
      childProc: null,
      donePromise,
      resolveDone,
      cancelRequested: false,
    };

    batchJobs.set(jobId, managed);
    latestSessionJob.set(sess.id, jobId);

    let delegatedToDaemon = false;
    if (sess.daemon_session_id) {
      const dRes = await bridge.requestDaemon<{
        jobId?: string;
        status?: string;
        error?: string;
      }>(`/sessions/${encodeURIComponent(sess.daemon_session_id)}/batch-audio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: upload.tempFilePath,
          filename: upload.filename,
          deleteSource: true,
          maxChunkSec,
          jobId,
        }),
        timeoutMs: 30_000,
      });

      if (dRes.reached && dRes.status === 202) {
        delegatedToDaemon = true;
      } else if (dRes.reached && dRes.status >= 400 && dRes.status !== 404) {
        batchJobs.delete(jobId);
        upload.cleanup();
        managed.resolveDone();
        throw new DaemonUpstreamError(
          dRes.status,
          String(dRes.data?.error ?? `Daemon rejected batch audio (${dRes.status})`),
        );
      }
    }

    if (!delegatedToDaemon) {
      const runtimeCfg = bridge.getConfig();
      const handleWorkerEvent = async (evName: string, data: Record<string, unknown>) => {
        if (evName === 'progress') {
          const nextStage = normalizeStage(data.stage ?? managed.progress.stage);
          const nextStatus = normalizeJobStatus(data.status ?? managed.progress.status);
          managed.progress = {
            ...managed.progress,
            stage: nextStage,
            status: nextStatus,
            percent: Number(data.percent ?? managed.progress.percent),
            chunkIndex: Number(data.chunkIndex ?? managed.progress.chunkIndex),
            totalChunks: Number(data.totalChunks ?? managed.progress.totalChunks),
            ...(data.durationSec !== undefined
              ? { durationSec: Number(data.durationSec) }
              : {}),
          };
          if (nextStage === 'done' || nextStatus === 'done') {
            await waitSessionNoteWrites(sess.id);
          }
          hub.emit(sess.id, 'progress', { ...managed.progress });
          return;
        }

        if (evName === 'transcript') {
          const text = String(data.text ?? '').trim();
          if (!text) return;
          const currentSess = getSessionRow(sess.id);
          const speaker = text.includes('[Party]')
            ? 'Party'
            : /^\[\d{2}:\d{2}:\d{2}\]/.test(text)
              ? 'Audio'
              : 'Me';
          db.prepare(
            `INSERT INTO copilot_transcripts (id, session_id, speaker, text, language, flushed, timestamp_ms)
             VALUES (?, ?, ?, ?, ?, 1, ?)`,
          ).run(
            `tr_${crypto.randomUUID().slice(0, 10)}`,
            sess.id,
            speaker,
            text,
            currentSess?.language ?? sess.language,
            Date.now(),
          );
          hub.emit(sess.id, 'transcript', { ...data, sessionId: sess.id });
          return;
        }

        if (evName === 'notes') {
          const md = String(data.markdown ?? '');
          if (md) {
            db.prepare(
              `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
               VALUES (?, ?, '', ?)
               ON CONFLICT(session_id) DO UPDATE SET markdown = excluded.markdown, updated_at_ms = excluded.updated_at_ms`,
            ).run(sess.id, md, Date.now());
            const latestSess = getSessionRow(sess.id);
            if (latestSess?.vault_note_path) {
              const targetNote = latestSess.vault_note_path;
              await enqueueSessionNoteWrite(sess.id, async () => {
                await writeCopilotMarkerSection(vaultService, targetNote, 'COPILOT_NOTES', md);
              });
            }
          }
          hub.emit(sess.id, 'notes', { ...data, sessionId: sess.id });
          return;
        }

        if (evName === 'cues') {
          const { cues } = persistDaemonCueAndEntityLists(db, sess.id, data.cues, undefined);
          if (cues.length > 0) {
            hub.emit(sess.id, 'cues', { cues, jobId });
          }
          return;
        }

        if (evName === 'entities') {
          const { entities } = persistDaemonCueAndEntityLists(db, sess.id, undefined, data.entities);
          if (entities.length > 0) {
            hub.emit(sess.id, 'entities', { entities, jobId });
          }
          return;
        }

        if (evName === 'recap') {
          const recapMd = String(data.markdown ?? data.recap ?? '');
          if (recapMd) {
            db.prepare(
              `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
               VALUES (?, '', ?, ?)
               ON CONFLICT(session_id) DO UPDATE SET recap_markdown = excluded.recap_markdown, updated_at_ms = excluded.updated_at_ms`,
            ).run(sess.id, recapMd, Date.now());
            const latestSess = getSessionRow(sess.id);
            if (latestSess?.vault_note_path) {
              const targetNote = latestSess.vault_note_path;
              await enqueueSessionNoteWrite(sess.id, async () => {
                await writeCopilotMarkerSection(vaultService, targetNote, 'COPILOT_RECAP', recapMd);
              });
            }
          }
          hub.emit(sess.id, 'recap', { ...data, markdown: recapMd, sessionId: sess.id });
          return;
        }

        if (evName === 'error') {
          const errMsg = String(data.message ?? data.error ?? 'Batch audio processing failed');
          managed.progress = {
            ...managed.progress,
            status: 'failed',
            error: errMsg,
          };
          managed.cleanupTemp();
          hub.emit(sess.id, 'error', {
            ...data,
            message: errMsg,
            sessionId: sess.id,
            jobId,
          });
        }
      };

      setImmediate(() => {
        if (managed.cancelRequested) {
          managed.cleanupTemp();
          managed.progress = { ...managed.progress, status: 'cancelled' };
          hub.emit(sess.id, 'progress', { ...managed.progress });
          managed.resolveDone();
          return;
        }
        startPythonBatchSubprocess({
          job: managed,
          tempDir: upload.tempDir,
          tempFilePath: upload.tempFilePath,
          filename: upload.filename,
          language: sess.language,
          maxChunkSec,
          profile,
          contextText: sess.context_text,
          whisperUrl: runtimeCfg.whisperUrl,
          agyBin: runtimeCfg.agyBin,
          onEvent: handleWorkerEvent,
        });
      });
    }

    return {
      jobId,
      sessionId: sess.id,
      status: 'running',
      filename: upload.filename,
      durationSec: probe.durationSec,
      codecName: probe.codecName,
      formatName: probe.formatName,
    };
  }

  async function cancelBatchJob(job: ManagedBatchJob): Promise<CopilotAudioCancelResponse> {
    job.cancelRequested = true;
    try {
      if (job.childProc && !job.childProc.killed) {
        try {
          job.childProc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      if (job.daemonSessionId) {
        await bridge.requestDaemon(
          `/sessions/${encodeURIComponent(job.daemonSessionId)}/jobs/${encodeURIComponent(job.jobId)}/cancel`,
          { method: 'POST', timeoutMs: 5_000 },
        );
      }
      await Promise.race([
        job.donePromise,
        new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
      ]);
    } finally {
      job.cleanupTemp();
    }
    if (job.progress.status === 'running') {
      job.progress = { ...job.progress, status: 'cancelled' };
      hub.emit(job.sessionId, 'progress', { ...job.progress });
      job.resolveDone();
    }
    return {
      jobId: job.jobId,
      sessionId: job.sessionId,
      status: job.progress.status,
      cancelled: job.progress.status === 'cancelled',
    };
  }

  // Sessions CRUD & lifecycle
  fastify.get('/sessions', async (_request, reply) => {
    const rows = db
      .prepare(`SELECT * FROM copilot_sessions ORDER BY started_at_ms DESC`)
      .all() as unknown as SessionRow[];
    return reply.send({ sessions: rows.map(mapSessionRow) });
  });

  fastify.post('/sessions', async (request, reply) => {
    const body = (request.body ?? {}) as CopilotSessionCreateRequest;
    const profileId = String(body.profileId ?? 'ttrpg-session').trim() || 'ttrpg-session';
    const profileRow = await resolveOrSyncProfileRow(profileId);
    if (!profileRow) {
      return reply.code(404).send({ error: `Unknown profile '${profileId}'`, code: 'NOT_FOUND' });
    }

    const language: CopilotLanguage = body.language ?? 'auto';
    if (
      body.audioSource !== undefined &&
      body.audioSource !== 'client_stream' &&
      body.audioSource !== 'pipewire_host' &&
      body.audioSource !== 'file_upload'
    ) {
      return reply.code(400).send({
        error: "audioSource must be 'client_stream', 'pipewire_host', or 'file_upload'",
        code: 'VALIDATION_ERROR',
      });
    }
    const audioSource: CopilotAudioSource =
      body.audioSource === 'pipewire_host'
        ? 'pipewire_host'
        : body.audioSource === 'file_upload'
          ? 'file_upload'
          : 'client_stream';
    const notePath = validateOptionalVaultNotePath(
      body.targetNotePath ?? body.notePath ?? body.vaultNotePath,
    );
    const layerId = body.layerId?.trim() || null;
    const title = String(body.title ?? '').trim() || `${profileRow.name} Session`;

    const ctxResult = collectCopilotContext(db, vaultService, {
      contextFolder: body.contextFolder,
      contextPaths: body.contextPaths,
      contextNoteIds: body.contextNoteIds,
      contextLayerIds: body.contextLayerIds,
      includeTtrpgContext: body.includeTtrpgContext,
      maxChars: body.maxChars,
    });

    const sid = `sess_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();

    let daemonSessionId: string | null = null;
    const dRes = await bridge.requestDaemon<{ sessionId?: string; error?: string }>('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId,
        language,
        title,
        audioSource,
        vadThreshold: body.vadThreshold ?? 300.0,
        contextText: ctxResult.contextText,
      }),
    });
    if (dRes.reached && dRes.status >= 400) {
      return reply
        .code(dRes.status)
        .send({ error: String(dRes.data?.error ?? 'Daemon rejected session creation') });
    }
    if (dRes.reached && dRes.status < 400 && dRes.data?.sessionId) {
      daemonSessionId = String(dRes.data.sessionId);
    }

    db.prepare(
      `INSERT INTO copilot_sessions (
        id, daemon_session_id, profile_id, title, language, audio_source,
        vault_note_path, layer_id, context_text, referenced_paths_json,
        status, started_at_ms, stopped_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)`,
    ).run(
      sid,
      daemonSessionId,
      profileId,
      title,
      language,
      audioSource,
      notePath,
      layerId,
      ctxResult.contextText,
      JSON.stringify(ctxResult.referencedPaths),
      now,
    );

    db.prepare(
      `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
       VALUES (?, '', '', ?)`,
    ).run(sid, now);

    if (daemonSessionId) {
      await startDaemonBridge(sid, daemonSessionId);
    }

    const session = mapSessionRow(getSessionRow(sid)!);
    hub.emit(sid, 'status', { sessionId: sid, status: 'active', profileId });
    return reply.code(201).send(session);
  });

  fastify.get<{ Params: { id: string } }>('/sessions/:id', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const transcriptRows = db
      .prepare(`SELECT * FROM copilot_transcripts WHERE session_id = ? ORDER BY timestamp_ms ASC`)
      .all(sess.id) as unknown as Array<{
      id: string;
      session_id: string;
      speaker: string;
      text: string;
      language: string;
      timestamp_ms: number;
    }>;
    const transcript: CopilotTranscriptSegment[] = transcriptRows.map((t) => ({
      id: t.id,
      sessionId: t.session_id,
      speaker: t.speaker,
      text: t.text,
      language: t.language,
      timestampMs: Number(t.timestamp_ms),
    }));
    const cues = (
      db
        .prepare(`SELECT * FROM copilot_cues WHERE session_id = ? AND is_dismissed = 0 ORDER BY created_at_ms ASC`)
        .all(sess.id) as unknown as CueRow[]
    ).map(mapCueRow);
    const entities = (
      db
        .prepare(`SELECT * FROM copilot_entities WHERE session_id = ? ORDER BY created_at_ms ASC`)
        .all(sess.id) as unknown as EntityRow[]
    ).map(mapEntityRow);
    const notesLog = db
      .prepare(`SELECT markdown, recap_markdown FROM copilot_notes_log WHERE session_id = ?`)
      .get(sess.id) as { markdown: string; recap_markdown: string } | undefined;

    const latestJobId = latestSessionJob.get(sess.id);
    const latestJob = latestJobId ? batchJobs.get(latestJobId)?.progress ?? null : null;

    return reply.send({
      session: mapSessionRow(sess),
      transcript,
      notes: notesLog?.markdown ?? '',
      recapMarkdown: notesLog?.recap_markdown ?? '',
      cues,
      entities,
      activeJob: latestJob,
    });
  });

  // Multipart audio upload onto an existing Copilot session (up to 500 MiB streaming)
  fastify.post<{ Params: { id: string } }>('/sessions/:id/upload-audio', async (request, reply) => {
    const upload = await receiveMultipartAudioStream(request);
    try {
      const sess = getSessionRow(request.params.id);
      if (!sess) {
        upload.cleanup();
        return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
      }
      if (sess.status !== 'active') {
        upload.cleanup();
        return reply.code(409).send({ error: 'Session is stopped', code: 'SESSION_STOPPED' });
      }

      const overrideNoteRaw = firstMultipartField(
        upload.fields,
        'targetNotePath',
        'notePath',
        'vaultNotePath',
      );
      const overrideNotePath =
        overrideNoteRaw !== undefined ? validateOptionalVaultNotePath(overrideNoteRaw) : undefined;
      const overrideLayerId = firstMultipartField(upload.fields, 'layerId');
      const overrideLanguage = firstMultipartField(upload.fields, 'language') as
        | CopilotLanguage
        | undefined;
      const maxChunkSec = parseMaxChunkSecField(firstMultipartField(upload.fields, 'maxChunkSec'));

      const probe = await probeAudioFileWithFfprobe(upload.tempFilePath);

      if (
        overrideNotePath !== undefined ||
        (overrideLayerId !== undefined && overrideLayerId.trim()) ||
        (overrideLanguage && ['auto', 'es', 'en'].includes(overrideLanguage))
      ) {
        const nextNote = overrideNotePath !== undefined ? overrideNotePath : sess.vault_note_path;
        const nextLayer =
          overrideLayerId !== undefined ? overrideLayerId.trim() || null : sess.layer_id;
        const nextLang =
          overrideLanguage && ['auto', 'es', 'en'].includes(overrideLanguage)
            ? overrideLanguage
            : sess.language;
        db.prepare(
          `UPDATE copilot_sessions SET vault_note_path = ?, layer_id = ?, language = ? WHERE id = ?`,
        ).run(nextNote, nextLayer, nextLang, sess.id);
      }

      const refreshedSess = getSessionRow(sess.id)!;
      const response = await launchBatchAudioJob(refreshedSess, upload, probe, maxChunkSec);
      return reply.code(202).send(response);
    } catch (err) {
      upload.cleanup();
      throw err;
    }
  });

  // Auto-session multipart audio upload & batch analysis (up to 500 MiB streaming)
  fastify.post('/analyze-audio', async (request: FastifyRequest, reply: FastifyReply) => {
    const upload = await receiveMultipartAudioStream(request);
    try {
      const profileId =
        firstMultipartField(upload.fields, 'profileId')?.trim() || 'ttrpg-session';
      const profileRow = await resolveOrSyncProfileRow(profileId);
      if (!profileRow) {
        upload.cleanup();
        return reply
          .code(404)
          .send({ error: `Unknown profile '${profileId}'`, code: 'NOT_FOUND' });
      }

      const rawLang = firstMultipartField(upload.fields, 'language')?.trim() || 'auto';
      const language: CopilotLanguage =
        rawLang === 'es' || rawLang === 'en' ? rawLang : 'auto';
      const notePath = validateOptionalVaultNotePath(
        firstMultipartField(upload.fields, 'targetNotePath', 'notePath', 'vaultNotePath'),
      );
      const layerId = firstMultipartField(upload.fields, 'layerId')?.trim() || null;
      const contextFolder = firstMultipartField(upload.fields, 'contextFolder')?.trim() || undefined;
      const contextPaths = parseMultipartContextPaths(upload.fields);
      const rawIncludeTtrpg = firstMultipartField(upload.fields, 'includeTtrpgContext');
      const includeTtrpgContext =
        rawIncludeTtrpg !== undefined
          ? rawIncludeTtrpg === 'true' || rawIncludeTtrpg === '1'
          : undefined;
      const rawMaxChars = firstMultipartField(upload.fields, 'maxChars');
      const maxChars = rawMaxChars ? Number(rawMaxChars) || undefined : undefined;
      const maxChunkSec = parseMaxChunkSecField(firstMultipartField(upload.fields, 'maxChunkSec'));

      // Validate audio stream with ffprobe BEFORE creating a session in SQLite
      const probe = await probeAudioFileWithFfprobe(upload.tempFilePath);

      const title =
        firstMultipartField(upload.fields, 'title')?.trim() ||
        `${profileRow.name}: ${upload.filename}`;

      const ctxResult = collectCopilotContext(db, vaultService, {
        contextFolder,
        contextPaths,
        contextLayerIds: layerId ? [layerId] : undefined,
        includeTtrpgContext,
        maxChars,
      });

      const sid = `sess_${crypto.randomUUID().slice(0, 12)}`;
      const now = Date.now();

      let daemonSessionId: string | null = null;
      const dRes = await bridge.requestDaemon<{ sessionId?: string; error?: string }>('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profileId,
          language,
          title,
          audioSource: 'file_upload',
          contextText: ctxResult.contextText,
        }),
      });
      if (dRes.reached && dRes.status < 400 && dRes.data?.sessionId) {
        daemonSessionId = String(dRes.data.sessionId);
      }

      db.prepare(
        `INSERT INTO copilot_sessions (
          id, daemon_session_id, profile_id, title, language, audio_source,
          vault_note_path, layer_id, context_text, referenced_paths_json,
          status, started_at_ms, stopped_at_ms
        ) VALUES (?, ?, ?, ?, ?, 'file_upload', ?, ?, ?, ?, 'active', ?, NULL)`,
      ).run(
        sid,
        daemonSessionId,
        profileId,
        title,
        language,
        notePath,
        layerId,
        ctxResult.contextText,
        JSON.stringify(ctxResult.referencedPaths),
        now,
      );

      db.prepare(
        `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
         VALUES (?, '', '', ?)`,
      ).run(sid, now);

      if (daemonSessionId) {
        await startDaemonBridge(sid, daemonSessionId);
      }

      const sessRow = getSessionRow(sid)!;
      const response = await launchBatchAudioJob(sessRow, upload, probe, maxChunkSec);
      return reply.code(202).send(response);
    } catch (err) {
      upload.cleanup();
      throw err;
    }
  });

  // Batch audio job status & cancel endpoints
  fastify.get<{ Params: { id: string; jobId: string } }>(
    '/sessions/:id/jobs/:jobId',
    async (request, reply) => {
      const job = batchJobs.get(request.params.jobId);
      if (!job || job.sessionId !== request.params.id) {
        return reply.code(404).send({ error: 'Audio job not found', code: 'NOT_FOUND' });
      }
      return reply.send(job.progress);
    },
  );

  fastify.get<{ Params: { jobId: string } }>('/jobs/:jobId', async (request, reply) => {
    const job = batchJobs.get(request.params.jobId);
    if (!job) {
      return reply.code(404).send({ error: 'Audio job not found', code: 'NOT_FOUND' });
    }
    return reply.send(job.progress);
  });

  const handleCancelJob = async (
    jobId: string,
    expectedSessionId: string | null,
    reply: FastifyReply,
  ) => {
    const job = batchJobs.get(jobId);
    if (!job || (expectedSessionId && job.sessionId !== expectedSessionId)) {
      return reply.code(404).send({ error: 'Audio job not found', code: 'NOT_FOUND' });
    }
    const res = await cancelBatchJob(job);
    return reply.send(res);
  };

  fastify.post<{ Params: { id: string; jobId: string } }>(
    '/sessions/:id/jobs/:jobId/cancel',
    async (request, reply) => handleCancelJob(request.params.jobId, request.params.id, reply),
  );

  fastify.delete<{ Params: { id: string; jobId: string } }>(
    '/sessions/:id/jobs/:jobId',
    async (request, reply) => handleCancelJob(request.params.jobId, request.params.id, reply),
  );

  fastify.post<{ Params: { jobId: string } }>('/jobs/:jobId/cancel', async (request, reply) =>
    handleCancelJob(request.params.jobId, null, reply),
  );

  // WebSocket binary client-to-server audio streaming (strictly in-memory!)
  fastify.get<{ Params: { id: string } }>(
    '/sessions/:id/audio',
    { websocket: true },
    (socket, request) => {
      const sess = getSessionRow(request.params.id);
      if (!sess) {
        socket.send(JSON.stringify({ type: 'error', error: 'Session not found' }));
        socket.close(1008, 'Session not found');
        return;
      }

      socket.send(
        JSON.stringify({ type: 'status', sessionId: sess.id, status: sess.status }),
      );

      let pending: Promise<void> = Promise.resolve();
      socket.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
        if (!isBinary) {
          try {
            const msg = JSON.parse(data.toString()) as { type?: string };
            if (msg.type === 'ping') {
              socket.send(JSON.stringify({ type: 'pong' }));
            }
          } catch {
            // ignore malformed control frame
          }
          return;
        }
        const chunkBuf = Array.isArray(data)
          ? Buffer.concat(data)
          : data instanceof ArrayBuffer
            ? Buffer.from(data)
            : Buffer.from(data);

        const extracted = extractPcmInMemory(chunkBuf, 'application/octet-stream');
        if (!extracted.ok) {
          socket.send(JSON.stringify({ type: 'error', error: extracted.error }));
          return;
        }

        pending = pending
          .then(async () => {
            const latestSess = getSessionRow(sess.id);
            if (!latestSess) return;
            if (latestSess.status !== 'active') {
              if (socket.readyState === 1) {
                socket.send(
                  JSON.stringify({ type: 'error', status: 409, error: 'Session is stopped' }),
                );
              }
              return;
            }
            const res = await processInMemoryAudio(latestSess, extracted.pcm);
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'ack', status: res.status, ...res.payload }));
            }
          })
          .catch((err) => {
            if (socket.readyState === 1) {
              socket.send(
                JSON.stringify({
                  type: 'error',
                  status: 500,
                  error: err instanceof Error ? err.message : String(err),
                }),
              );
            }
          });
      });
    },
  );

  // HTTP audio fallback (binary PCM, WAV, or base64 JSON — strictly in-memory!)
  fastify.addContentTypeParser(
    ['application/octet-stream', 'audio/wav', 'audio/pcm', 'audio/x-wav'],
    { parseAs: 'buffer' },
    (_req, body, done) => {
      done(null, body);
    },
  );

  fastify.post<{ Params: { id: string } }>('/sessions/:id/audio', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    if (sess.status !== 'active') {
      return reply.code(409).send({ error: 'Session is stopped', code: 'SESSION_STOPPED' });
    }
    const contentType = String(request.headers['content-type'] ?? '');
    const rawBuf = Buffer.isBuffer(request.body)
      ? request.body
      : Buffer.from(typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {}));

    const extracted = extractPcmInMemory(rawBuf, contentType);
    if (!extracted.ok) {
      return reply.code(400).send({ error: extracted.error, code: 'INVALID_AUDIO' });
    }

    const result = await processInMemoryAudio(sess, extracted.pcm);
    return reply.code(result.status).send(result.payload);
  });

  // Flush session notes & write marker-bounded vault Markdown
  fastify.post<{ Params: { id: string } }>('/sessions/:id/flush', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const body = (request.body ?? {}) as { targetNotePath?: string; notePath?: string };
    const targetPath = validateOptionalVaultNotePath(
      body.targetNotePath ?? body.notePath ?? sess.vault_note_path,
    );
    const bridgeHandle = daemonBridges.get(sess.id);

    if (sess.daemon_session_id) {
      const dRes = await bridge.requestDaemon<{
        notes?: string;
        cues?: unknown;
        entities?: unknown;
        error?: string;
      }>(`/sessions/${encodeURIComponent(sess.daemon_session_id)}/flush`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        timeoutMs: 150_000,
      });
      if (dRes.reached) {
        if (dRes.status >= 400) {
          const errMsg = String(dRes.data?.error ?? `Daemon flush error ${dRes.status}`);
          if (!bridgeHandle?.isConnected()) {
            hub.emit(sess.id, 'error', { message: errMsg, statusCode: dRes.status });
          }
          return reply.code(dRes.status).send({ error: errMsg, code: 'UPSTREAM_ERROR' });
        }
        await bridgeHandle?.waitIdle(60);
        const { cues, entities } = persistDaemonCueAndEntityLists(
          db,
          sess.id,
          dRes.data?.cues,
          dRes.data?.entities,
        );
        const logRow = db
          .prepare(`SELECT markdown FROM copilot_notes_log WHERE session_id = ?`)
          .get(sess.id) as { markdown: string } | undefined;
        const notesMd = String(dRes.data?.notes ?? '') || logRow?.markdown || '- (no transcript yet)';
        db.prepare(
          `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
           VALUES (?, ?, '', ?)
           ON CONFLICT(session_id) DO UPDATE SET markdown = excluded.markdown, updated_at_ms = excluded.updated_at_ms`,
        ).run(sess.id, notesMd, Date.now());
        if (targetPath) {
          await writeCopilotMarkerSection(vaultService, targetPath, 'COPILOT_NOTES', notesMd);
        }
        if (!bridgeHandle?.isConnected()) {
          hub.emit(sess.id, 'notes', { markdown: notesMd, flushed: true });
          if (cues.length > 0) hub.emit(sess.id, 'cues', { cues });
          if (entities.length > 0) hub.emit(sess.id, 'entities', { entities });
        }
        return reply.send({
          status: 'flushed',
          notes: notesMd,
          cues,
          entities,
          targetNotePath: targetPath,
        });
      }
    }

    // Server-only mode: analyze unflushed transcripts via agy --json-schema
    const profileRow = getProfileRow(sess.profile_id);
    const profile = profileRow ? mapProfileRow(profileRow) : null;
    const logRow = db
      .prepare(`SELECT markdown FROM copilot_notes_log WHERE session_id = ?`)
      .get(sess.id) as { markdown: string } | undefined;
    const unflushed = db
      .prepare(
        `SELECT id, text FROM copilot_transcripts WHERE session_id = ? AND flushed = 0 ORDER BY timestamp_ms ASC`,
      )
      .all(sess.id) as unknown as Array<{ id: string; text: string }>;

    let notesMd = logRow?.markdown || '';
    let cuesOut: CopilotCue[];
    let entitiesOut: CopilotEntity[];

    if (unflushed.length > 0) {
      let analysis;
      try {
        analysis = await bridge.invokeAgyBatch(
          {
            name: profile?.name ?? sess.profile_id,
            promptInstructions: profile?.promptInstructions ?? 'Extract concise notes, cues, and entities.',
            outputSections: profile?.outputSections ?? ['Notes', 'Cues'],
            entityTypes: profile?.entityTypes ?? ['Concept'],
            speakerLabels: profile?.speakerLabels ?? ['[Me]', '[Other]'],
            defaultModel: profile?.defaultModel ?? 'gemini-4-hydrogen-medium',
          },
          unflushed.map((r) => r.text),
          sess.context_text,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = err instanceof DaemonUpstreamError ? err.statusCode : 502;
        hub.emit(sess.id, 'error', { message: msg, statusCode: code });
        throw err;
      }

      const mergedLines = notesMd
        .split('\n')
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);
      for (const ln of analysis.notes.split('\n')) {
        if (ln.trim() && !mergedLines.includes(ln)) {
          mergedLines.push(ln);
        }
      }
      notesMd = mergedLines.join('\n') || '- (no transcript yet)';
      const persisted = persistDaemonCueAndEntityLists(db, sess.id, analysis.cues, analysis.entities);
      cuesOut = persisted.cues;
      entitiesOut = persisted.entities;
      db.prepare(`UPDATE copilot_transcripts SET flushed = 1 WHERE session_id = ? AND flushed = 0`).run(
        sess.id,
      );
    } else {
      notesMd = notesMd || '- (no transcript yet)';
      const existing = persistDaemonCueAndEntityLists(db, sess.id, [], []);
      cuesOut = existing.cues;
      entitiesOut = existing.entities;
    }

    const now = Date.now();
    db.prepare(
      `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
       VALUES (?, ?, '', ?)
       ON CONFLICT(session_id) DO UPDATE SET markdown = excluded.markdown, updated_at_ms = excluded.updated_at_ms`,
    ).run(sess.id, notesMd, now);

    if (targetPath) {
      await writeCopilotMarkerSection(vaultService, targetPath, 'COPILOT_NOTES', notesMd);
    }

    hub.emit(sess.id, 'notes', { markdown: notesMd, flushed: true });
    if (cuesOut.length > 0) hub.emit(sess.id, 'cues', { cues: cuesOut });
    if (entitiesOut.length > 0) hub.emit(sess.id, 'entities', { entities: entitiesOut });

    return reply.send({
      status: 'flushed',
      notes: notesMd,
      cues: cuesOut,
      entities: entitiesOut,
      targetNotePath: targetPath,
    });
  });

  // Cues endpoints
  fastify.get<{ Params: { id: string } }>('/sessions/:id/cues', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const cues = (
      db
        .prepare(`SELECT * FROM copilot_cues WHERE session_id = ? AND is_dismissed = 0 ORDER BY created_at_ms ASC`)
        .all(sess.id) as unknown as CueRow[]
    ).map(mapCueRow);
    return reply.send({ cues });
  });

  fastify.patch<{ Params: { id: string; cueId: string } }>(
    '/sessions/:id/cues/:cueId',
    async (request, reply) => {
      const row = db
        .prepare(`SELECT * FROM copilot_cues WHERE id = ? AND session_id = ?`)
        .get(request.params.cueId, request.params.id) as CueRow | undefined;
      if (!row) {
        return reply.code(404).send({ error: 'Cue not found', code: 'NOT_FOUND' });
      }
      const body = (request.body ?? {}) as {
        pinned?: boolean;
        isPinned?: boolean;
        dismissed?: boolean;
        isDismissed?: boolean;
      };
      const nextPinned =
        body.pinned !== undefined || body.isPinned !== undefined
          ? Boolean(body.pinned ?? body.isPinned)
          : Boolean(row.is_pinned);
      const nextDismissed =
        body.dismissed !== undefined || body.isDismissed !== undefined
          ? Boolean(body.dismissed ?? body.isDismissed)
          : Boolean(row.is_dismissed);

      db.prepare(
        `UPDATE copilot_cues SET is_pinned = ?, is_dismissed = ? WHERE id = ? AND session_id = ?`,
      ).run(nextPinned ? 1 : 0, nextDismissed ? 1 : 0, request.params.cueId, request.params.id);

      const updated = mapCueRow(
        db
          .prepare(`SELECT * FROM copilot_cues WHERE id = ? AND session_id = ?`)
          .get(request.params.cueId, request.params.id) as unknown as CueRow,
      );
      return reply.send({ cue: updated, ...updated });
    },
  );

  fastify.delete<{ Params: { id: string; cueId: string } }>(
    '/sessions/:id/cues/:cueId',
    async (request, reply) => {
      const row = db
        .prepare(`SELECT id FROM copilot_cues WHERE id = ? AND session_id = ?`)
        .get(request.params.cueId, request.params.id);
      if (!row) {
        return reply.code(404).send({ error: 'Cue not found', code: 'NOT_FOUND' });
      }
      db.prepare(`UPDATE copilot_cues SET is_dismissed = 1 WHERE id = ? AND session_id = ?`).run(
        request.params.cueId,
        request.params.id,
      );
      return reply.send({ ok: true, id: request.params.cueId });
    },
  );

  // 1-Click Mind Space Entity Note & Canvas Node Creation
  fastify.post<{ Params: { id: string; entityId: string } }>(
    '/sessions/:id/entities/:entityId/create-node',
    async (request, reply) => {
      const sess = getSessionRow(request.params.id);
      if (!sess) {
        return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
      }
      const body = (request.body ?? {}) as CopilotCreateNodeRequest;
      let existingEntity: EntityRow | undefined;
      if (request.params.entityId !== 'new') {
        existingEntity = db
          .prepare(`SELECT * FROM copilot_entities WHERE id = ? AND session_id = ?`)
          .get(request.params.entityId, sess.id) as EntityRow | undefined;
      }

      const name = String(body.name ?? existingEntity?.name ?? '').trim();
      if (!name) {
        return reply.code(400).send({ error: 'Entity name is required', code: 'VALIDATION_ERROR' });
      }
      const entityType = String(
        body.type ?? body.entityType ?? existingEntity?.entity_type ?? 'Concept',
      );
      const summary = String(body.summary ?? existingEntity?.summary ?? '');
      const aliases = body.aliases
        ? body.aliases.map(String)
        : existingEntity
          ? (JSON.parse(existingEntity.aliases_json) as string[])
          : [];

      const res = await createMindspaceNodeForEntity(db, vaultService, {
        sessionId: sess.id,
        entityId: request.params.entityId,
        name,
        entityType,
        summary,
        aliases,
        layerId: body.layerId ?? sess.layer_id,
        explicitNotePath: body.notePath,
      });

      return reply.code(201).send({
        id: String(res.node.id),
        nodeId: String(res.node.id),
        notePath: res.notePath,
        created: res.created,
        entity: res.entity,
        node: res.node,
      });
    },
  );

  // Mid-session Ask bar
  fastify.post<{ Params: { id: string } }>('/sessions/:id/ask', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const body = (request.body ?? {}) as CopilotAskRequest;
    const question = String(body.question ?? '').trim();
    if (!question) {
      return reply.code(400).send({ error: 'question is required', code: 'VALIDATION_ERROR' });
    }

    const ctx = collectCopilotContext(db, vaultService, {
      contextPaths: body.contextPaths ?? body.contextNotePaths,
      contextNoteIds: body.contextNoteIds,
      contextLayerIds: body.contextLayerIds,
      includeTtrpgContext: body.includeTtrpgContext,
      maxChars: body.maxChars,
    });
    const combinedCtx = [sess.context_text, ctx.contextText].filter(Boolean).join('\n\n');
    const referencedPaths = Array.from(
      new Set([
        ...(JSON.parse(sess.referenced_paths_json) as string[]),
        ...ctx.referencedPaths,
      ]),
    );

    const profileRow = getProfileRow(sess.profile_id);
    const model = profileRow?.default_model ?? 'gemini-4-hydrogen-medium';
    const bridgeHandle = daemonBridges.get(sess.id);
    let answer = '';
    let fromDaemonBridge = false;

    if (sess.daemon_session_id) {
      const dRes = await bridge.requestDaemon<{ answer?: string; error?: string }>(
        `/sessions/${encodeURIComponent(sess.daemon_session_id)}/ask`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question, contextText: combinedCtx }),
          timeoutMs: 150_000,
        },
      );
      if (dRes.reached) {
        if (dRes.status >= 400) {
          const errMsg = String(dRes.data?.error ?? `Daemon ask error ${dRes.status}`);
          if (!bridgeHandle?.isConnected()) {
            hub.emit(sess.id, 'error', { message: errMsg, statusCode: dRes.status });
          }
          return reply.code(dRes.status).send({ error: errMsg, code: 'UPSTREAM_ERROR' });
        }
        if (dRes.status === 200 && dRes.data?.answer) {
          answer = String(dRes.data.answer);
          fromDaemonBridge = Boolean(bridgeHandle?.isConnected());
        }
      }
    }

    if (!answer) {
      const trRows = db
        .prepare(`SELECT text FROM copilot_transcripts WHERE session_id = ? ORDER BY timestamp_ms DESC LIMIT 12`)
        .all(sess.id) as unknown as Array<{ text: string }>;
      const recent = trRows.reverse().map((r) => r.text).join('\n');
      const prompt =
        `You are a concise live copilot (${profileRow?.name ?? sess.profile_id}). Do not invoke tools.\n` +
        (combinedCtx ? `Context:\n${combinedCtx}\n\n` : '') +
        (recent ? `Recent transcript:\n${recent}\n\n` : '') +
        `Question: ${question}`;
      try {
        answer = await bridge.invokeAgy(prompt, { model, timeoutMs: 120_000 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = err instanceof DaemonUpstreamError ? err.statusCode : 502;
        hub.emit(sess.id, 'error', { message: msg, statusCode: code });
        throw err;
      }
    }

    const createdAtMs = Date.now();
    if (!fromDaemonBridge) {
      hub.emit(sess.id, 'ask', { question, answer, referencedPaths, createdAtMs });
    }
    return reply.send({ question, answer, model, referencedPaths, createdAtMs });
  });

  // Recap generation + marker-bounded vault Markdown write
  fastify.post<{ Params: { id: string } }>('/sessions/:id/recap', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const body = (request.body ?? {}) as CopilotRecapRequest;
    const targetPath = validateOptionalVaultNotePath(
      body.targetNotePath ?? body.notePath ?? sess.vault_note_path,
    );

    const profileRow = getProfileRow(sess.profile_id);
    const model = profileRow?.recap_model ?? 'gemini-4-neon-medium';
    const bridgeHandle = daemonBridges.get(sess.id);
    let recapMarkdown = '';
    let fromDaemonBridge = false;

    if (sess.daemon_session_id) {
      const dRes = await bridge.requestDaemon<{
        recap?: string;
        recapMarkdown?: string;
        error?: string;
      }>(`/sessions/${encodeURIComponent(sess.daemon_session_id)}/recap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        timeoutMs: 200_000,
      });
      if (dRes.reached) {
        if (dRes.status >= 400) {
          const errMsg = String(dRes.data?.error ?? `Daemon recap error ${dRes.status}`);
          if (!bridgeHandle?.isConnected()) {
            hub.emit(sess.id, 'error', { message: errMsg, statusCode: dRes.status });
          }
          return reply.code(dRes.status).send({ error: errMsg, code: 'UPSTREAM_ERROR' });
        }
        if (dRes.status === 200 && (dRes.data?.recap || dRes.data?.recapMarkdown)) {
          recapMarkdown = String(dRes.data.recap ?? dRes.data.recapMarkdown);
          fromDaemonBridge = Boolean(bridgeHandle?.isConnected());
        }
      }
    }

    if (!recapMarkdown) {
      const logRow = db
        .prepare(`SELECT markdown FROM copilot_notes_log WHERE session_id = ?`)
        .get(sess.id) as { markdown: string } | undefined;
      const trRows = db
        .prepare(`SELECT text FROM copilot_transcripts WHERE session_id = ? ORDER BY timestamp_ms ASC`)
        .all(sess.id) as unknown as Array<{ text: string }>;
      const notes = logRow?.markdown || '';
      const transcript = trRows.map((r) => r.text).join('\n');
      const sections = profileRow
        ? (JSON.parse(profileRow.output_sections_json) as string[]).join(', ')
        : 'Summary, Key Points, Next Steps';
      const prompt =
        `Write a structured Markdown session recap for profile '${profileRow?.name ?? sess.profile_id}' ` +
        `with sections (${sections}). Do not invoke tools.\n\n` +
        (sess.context_text ? `Context:\n${sess.context_text}\n\n` : '') +
        `Notes:\n${notes}\n\nTranscript:\n${transcript}\n`;
      try {
        recapMarkdown = await bridge.invokeAgy(prompt, { model, timeoutMs: 180000 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = err instanceof DaemonUpstreamError ? err.statusCode : 502;
        hub.emit(sess.id, 'error', { message: msg, statusCode: code });
        throw err;
      }
    }

    const createdAtMs = Date.now();
    db.prepare(
      `INSERT INTO copilot_notes_log (session_id, markdown, recap_markdown, updated_at_ms)
       VALUES (?, '', ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET recap_markdown = excluded.recap_markdown, updated_at_ms = excluded.updated_at_ms`,
    ).run(sess.id, recapMarkdown, createdAtMs);

    if (targetPath) {
      await writeCopilotMarkerSection(vaultService, targetPath, 'COPILOT_RECAP', recapMarkdown);
    }

    if (!fromDaemonBridge) {
      hub.emit(sess.id, 'recap', { markdown: recapMarkdown, createdAtMs });
    }
    return reply.send({ recap: recapMarkdown, recapMarkdown, model, createdAtMs });
  });

  // Stop session
  fastify.post<{ Params: { id: string } }>('/sessions/:id/stop', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }
    const sessionJobs = Array.from(batchJobs.values()).filter(
      (j) => j.sessionId === sess.id && j.progress.status === 'running',
    );
    for (const j of sessionJobs) {
      await cancelBatchJob(j);
    }
    const bridgeHandle = daemonBridges.get(sess.id);
    if (bridgeHandle) {
      bridgeHandle.abort.abort();
      daemonBridges.delete(sess.id);
    }
    const stoppedAtMs = Date.now();
    db.prepare(`UPDATE copilot_sessions SET status = 'stopped', stopped_at_ms = ? WHERE id = ?`).run(
      stoppedAtMs,
      sess.id,
    );
    if (sess.daemon_session_id) {
      await bridge.requestDaemon(`/sessions/${encodeURIComponent(sess.daemon_session_id)}/stop`, {
        method: 'POST',
      });
    }
    hub.emit(sess.id, 'status', { sessionId: sess.id, status: 'stopped' });
    return reply.send({ id: sess.id, sessionId: sess.id, status: 'stopped', stoppedAtMs });
  });

  // SSE event stream (hijacked raw response with security headers intact)
  fastify.get<{ Params: { id: string } }>('/sessions/:id/events', async (request, reply) => {
    const sess = getSessionRow(request.params.id);
    if (!sess) {
      return reply.code(404).send({ error: 'Session not found', code: 'NOT_FOUND' });
    }

    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    };
    const replyHeaders = reply.getHeaders();
    const acao = replyHeaders['access-control-allow-origin'];
    if (typeof acao === 'string' && acao) {
      headers['Access-Control-Allow-Origin'] = acao;
    }
    const vary = replyHeaders['vary'];
    if (typeof vary === 'string' && vary) {
      headers['Vary'] = vary;
    } else if (Array.isArray(vary) && vary.length > 0) {
      headers['Vary'] = vary.join(', ');
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, headers);

    const writeEvent = (eventName: string, data: unknown) => {
      if (raw.writableEnded || raw.destroyed) return;
      try {
        raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // ignore closed socket
      }
    };

    writeEvent('status', { sessionId: sess.id, status: sess.status });

    const latestJobId = latestSessionJob.get(sess.id);
    const latestJob = latestJobId ? batchJobs.get(latestJobId) : undefined;
    if (latestJob) {
      writeEvent('progress', latestJob.progress);
      if (latestJob.progress.status === 'failed' && latestJob.progress.error) {
        writeEvent('error', {
          message: latestJob.progress.error,
          jobId: latestJob.jobId,
          sessionId: sess.id,
        });
      }
    }

    const trRows = db
      .prepare(`SELECT text FROM copilot_transcripts WHERE session_id = ? ORDER BY timestamp_ms ASC`)
      .all(sess.id) as unknown as Array<{ text: string }>;
    for (const tr of trRows) {
      writeEvent('transcript', { text: tr.text });
    }

    const logRow = db
      .prepare(`SELECT markdown, recap_markdown FROM copilot_notes_log WHERE session_id = ?`)
      .get(sess.id) as { markdown: string; recap_markdown: string } | undefined;
    if (logRow?.markdown) {
      writeEvent('notes', { markdown: logRow.markdown });
    }
    if (logRow?.recap_markdown) {
      writeEvent('recap', { markdown: logRow.recap_markdown });
    }

    const cues = (
      db
        .prepare(`SELECT * FROM copilot_cues WHERE session_id = ? AND is_dismissed = 0 ORDER BY created_at_ms ASC`)
        .all(sess.id) as unknown as CueRow[]
    ).map(mapCueRow);
    if (cues.length > 0) {
      writeEvent('cues', { cues });
    }

    const entities = (
      db
        .prepare(`SELECT * FROM copilot_entities WHERE session_id = ? ORDER BY created_at_ms ASC`)
        .all(sess.id) as unknown as EntityRow[]
    ).map(mapEntityRow);
    if (entities.length > 0) {
      writeEvent('entities', { entities });
    }

    const keepalive = setInterval(() => {
      if (raw.writableEnded || raw.destroyed) {
        clearInterval(keepalive);
        return;
      }
      try {
        raw.write(': keepalive\n\n');
      } catch {
        clearInterval(keepalive);
      }
    }, 500);
    keepalive.unref?.();

    const cleanup = () => {
      clearInterval(keepalive);
      hub.remove(sess.id, raw, cleanup);
      if (!raw.writableEnded) {
        raw.end();
      }
    };

    hub.add(sess.id, raw, cleanup);

    request.raw.on('close', cleanup);
  });
}
