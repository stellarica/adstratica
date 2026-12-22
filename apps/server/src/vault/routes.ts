import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { JsonCanvasDocument } from '@adstratica/shared';
import { VaultPathError, VaultService, VaultValidationError } from './syncService.js';

const putNoteSchema = z.object({
  rawMarkdown: z.string(),
});

const putCanvasSchema = z.object({
  nodes: z.array(z.record(z.string(), z.unknown())).optional(),
  edges: z.array(z.record(z.string(), z.unknown())).optional(),
}).passthrough();

export function registerVaultRoutes(
  fastify: FastifyInstance,
  deps: { vaultService: VaultService },
): void {
  const { vaultService } = deps;

  fastify.get('/api/v1/vault/notes', async (_request, reply) => {
    return reply.send({ notes: vaultService.listNotes(), vaultDir: vaultService.getVaultDir() });
  });

  fastify.get<{ Params: { '*': string } }>('/api/v1/vault/notes/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const note = vaultService.getNote(relPath);
      if (!note) {
        return reply.code(404).send({ error: 'Note not found', code: 'NOT_FOUND' });
      }
      return reply.send(note);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.put<{ Params: { '*': string } }>('/api/v1/vault/notes/*', async (request, reply) => {
    const parsed = putNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid note payload', code: 'VALIDATION_ERROR' });
    }
    try {
      const relPath = request.params['*'];
      const note = await vaultService.upsertNote(relPath, parsed.data.rawMarkdown);
      return reply.send(note);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.delete<{ Params: { '*': string } }>('/api/v1/vault/notes/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const deleted = await vaultService.deleteNote(relPath);
      if (!deleted) {
        return reply.code(404).send({ error: 'Note not found', code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.get<{ Querystring: { q?: string } }>('/api/v1/vault/search', async (request, reply) => {
    const q = request.query.q ?? '';
    return reply.send({ results: vaultService.searchNotes(q) });
  });

  fastify.get('/api/v1/vault/canvases', async (_request, reply) => {
    return reply.send({ canvases: vaultService.listCanvases() });
  });

  fastify.get<{ Params: { '*': string } }>('/api/v1/vault/canvases/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const canvas = vaultService.getCanvas(relPath);
      if (!canvas) {
        return reply.code(404).send({ error: 'Canvas not found', code: 'NOT_FOUND' });
      }
      return reply.send(canvas);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.put<{ Params: { '*': string } }>('/api/v1/vault/canvases/*', async (request, reply) => {
    const parsed = putCanvasSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid canvas payload', code: 'VALIDATION_ERROR' });
    }
    try {
      const relPath = request.params['*'];
      const canvas = await vaultService.upsertCanvas(relPath, parsed.data as JsonCanvasDocument);
      return reply.send(canvas);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.delete<{ Params: { '*': string } }>('/api/v1/vault/canvases/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const deleted = await vaultService.deleteCanvas(relPath);
      if (!deleted) {
        return reply.code(404).send({ error: 'Canvas not found', code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.get('/api/v1/vault/diagrams', async (_request, reply) => {
    return reply.send({ diagrams: vaultService.listDiagrams() });
  });

  fastify.get<{ Params: { '*': string } }>('/api/v1/vault/diagrams/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const diagram = vaultService.getDiagram(relPath);
      if (!diagram) {
        return reply.code(404).send({ error: 'Diagram not found', code: 'NOT_FOUND' });
      }
      return reply.send(diagram);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.put<{ Params: { '*': string } }>('/api/v1/vault/diagrams/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const body = request.body as Record<string, unknown> | null;
      const docCandidate =
        body && typeof body === 'object' && 'doc' in body && body.doc && typeof body.doc === 'object'
          ? body.doc
          : body;
      const diagram = await vaultService.upsertDiagram(relPath, docCandidate);
      return reply.send(diagram);
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      if (err instanceof VaultValidationError) {
        return reply.code(400).send({ error: err.message, code: 'VALIDATION_ERROR' });
      }
      throw err;
    }
  });

  fastify.delete<{ Params: { '*': string } }>('/api/v1/vault/diagrams/*', async (request, reply) => {
    try {
      const relPath = request.params['*'];
      const deleted = await vaultService.deleteDiagram(relPath);
      if (!deleted) {
        return reply.code(404).send({ error: 'Diagram not found', code: 'NOT_FOUND' });
      }
      return reply.send({ ok: true });
    } catch (err) {
      if (err instanceof VaultPathError) {
        return reply.code(400).send({ error: err.message, code: 'INVALID_PATH' });
      }
      throw err;
    }
  });

  fastify.get('/api/v1/vault/links', async (_request, reply) => {
    return reply.send({ links: vaultService.listLinks() });
  });

  fastify.post('/api/v1/vault/sync', async (_request, reply) => {
    const report = await vaultService.sync({ importTtrpg: false });
    return reply.send(report);
  });

  fastify.post('/api/v1/vault/import-ttrpg', async (_request, reply) => {
    const imported = await vaultService.importTtrpg();
    return reply.send({ imported });
  });
}
