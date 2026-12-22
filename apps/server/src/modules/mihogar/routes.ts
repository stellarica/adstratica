import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarOverlaysResponse,
  CalendarTaskDto,
  DidFrontOverlayDto,
  FinanceDeadlineOverlayDto,
  HouseholdChoreDto,
  InventoryObjectDto,
  PurchaseRequestDto,
  Sector3DDto,
  StorageLocation3DDto,
} from '@adstratica/shared';
import type { ServerConfig } from '../../config.js';
import type { VaultService } from '../../vault/syncService.js';
import { MihogarClientError } from './client.js';
import {
  getLinkedMindspaceRefsIndex,
  listUnifiedCalendarEvents,
} from '../mindspace/calendarBridge.js';
import {
  appendChoreCompletionHistory,
  computeNextChoreDueDate,
  isValidIsoDate,
  isValidTimeText,
  parseBlocksJson,
  parseLunchBreaksJson,
  resolveCalendarSchedule,
} from './scheduleEngine.js';
import {
  ensureHomeRow,
  getConnection,
  nextEntityId,
  resolveActiveHomeId,
  rowToCalendarActivity,
  rowToCalendarDayOff,
  rowToCalendarTask,
  rowToHouseholdChore,
  rowToInventory,
  rowToLocation,
  rowToPastReceipt,
  rowToPriceRecord,
  rowToPurchaseRequest,
  rowToSector,
} from './schema.js';
import {
  connectMihogar,
  disconnectMihogar,
  filterInventoryForViewer,
  getLocalModel3d,
  getSyncStatus,
  recomputeVisibleReceipt,
  refreshHomesFromMihogar,
  setPinMihogar,
  syncMihogarHome,
} from './syncEngine.js';

export interface ModuleRouteContext {
  db: DatabaseSync;
  vaultService: VaultService;
  config: ServerConfig;
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName);
  return Boolean(row);
}

function parseNumericId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function findRowById(
  db: DatabaseSync,
  table: string,
  idCol: string,
  id: number,
  homeIdHint?: string | null,
): Record<string, unknown> | null {
  const active = resolveActiveHomeId(db, homeIdHint);
  const direct = db
    .prepare(`SELECT * FROM ${table} WHERE home_id = ? AND ${idCol} = ?`)
    .get(active, id) as Record<string, unknown> | undefined;
  if (direct) return direct;
  const fallback = db
    .prepare(`SELECT * FROM ${table} WHERE ${idCol} = ? ORDER BY rowid ASC LIMIT 1`)
    .get(id) as Record<string, unknown> | undefined;
  return fallback ?? null;
}

function sendValidationError(reply: FastifyReply, message: string) {
  return reply.code(400).send({ error: message, code: 'VALIDATION_ERROR' });
}

function handleMihogarError(reply: FastifyReply, err: unknown) {
  if (err instanceof MihogarClientError) {
    return reply.code(err.statusCode).send({
      ok: false,
      synced: false,
      connected: false,
      error: err.message,
      code: err.code,
      status: err.code,
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return reply.code(500).send({ error: msg, code: 'INTERNAL_ERROR' });
}

// ============================================================================
// Zod Schemas — MiHogar
// ============================================================================

const connectSchema = z.object({
  serverUrl: z.string().trim().min(1),
  username: z.string().trim().min(1),
  pin: z.string().optional().default(''),
  homeId: z.string().trim().optional(),
});

const setPinSchema = z.object({
  serverUrl: z.string().trim().optional(),
  username: z.string().trim().min(1),
  newPin: z.string().trim().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
  homeId: z.string().trim().optional(),
});

const syncSchema = z.object({
  homeId: z.string().trim().optional(),
  mode: z.enum(['two-way', 'pull']).optional().default('two-way'),
});

const sectorCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  sectorId: z.number().int().positive().optional(),
  name: z.string().trim().min(1),
  posX: z.number().finite().default(0),
  posY: z.number().finite().default(0),
  posZ: z.number().finite().default(0),
  widthX: z.number().finite().positive().default(2),
  heightY: z.number().finite().positive().default(2.6),
  depthZ: z.number().finite().positive().default(2),
  colorHex: z.number().finite().default(4283417591),
  rotYDeg: z.number().finite().default(0),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const sectorUpdateSchema = sectorCreateSchema.partial();

const storageTypeEnum = z.enum(['AMBIENTE', 'REFRIGERADO', 'CONGELADO', 'QUIMICOS']);
const visibilityModeEnum = z.enum(['PUBLIC', 'HIDDEN', 'CAMOUFLAGED']);
const visibilityScopeEnum = z.enum(['EVERYONE', 'SELF']);

const locationCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  locationId: z.number().int().positive().optional(),
  sectorId: z.number().int().positive(),
  name: z.string().trim().min(1),
  subCompartment: z.string().trim().default('General'),
  storageType: storageTypeEnum.default('AMBIENTE'),
  relX: z.number().finite().default(0.2),
  relY: z.number().finite().default(0),
  relZ: z.number().finite().default(0.2),
  boxWidth: z.number().finite().positive().default(0.8),
  boxHeight: z.number().finite().positive().default(1.2),
  boxDepth: z.number().finite().positive().default(0.6),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const locationUpdateSchema = locationCreateSchema.partial();

const inventoryCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  inventoryId: z.number().int().positive().optional(),
  productId: z.number().int().nonnegative().optional(),
  productName: z.string().trim().min(1),
  locationId: z.number().int().positive(),
  ownerUserId: z.string().trim().optional(),
  currentQuantity: z.number().finite().min(0),
  minThreshold: z.number().finite().min(0).default(1),
  shelfHeightRatio: z.number().finite().min(0).max(1).default(0.5),
  visibilityMode: visibilityModeEnum.default('PUBLIC'),
  apparentItemName: z.string().trim().nullable().optional(),
  apparentValueClp: z.number().int().min(0).nullable().optional(),
  unitPriceClp: z.number().int().min(0).default(0),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const inventoryUpdateSchema = inventoryCreateSchema.partial();

const purchaseRequestCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  requestId: z.number().int().positive().optional(),
  requesterUserId: z.string().trim().optional(),
  requesterName: z.string().trim().optional(),
  requestedItemName: z.string().trim().min(1),
  quantity: z.number().int().min(1).default(1),
  estimatedPriceClp: z.number().int().min(0).default(0),
  visibilityMode: visibilityModeEnum.default('PUBLIC'),
  apparentItemName: z.string().trim().nullable().optional(),
  apparentPriceClp: z.number().int().min(0).nullable().optional(),
  status: z.enum(['PENDIENTE', 'COMPRADA', 'APROBADA']).default('PENDIENTE'),
  targetScope: visibilityScopeEnum.default('EVERYONE'),
  itemsJson: z.string().default('[]'),
  boughtAtMillis: z.number().int().nullable().optional(),
  boughtByUserId: z.string().nullable().optional(),
  boughtByName: z.string().nullable().optional(),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const purchaseRequestUpdateSchema = purchaseRequestCreateSchema.partial();

// ============================================================================
// Zod Schemas — Calendar
// ============================================================================

const isoDateField = z.string().trim().refine(isValidIsoDate, 'Invalid YYYY-MM-DD date');
const optionalIsoDateField = z
  .string()
  .trim()
  .refine((v) => v === '' || isValidIsoDate(v), 'Invalid YYYY-MM-DD date');
const optionalTimeField = z
  .string()
  .trim()
  .refine((v) => v === '' || isValidTimeText(v, true), 'Invalid HH:mm time');

const activityCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  activityId: z.number().int().positive().optional(),
  ownerUserId: z.string().trim().optional(),
  ownerName: z.string().trim().optional(),
  title: z.string().trim().min(1),
  activityType: z.enum(['CLASS', 'WORK', 'EVENT']).default('EVENT'),
  visibilityScope: visibilityScopeEnum.default('EVERYONE'),
  colorHex: z.number().finite().default(4281908984),
  location: z.string().trim().default(''),
  notes: z.string().default(''),
  isRecurringWeekly: z.boolean().default(false),
  startDateIso: isoDateField,
  endDateIso: optionalIsoDateField.default(''),
  isAllDay: z.boolean().default(false),
  startTimeText: optionalTimeField.default(''),
  endTimeText: optionalTimeField.default(''),
  blocksJson: z.string().default('[]'),
  lunchBreaksJson: z.string().default('[]'),
  googleCalendarId: z.string().nullable().optional(),
  googleEventId: z.string().nullable().optional(),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const activityUpdateSchema = activityCreateSchema.partial();

const dayOffCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  dayOffId: z.number().int().positive().optional(),
  ownerUserId: z.string().trim().optional(),
  ownerName: z.string().trim().optional(),
  title: z.string().trim().min(1),
  startDateIso: isoDateField,
  endDateIso: isoDateField.optional(),
  isFullDay: z.boolean().default(true),
  startTimeText: optionalTimeField.default(''),
  endTimeText: optionalTimeField.default(''),
  targetActivityType: z.enum(['ALL', 'WORK', 'CLASS', 'EVENT', 'SPECIFIC']).default('ALL'),
  targetActivityId: z.number().int().positive().nullable().optional(),
  colorHex: z.number().finite().default(4294287883),
  visibilityScope: visibilityScopeEnum.default('EVERYONE'),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const dayOffUpdateSchema = dayOffCreateSchema.partial();

const taskCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  taskId: z.number().int().positive().optional(),
  ownerUserId: z.string().trim().optional(),
  ownerName: z.string().trim().optional(),
  title: z.string().trim().min(1),
  notes: z.string().default(''),
  dueDateIso: isoDateField,
  dueTimeText: optionalTimeField.default(''),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'),
  visibilityScope: visibilityScopeEnum.default('EVERYONE'),
  isCompleted: z.boolean().default(false),
  completedAtMillis: z.number().int().nullable().optional(),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const taskUpdateSchema = taskCreateSchema.partial();

const choreCreateSchema = z.object({
  homeId: z.string().trim().optional(),
  choreId: z.number().int().positive().optional(),
  title: z.string().trim().min(1),
  notes: z.string().default(''),
  scheduleMode: z.enum(['EVERY_N_DAYS', 'WEEKLY_DAYS', 'ONCE']).default('EVERY_N_DAYS'),
  repeatEveryDays: z.number().int().min(1).default(3),
  daysOfWeekCsv: z.string().trim().default(''),
  scheduledTimeText: optionalTimeField.default(''),
  nextDueDateIso: isoDateField,
  assignedUserId: z.string().trim().nullable().optional(),
  assignedUserName: z.string().trim().nullable().optional(),
  visibilityScope: visibilityScopeEnum.default('EVERYONE'),
  createdByUserId: z.string().trim().optional(),
  updatedAtMillis: z.number().int().nonnegative().optional(),
});

const choreUpdateSchema = choreCreateSchema.partial();

const taskCompleteSchema = z.object({
  isCompleted: z.boolean().optional(),
  homeId: z.string().trim().optional(),
});

const choreCompleteSchema = z.object({
  completedDateIso: z.string().trim().optional(),
  doneByUserId: z.string().trim().optional(),
  doneByName: z.string().trim().optional(),
  homeId: z.string().trim().optional(),
});

// ============================================================================
// MiHogar Routes
// ============================================================================

export async function mihogarRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const { db } = opts;

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'mihogar', milestone: 'M2' });
  });

  fastify.get('/status', async (_request, reply) => {
    return reply.send(getSyncStatus(db));
  });

  fastify.post('/connect', async (request, reply) => {
    const parsed = connectSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid connect payload');
    }
    try {
      const res = await connectMihogar(db, parsed.data);
      return reply.code(res.statusCode).send(res.body);
    } catch (err) {
      return handleMihogarError(reply, err);
    }
  });

  fastify.post('/set-pin', async (request, reply) => {
    const parsed = setPinSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid PIN payload');
    }
    try {
      const res = await setPinMihogar(db, parsed.data);
      return reply.send(res);
    } catch (err) {
      return handleMihogarError(reply, err);
    }
  });

  fastify.post('/disconnect', async (_request, reply) => {
    disconnectMihogar(db);
    return reply.send({ ok: true });
  });

  fastify.get('/homes', async (_request, reply) => {
    const homes = await refreshHomesFromMihogar(db);
    return reply.send({ homes });
  });

  fastify.post('/sync', async (request, reply) => {
    const parsed = syncSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid sync payload');
    }
    try {
      const result = await syncMihogarHome(db, parsed.data.homeId, parsed.data.mode);
      return reply.send(result);
    } catch (err) {
      return handleMihogarError(reply, err);
    }
  });

  fastify.get<{ Params: { homeId: string } }>('/homes/:homeId/model3d', async (request, reply) => {
    const model = getLocalModel3d(db, request.params.homeId);
    return reply.send(model);
  });

  // --- Sectors ---
  fastify.get<{ Querystring: { homeId?: string } }>('/sectors', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const rows = db
      .prepare(`SELECT * FROM mihogar_sectors WHERE home_id = ? ORDER BY sector_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>;
    return reply.send({ sectors: rows.map(rowToSector) });
  });

  fastify.post('/sectors', async (request, reply) => {
    const parsed = sectorCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid sector payload');
    }
    const data = parsed.data;
    const homeId = resolveActiveHomeId(db, data.homeId);
    ensureHomeRow(db, homeId);
    const sectorId = data.sectorId ?? nextEntityId(db, 'mihogar_sectors', 'sector_id', homeId);
    const updatedAtMillis = data.updatedAtMillis ?? Date.now();

    db.prepare(`
      INSERT INTO mihogar_sectors (
        home_id, sector_id, name, pos_x, pos_y, pos_z, width_x, height_y, depth_z,
        color_hex, rot_y_deg, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_UPLOAD')
      ON CONFLICT(home_id, sector_id) DO UPDATE SET
        name = excluded.name,
        pos_x = excluded.pos_x,
        pos_y = excluded.pos_y,
        pos_z = excluded.pos_z,
        width_x = excluded.width_x,
        height_y = excluded.height_y,
        depth_z = excluded.depth_z,
        color_hex = excluded.color_hex,
        rot_y_deg = excluded.rot_y_deg,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'PENDING_UPLOAD'
    `).run(
      homeId,
      sectorId,
      data.name,
      data.posX,
      data.posY,
      data.posZ,
      data.widthX,
      data.heightY,
      data.depthZ,
      data.colorHex,
      data.rotYDeg,
      updatedAtMillis,
    );

    const created: Sector3DDto = {
      sectorId,
      homeId,
      name: data.name,
      posX: data.posX,
      posY: data.posY,
      posZ: data.posZ,
      widthX: data.widthX,
      heightY: data.heightY,
      depthZ: data.depthZ,
      colorHex: data.colorHex,
      rotYDeg: data.rotYDeg,
      updatedAtMillis,
    };
    return reply.code(201).send(created);
  });

  const handleUpdateSector = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid sector id');
    const parsed = sectorUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid sector update');
    }
    const existingRow = findRowById(db, 'mihogar_sectors', 'sector_id', id, parsed.data.homeId);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Sector not found', code: 'NOT_FOUND' });
    }
    const existing = rowToSector(existingRow);
    const d = parsed.data;
    const updated: Sector3DDto = {
      sectorId: existing.sectorId,
      homeId: existing.homeId,
      name: d.name ?? existing.name,
      posX: d.posX ?? existing.posX,
      posY: d.posY ?? existing.posY,
      posZ: d.posZ ?? existing.posZ,
      widthX: d.widthX ?? existing.widthX,
      heightY: d.heightY ?? existing.heightY,
      depthZ: d.depthZ ?? existing.depthZ,
      colorHex: d.colorHex ?? existing.colorHex,
      rotYDeg: d.rotYDeg ?? existing.rotYDeg,
      updatedAtMillis: d.updatedAtMillis ?? Date.now(),
    };
    db.prepare(`
      UPDATE mihogar_sectors
      SET name = ?, pos_x = ?, pos_y = ?, pos_z = ?, width_x = ?, height_y = ?, depth_z = ?,
          color_hex = ?, rot_y_deg = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND sector_id = ?
    `).run(
      updated.name,
      updated.posX,
      updated.posY,
      updated.posZ,
      updated.widthX,
      updated.heightY,
      updated.depthZ,
      updated.colorHex,
      updated.rotYDeg,
      updated.updatedAtMillis,
      updated.homeId,
      updated.sectorId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/sectors/:id', handleUpdateSector);
  fastify.patch<{ Params: { id: string } }>('/sectors/:id', handleUpdateSector);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/sectors/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid sector id');
      const row = findRowById(db, 'mihogar_sectors', 'sector_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Sector not found', code: 'NOT_FOUND' });
      db.prepare(`DELETE FROM mihogar_sectors WHERE home_id = ? AND sector_id = ?`).run(
        String(row.home_id),
        id,
      );
      return reply.send({ ok: true, sectorId: id });
    },
  );

  // --- Locations ---
  fastify.get<{ Querystring: { homeId?: string; sectorId?: string; storageType?: string } }>(
    '/locations',
    async (request, reply) => {
      const homeId = resolveActiveHomeId(db, request.query.homeId);
      const clauses = ['home_id = ?'];
      const params: Array<string | number> = [homeId];
      if (request.query.sectorId) {
        const sid = parseNumericId(request.query.sectorId);
        if (sid) {
          clauses.push('sector_id = ?');
          params.push(sid);
        }
      }
      if (request.query.storageType && request.query.storageType !== 'ALL') {
        clauses.push('storage_type = ?');
        params.push(request.query.storageType);
      }
      const rows = db
        .prepare(`SELECT * FROM mihogar_locations WHERE ${clauses.join(' AND ')} ORDER BY location_id ASC`)
        .all(...params) as Array<Record<string, unknown>>;
      return reply.send({ locations: rows.map(rowToLocation) });
    },
  );

  fastify.post('/locations', async (request, reply) => {
    const parsed = locationCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid location payload');
    }
    const d = parsed.data;
    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const locationId = d.locationId ?? nextEntityId(db, 'mihogar_locations', 'location_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    db.prepare(`
      INSERT INTO mihogar_locations (
        home_id, location_id, sector_id, name, sub_compartment, storage_type,
        rel_x, rel_y, rel_z, box_width, box_height, box_depth, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_UPLOAD')
      ON CONFLICT(home_id, location_id) DO UPDATE SET
        sector_id = excluded.sector_id,
        name = excluded.name,
        sub_compartment = excluded.sub_compartment,
        storage_type = excluded.storage_type,
        rel_x = excluded.rel_x,
        rel_y = excluded.rel_y,
        rel_z = excluded.rel_z,
        box_width = excluded.box_width,
        box_height = excluded.box_height,
        box_depth = excluded.box_depth,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'PENDING_UPLOAD'
    `).run(
      homeId,
      locationId,
      d.sectorId,
      d.name,
      d.subCompartment,
      d.storageType,
      d.relX,
      d.relY,
      d.relZ,
      d.boxWidth,
      d.boxHeight,
      d.boxDepth,
      updatedAtMillis,
    );

    const created: StorageLocation3DDto = {
      locationId,
      homeId,
      sectorId: d.sectorId,
      name: d.name,
      subCompartment: d.subCompartment,
      storageType: d.storageType,
      relX: d.relX,
      relY: d.relY,
      relZ: d.relZ,
      boxWidth: d.boxWidth,
      boxHeight: d.boxHeight,
      boxDepth: d.boxDepth,
      updatedAtMillis,
    };
    return reply.code(201).send(created);
  });

  const handleUpdateLocation = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid location id');
    const parsed = locationUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid location update');
    }
    const existingRow = findRowById(db, 'mihogar_locations', 'location_id', id, parsed.data.homeId);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Location not found', code: 'NOT_FOUND' });
    }
    const existing = rowToLocation(existingRow);
    const d = parsed.data;
    const updated: StorageLocation3DDto = {
      locationId: existing.locationId,
      homeId: existing.homeId,
      sectorId: d.sectorId ?? existing.sectorId,
      name: d.name ?? existing.name,
      subCompartment: d.subCompartment ?? existing.subCompartment,
      storageType: d.storageType ?? existing.storageType,
      relX: d.relX ?? existing.relX,
      relY: d.relY ?? existing.relY,
      relZ: d.relZ ?? existing.relZ,
      boxWidth: d.boxWidth ?? existing.boxWidth,
      boxHeight: d.boxHeight ?? existing.boxHeight,
      boxDepth: d.boxDepth ?? existing.boxDepth,
      updatedAtMillis: d.updatedAtMillis ?? Date.now(),
    };
    db.prepare(`
      UPDATE mihogar_locations
      SET sector_id = ?, name = ?, sub_compartment = ?, storage_type = ?,
          rel_x = ?, rel_y = ?, rel_z = ?, box_width = ?, box_height = ?, box_depth = ?,
          updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND location_id = ?
    `).run(
      updated.sectorId,
      updated.name,
      updated.subCompartment,
      updated.storageType,
      updated.relX,
      updated.relY,
      updated.relZ,
      updated.boxWidth,
      updated.boxHeight,
      updated.boxDepth,
      updated.updatedAtMillis,
      updated.homeId,
      updated.locationId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/locations/:id', handleUpdateLocation);
  fastify.patch<{ Params: { id: string } }>('/locations/:id', handleUpdateLocation);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/locations/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid location id');
      const row = findRowById(db, 'mihogar_locations', 'location_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Location not found', code: 'NOT_FOUND' });
      db.prepare(`DELETE FROM mihogar_locations WHERE home_id = ? AND location_id = ?`).run(
        String(row.home_id),
        id,
      );
      return reply.send({ ok: true, locationId: id });
    },
  );

  // --- Inventory ---
  fastify.get<{ Querystring: { homeId?: string; locationId?: string } }>(
    '/inventory',
    async (request, reply) => {
      const homeId = resolveActiveHomeId(db, request.query.homeId);
      const conn = getConnection(db);
      const clauses = ['home_id = ?', 'is_deleted = 0'];
      const params: Array<string | number> = [homeId];
      if (request.query.locationId) {
        const lid = parseNumericId(request.query.locationId);
        if (lid) {
          clauses.push('location_id = ?');
          params.push(lid);
        }
      }
      const raw = (
        db
          .prepare(`SELECT * FROM mihogar_inventory WHERE ${clauses.join(' AND ')} ORDER BY inventory_id ASC`)
          .all(...params) as Array<Record<string, unknown>>
      ).map(rowToInventory);
      return reply.send({
        inventoryObjects: filterInventoryForViewer(raw, conn?.userId ?? null),
      });
    },
  );

  fastify.post('/inventory', async (request, reply) => {
    const parsed = inventoryCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid inventory payload');
    }
    const d = parsed.data;
    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const inventoryId = d.inventoryId ?? nextEntityId(db, 'mihogar_inventory', 'inventory_id', homeId);
    const productId = d.productId ?? inventoryId;
    const ownerUserId = d.ownerUserId || conn?.userId || 'user_admin';
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    db.prepare(`
      INSERT INTO mihogar_inventory (
        home_id, inventory_id, product_id, product_name, location_id, owner_user_id,
        current_quantity, min_threshold, shelf_height_ratio, visibility_mode,
        apparent_item_name, apparent_value_clp, unit_price_clp, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_UPLOAD')
      ON CONFLICT(home_id, inventory_id) DO UPDATE SET
        product_id = excluded.product_id,
        product_name = excluded.product_name,
        location_id = excluded.location_id,
        owner_user_id = excluded.owner_user_id,
        current_quantity = excluded.current_quantity,
        min_threshold = excluded.min_threshold,
        shelf_height_ratio = excluded.shelf_height_ratio,
        visibility_mode = excluded.visibility_mode,
        apparent_item_name = excluded.apparent_item_name,
        apparent_value_clp = excluded.apparent_value_clp,
        unit_price_clp = excluded.unit_price_clp,
        is_deleted = 0,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'PENDING_UPLOAD'
    `).run(
      homeId,
      inventoryId,
      productId,
      d.productName,
      d.locationId,
      ownerUserId,
      d.currentQuantity,
      d.minThreshold,
      d.shelfHeightRatio,
      d.visibilityMode,
      d.apparentItemName ?? null,
      d.apparentValueClp ?? null,
      d.unitPriceClp,
      updatedAtMillis,
    );

    const created: InventoryObjectDto = {
      inventoryId,
      homeId,
      productId,
      productName: d.productName,
      locationId: d.locationId,
      ownerUserId,
      currentQuantity: d.currentQuantity,
      minThreshold: d.minThreshold,
      shelfHeightRatio: d.shelfHeightRatio,
      visibilityMode: d.visibilityMode,
      apparentItemName: d.apparentItemName ?? null,
      apparentValueClp: d.apparentValueClp ?? null,
      unitPriceClp: d.unitPriceClp,
      isDeleted: false,
      updatedAtMillis,
    };
    return reply.code(201).send(created);
  });

  const handleUpdateInventory = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid inventory id');
    const parsed = inventoryUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid inventory update');
    }
    const existingRow = findRowById(db, 'mihogar_inventory', 'inventory_id', id, parsed.data.homeId);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Inventory item not found', code: 'NOT_FOUND' });
    }
    const existing = rowToInventory(existingRow);
    const conn = getConnection(db);
    const d = parsed.data;

    const isNonOwnerProtected =
      Boolean(conn?.userId) &&
      existing.ownerUserId !== conn?.userId &&
      existing.visibilityMode !== 'PUBLIC';

    const updated: InventoryObjectDto = isNonOwnerProtected
      ? {
          ...existing,
          locationId: d.locationId ?? existing.locationId,
          currentQuantity: d.currentQuantity ?? existing.currentQuantity,
          minThreshold: d.minThreshold ?? existing.minThreshold,
          updatedAtMillis: d.updatedAtMillis ?? Date.now(),
        }
      : {
          ...existing,
          productId: d.productId ?? existing.productId,
          productName: d.productName ?? existing.productName,
          locationId: d.locationId ?? existing.locationId,
          currentQuantity: d.currentQuantity ?? existing.currentQuantity,
          minThreshold: d.minThreshold ?? existing.minThreshold,
          shelfHeightRatio: d.shelfHeightRatio ?? existing.shelfHeightRatio,
          visibilityMode: d.visibilityMode ?? existing.visibilityMode,
          apparentItemName:
            d.apparentItemName !== undefined ? d.apparentItemName : existing.apparentItemName,
          apparentValueClp:
            d.apparentValueClp !== undefined ? d.apparentValueClp : existing.apparentValueClp,
          unitPriceClp: d.unitPriceClp ?? existing.unitPriceClp,
          updatedAtMillis: d.updatedAtMillis ?? Date.now(),
        };

    db.prepare(`
      UPDATE mihogar_inventory
      SET product_id = ?, product_name = ?, location_id = ?, current_quantity = ?, min_threshold = ?,
          shelf_height_ratio = ?, visibility_mode = ?, apparent_item_name = ?, apparent_value_clp = ?,
          unit_price_clp = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND inventory_id = ?
    `).run(
      updated.productId,
      updated.productName,
      updated.locationId,
      updated.currentQuantity,
      updated.minThreshold,
      updated.shelfHeightRatio,
      updated.visibilityMode,
      updated.apparentItemName,
      updated.apparentValueClp,
      updated.unitPriceClp,
      updated.updatedAtMillis,
      updated.homeId,
      updated.inventoryId,
    );

    const visible = filterInventoryForViewer([updated], conn?.userId ?? null);
    return reply.send(visible[0] ?? updated);
  };

  fastify.put<{ Params: { id: string } }>('/inventory/:id', handleUpdateInventory);
  fastify.patch<{ Params: { id: string } }>('/inventory/:id', handleUpdateInventory);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/inventory/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid inventory id');
      const existingRow = findRowById(db, 'mihogar_inventory', 'inventory_id', id, request.query.homeId);
      if (!existingRow) {
        return reply.code(404).send({ error: 'Inventory item not found', code: 'NOT_FOUND' });
      }
      const existing = rowToInventory(existingRow);
      const conn = getConnection(db);
      if (conn?.userId && existing.ownerUserId !== conn.userId && existing.visibilityMode === 'HIDDEN') {
        return reply.code(403).send({ error: 'Cannot delete hidden item owned by another user', code: 'FORBIDDEN' });
      }
      const nowMs = Date.now();
      db.prepare(`
        UPDATE mihogar_inventory
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND inventory_id = ?
      `).run(nowMs, existing.homeId, existing.inventoryId);
      return reply.send({ ok: true, inventoryId: id, isDeleted: true });
    },
  );

  // --- Receipts, Price Records & Purchase Requests ---
  fastify.get<{ Querystring: { homeId?: string } }>('/receipts', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const conn = getConnection(db);
    const rows = db
      .prepare(`SELECT * FROM mihogar_past_receipts WHERE home_id = ? AND is_deleted = 0 ORDER BY updated_at_millis DESC`)
      .all(homeId) as Array<Record<string, unknown>>;
    const receipts = rows.map((r) => recomputeVisibleReceipt(rowToPastReceipt(r), conn?.userId ?? null));
    return reply.send({ receipts });
  });

  fastify.get<{ Querystring: { homeId?: string } }>('/price-records', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const rows = db
      .prepare(`SELECT * FROM mihogar_price_records WHERE home_id = ? AND is_deleted = 0 ORDER BY recorded_at_millis DESC`)
      .all(homeId) as Array<Record<string, unknown>>;
    return reply.send({ priceRecords: rows.map(rowToPriceRecord) });
  });

  fastify.get<{ Querystring: { homeId?: string } }>('/purchase-requests', async (request, reply) => {
    const model = getLocalModel3d(db, request.query.homeId);
    return reply.send({ purchaseRequests: model.purchaseRequests });
  });

  fastify.post('/purchase-requests', async (request, reply) => {
    const parsed = purchaseRequestCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid purchase request');
    }
    const d = parsed.data;
    try {
      const itemsParsed = JSON.parse(d.itemsJson || '[]') as unknown;
      if (!Array.isArray(itemsParsed)) {
        return sendValidationError(reply, 'itemsJson must be a JSON array');
      }
    } catch {
      return sendValidationError(reply, 'itemsJson must be valid JSON');
    }

    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const requestId = d.requestId ?? nextEntityId(db, 'mihogar_purchase_requests', 'request_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();
    const status = d.status === 'APROBADA' ? 'COMPRADA' : d.status;
    const boughtAtMillis =
      status === 'COMPRADA' ? (d.boughtAtMillis ?? updatedAtMillis) : (d.boughtAtMillis ?? null);

    const created: PurchaseRequestDto = {
      requestId,
      homeId,
      requesterUserId: d.requesterUserId || conn?.userId || 'user_admin',
      requesterName: d.requesterName || conn?.displayName || 'Admin',
      requestedItemName: d.requestedItemName,
      quantity: d.quantity,
      estimatedPriceClp: d.estimatedPriceClp,
      visibilityMode: d.visibilityMode,
      apparentItemName: d.apparentItemName ?? null,
      apparentPriceClp: d.apparentPriceClp ?? null,
      status,
      targetScope: d.targetScope,
      itemsJson: d.itemsJson,
      boughtAtMillis,
      boughtByUserId: d.boughtByUserId ?? null,
      boughtByName: d.boughtByName ?? null,
      isDeleted: false,
      updatedAtMillis,
    };

    db.prepare(`
      INSERT INTO mihogar_purchase_requests (
        home_id, request_id, requester_user_id, requester_name, requested_item_name,
        quantity, estimated_price_clp, visibility_mode, apparent_item_name, apparent_price_clp,
        status, target_scope, items_json, bought_at_ms, bought_by_user_id, bought_by_name,
        is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_UPLOAD')
    `).run(
      created.homeId,
      created.requestId,
      created.requesterUserId,
      created.requesterName,
      created.requestedItemName,
      created.quantity,
      created.estimatedPriceClp,
      created.visibilityMode,
      created.apparentItemName,
      created.apparentPriceClp,
      created.status,
      created.targetScope,
      created.itemsJson,
      created.boughtAtMillis,
      created.boughtByUserId,
      created.boughtByName,
      created.updatedAtMillis,
    );

    return reply.code(201).send(created);
  });

  const handleUpdatePurchaseRequest = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid purchase request id');
    const parsed = purchaseRequestUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid purchase request update');
    }
    const existingRow = findRowById(db, 'mihogar_purchase_requests', 'request_id', id, parsed.data.homeId);
    if (!existingRow) {
      return reply.code(404).send({ error: 'Purchase request not found', code: 'NOT_FOUND' });
    }
    const existing = rowToPurchaseRequest(existingRow);
    const d = parsed.data;
    if (d.itemsJson !== undefined) {
      try {
        const arr = JSON.parse(d.itemsJson) as unknown;
        if (!Array.isArray(arr)) return sendValidationError(reply, 'itemsJson must be a JSON array');
      } catch {
        return sendValidationError(reply, 'itemsJson must be valid JSON');
      }
    }
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();
    const rawStatus = d.status ?? existing.status;
    const status = rawStatus === 'APROBADA' ? 'COMPRADA' : rawStatus;
    const boughtAtMillis =
      status === 'COMPRADA'
        ? (d.boughtAtMillis ?? existing.boughtAtMillis ?? updatedAtMillis)
        : (d.boughtAtMillis !== undefined ? d.boughtAtMillis : existing.boughtAtMillis);

    const updated: PurchaseRequestDto = {
      ...existing,
      requestedItemName: d.requestedItemName ?? existing.requestedItemName,
      quantity: d.quantity ?? existing.quantity,
      estimatedPriceClp: d.estimatedPriceClp ?? existing.estimatedPriceClp,
      visibilityMode: d.visibilityMode ?? existing.visibilityMode,
      apparentItemName: d.apparentItemName !== undefined ? d.apparentItemName : existing.apparentItemName,
      apparentPriceClp: d.apparentPriceClp !== undefined ? d.apparentPriceClp : existing.apparentPriceClp,
      status,
      targetScope: d.targetScope ?? existing.targetScope,
      itemsJson: d.itemsJson ?? existing.itemsJson,
      boughtAtMillis,
      boughtByUserId: d.boughtByUserId !== undefined ? d.boughtByUserId : existing.boughtByUserId,
      boughtByName: d.boughtByName !== undefined ? d.boughtByName : existing.boughtByName,
      updatedAtMillis,
    };

    db.prepare(`
      UPDATE mihogar_purchase_requests
      SET requested_item_name = ?, quantity = ?, estimated_price_clp = ?, visibility_mode = ?,
          apparent_item_name = ?, apparent_price_clp = ?, status = ?, target_scope = ?,
          items_json = ?, bought_at_ms = ?, bought_by_user_id = ?, bought_by_name = ?,
          updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND request_id = ?
    `).run(
      updated.requestedItemName,
      updated.quantity,
      updated.estimatedPriceClp,
      updated.visibilityMode,
      updated.apparentItemName,
      updated.apparentPriceClp,
      updated.status,
      updated.targetScope,
      updated.itemsJson,
      updated.boughtAtMillis,
      updated.boughtByUserId,
      updated.boughtByName,
      updated.updatedAtMillis,
      updated.homeId,
      updated.requestId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/purchase-requests/:id', handleUpdatePurchaseRequest);
  fastify.patch<{ Params: { id: string } }>('/purchase-requests/:id', handleUpdatePurchaseRequest);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/purchase-requests/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid purchase request id');
      const row = findRowById(db, 'mihogar_purchase_requests', 'request_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Purchase request not found', code: 'NOT_FOUND' });
      db.prepare(`
        UPDATE mihogar_purchase_requests
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND request_id = ?
      `).run(Date.now(), String(row.home_id), id);
      return reply.send({ ok: true, requestId: id, isDeleted: true });
    },
  );
}

// ============================================================================
// Calendar Routes
// ============================================================================

export async function calendarRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const { db } = opts;

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'calendar', milestone: 'M2' });
  });

  fastify.get<{ Querystring: { from?: string; to?: string } }>('/overlays', async (request, reply) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = request.query.from ?? today;
    const to = request.query.to ?? '2099-12-31';

    if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) {
      return sendValidationError(reply, 'Query params from and to must be valid YYYY-MM-DD with from <= to');
    }

    let financeDeadlines: FinanceDeadlineOverlayDto[] = [];
    if (tableExists(db, 'finance_deadlines')) {
      const rows = db
        .prepare(
          `SELECT id, title, amount_clp, currency, due_date_iso, is_paid, account_id
           FROM finance_deadlines
           WHERE due_date_iso >= ? AND due_date_iso <= ?
           ORDER BY due_date_iso ASC`,
        )
        .all(from, to) as unknown as Array<{
        id: string;
        title: string;
        amount_clp: number;
        currency: string;
        due_date_iso: string;
        is_paid: number;
        account_id: string;
      }>;

      const refsIdx = getLinkedMindspaceRefsIndex(db);
      financeDeadlines = rows.map((r) => ({
        id: r.id,
        title: r.title,
        amountClp: Number(r.amount_clp),
        currency: r.currency,
        dueDateIso: r.due_date_iso,
        isPaid: Boolean(r.is_paid),
        accountId: r.account_id,
        linkedMindspaceRefs: refsIdx.getRefs('finance_deadline', r.id, null),
      }));
    }

    let didFrontHistory: DidFrontOverlayDto[] = [];
    if (tableExists(db, 'did_switches') && tableExists(db, 'did_alters')) {
      const nowMs = Date.now();
      const fromMs = Date.parse(`${from}T00:00:00.000Z`);
      const toMs = Date.parse(`${to}T23:59:59.999Z`);
      const rows = db
        .prepare(
          `SELECT id, start_time_ms, end_time_ms, member_ids_json, custom_status
           FROM did_switches
           WHERE start_time_ms <= ? AND COALESCE(end_time_ms, MAX(start_time_ms, ?)) >= ?
           ORDER BY start_time_ms ASC`,
        )
        .all(
          Number.isFinite(toMs) ? toMs : nowMs,
          nowMs,
          Number.isFinite(fromMs) ? fromMs : 0,
        ) as unknown as Array<{
        id: string;
        start_time_ms: number;
        end_time_ms: number | null;
        member_ids_json: string;
        custom_status: string | null;
      }>;

      const altersRows = db
        .prepare(`SELECT id, name, color FROM did_alters`)
        .all() as unknown as Array<{ id: string; name: string; color: string }>;
      const alterMap = new Map(altersRows.map((a) => [a.id, a]));

      didFrontHistory = rows.map((r) => {
        const memberIds = JSON.parse(r.member_ids_json || '[]') as string[];
        return {
          id: r.id,
          startTimeMs: Number(r.start_time_ms),
          endTimeMs: r.end_time_ms !== null ? Number(r.end_time_ms) : null,
          memberIds,
          memberNames: memberIds.map((id) => alterMap.get(id)?.name ?? id),
          colors: memberIds.map((id) => alterMap.get(id)?.color ?? '#6366f1'),
          customStatus: r.custom_status,
        };
      });
    }

    const payload: CalendarOverlaysResponse = {
      from,
      to,
      financeDeadlines,
      didFrontHistory,
      didSwitches: didFrontHistory,
    };
    return reply.send(payload);
  });

  fastify.get<{ Querystring: { from?: string; to?: string; homeId?: string } }>(
    '/schedule',
    async (request, reply) => {
      const today = new Date().toISOString().slice(0, 10);
      const from = request.query.from ?? today;
      const to = request.query.to ?? from;
      if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) {
        return sendValidationError(reply, 'Query params from and to must be valid YYYY-MM-DD with from <= to');
      }

      const conn = getConnection(db);
      const viewerUserId = conn?.userId ?? undefined;
      const useAllHomes = request.query.homeId === 'all';
      const homeId = resolveActiveHomeId(db, request.query.homeId);

      const actRows = (
        useAllHomes
          ? db.prepare(`SELECT * FROM mihogar_calendar_activities WHERE is_deleted = 0`).all()
          : db.prepare(`SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND is_deleted = 0`).all(homeId)
      ) as Array<Record<string, unknown>>;

      const offRows = (
        useAllHomes
          ? db.prepare(`SELECT * FROM mihogar_calendar_days_off WHERE is_deleted = 0`).all()
          : db.prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND is_deleted = 0`).all(homeId)
      ) as Array<Record<string, unknown>>;

      const schedule = resolveCalendarSchedule(
        actRows.map(rowToCalendarActivity),
        offRows.map(rowToCalendarDayOff),
        from,
        to,
        viewerUserId,
      );
      return reply.send(schedule);
    },
  );

  // --- Unified Events (with linkedMindspaceRefs) ---
  fastify.get<{ Querystring: { homeId?: string; q?: string } }>(
    '/events',
    async (request, reply) => {
      const events = listUnifiedCalendarEvents(db, {
        homeId: request.query.homeId,
        q: request.query.q,
      });
      return reply.send({ events });
    },
  );

  // --- Activities ---
  fastify.get<{ Querystring: { homeId?: string } }>('/activities', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const conn = getConnection(db);
    const viewerUserId = conn?.userId ?? null;
    const refsIdx = getLinkedMindspaceRefsIndex(db);
    const rows = db
      .prepare(`SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND is_deleted = 0 ORDER BY activity_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>;
    const activities = rows
      .map(rowToCalendarActivity)
      .filter((a) => !viewerUserId || a.visibilityScope !== 'SELF' || a.ownerUserId === viewerUserId)
      .map((a) => ({
        ...a,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_activity', a.activityId, a.homeId),
      }));
    return reply.send({ activities });
  });

  fastify.get<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/activities/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid activity id');
      const row = findRowById(db, 'mihogar_calendar_activities', 'activity_id', id, request.query.homeId);
      if (!row || Number(row.is_deleted ?? 0) !== 0) {
        return reply.code(404).send({ error: 'Activity not found', code: 'NOT_FOUND' });
      }
      const dto = rowToCalendarActivity(row);
      const refsIdx = getLinkedMindspaceRefsIndex(db);
      return reply.send({
        ...dto,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_activity', dto.activityId, dto.homeId),
      });
    },
  );

  fastify.post('/activities', async (request, reply) => {
    const parsed = activityCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid activity payload');
    }
    const d = parsed.data;
    if (d.endDateIso && d.endDateIso < d.startDateIso) {
      return sendValidationError(reply, 'endDateIso cannot precede startDateIso');
    }
    try {
      parseBlocksJson(d.blocksJson);
      parseLunchBreaksJson(d.lunchBreaksJson);
    } catch (err) {
      return sendValidationError(reply, err instanceof Error ? err.message : 'Malformed JSON blocks');
    }

    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const activityId = d.activityId ?? nextEntityId(db, 'mihogar_calendar_activities', 'activity_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    const created: CalendarActivityDto = {
      activityId,
      homeId,
      ownerUserId: d.ownerUserId || conn?.userId || 'user_admin',
      ownerName: d.ownerName || conn?.displayName || 'Admin',
      title: d.title,
      activityType: d.activityType,
      visibilityScope: d.visibilityScope,
      colorHex: d.colorHex,
      location: d.location,
      notes: d.notes,
      isRecurringWeekly: d.isRecurringWeekly,
      startDateIso: d.startDateIso,
      endDateIso: d.endDateIso,
      isAllDay: d.isAllDay,
      startTimeText: d.startTimeText,
      endTimeText: d.endTimeText,
      blocksJson: d.blocksJson,
      lunchBreaksJson: d.lunchBreaksJson,
      googleCalendarId: d.googleCalendarId ?? null,
      googleEventId: d.googleEventId ?? null,
      isDeleted: false,
      updatedAtMillis,
    };

    db.prepare(`
      INSERT INTO mihogar_calendar_activities (
        home_id, activity_id, owner_user_id, owner_name, title, activity_type, visibility_scope,
        color_hex, location, notes, is_recurring_weekly, start_date_iso, end_date_iso,
        is_all_day, start_time_text, end_time_text, blocks_json, lunch_breaks_json,
        google_calendar_id, google_event_id, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_UPLOAD')
    `).run(
      created.homeId,
      created.activityId,
      created.ownerUserId,
      created.ownerName,
      created.title,
      created.activityType,
      created.visibilityScope,
      created.colorHex,
      created.location,
      created.notes,
      created.isRecurringWeekly ? 1 : 0,
      created.startDateIso,
      created.endDateIso,
      created.isAllDay ? 1 : 0,
      created.startTimeText,
      created.endTimeText,
      created.blocksJson,
      created.lunchBreaksJson,
      created.googleCalendarId,
      created.googleEventId,
      created.updatedAtMillis,
    );

    return reply.code(201).send(created);
  });

  const handleUpdateActivity = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid activity id');
    const parsed = activityUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid activity update');
    }
    const existingRow = findRowById(db, 'mihogar_calendar_activities', 'activity_id', id, parsed.data.homeId);
    if (!existingRow) return reply.code(404).send({ error: 'Activity not found', code: 'NOT_FOUND' });
    const existing = rowToCalendarActivity(existingRow);
    const d = parsed.data;

    if (d.blocksJson !== undefined) {
      try {
        parseBlocksJson(d.blocksJson);
      } catch (err) {
        return sendValidationError(reply, err instanceof Error ? err.message : 'Malformed blocksJson');
      }
    }
    if (d.lunchBreaksJson !== undefined) {
      try {
        parseLunchBreaksJson(d.lunchBreaksJson);
      } catch (err) {
        return sendValidationError(reply, err instanceof Error ? err.message : 'Malformed lunchBreaksJson');
      }
    }
    const nextStart = d.startDateIso ?? existing.startDateIso;
    const nextEnd = d.endDateIso !== undefined ? d.endDateIso : existing.endDateIso;
    if (nextEnd && nextEnd < nextStart) {
      return sendValidationError(reply, 'endDateIso cannot precede startDateIso');
    }

    const updated: CalendarActivityDto = {
      ...existing,
      title: d.title ?? existing.title,
      activityType: d.activityType ?? existing.activityType,
      visibilityScope: d.visibilityScope ?? existing.visibilityScope,
      colorHex: d.colorHex ?? existing.colorHex,
      location: d.location ?? existing.location,
      notes: d.notes ?? existing.notes,
      isRecurringWeekly: d.isRecurringWeekly ?? existing.isRecurringWeekly,
      startDateIso: nextStart,
      endDateIso: nextEnd,
      isAllDay: d.isAllDay ?? existing.isAllDay,
      startTimeText: d.startTimeText ?? existing.startTimeText,
      endTimeText: d.endTimeText ?? existing.endTimeText,
      blocksJson: d.blocksJson ?? existing.blocksJson,
      lunchBreaksJson: d.lunchBreaksJson ?? existing.lunchBreaksJson,
      updatedAtMillis: d.updatedAtMillis ?? Date.now(),
    };

    db.prepare(`
      UPDATE mihogar_calendar_activities
      SET title = ?, activity_type = ?, visibility_scope = ?, color_hex = ?, location = ?,
          notes = ?, is_recurring_weekly = ?, start_date_iso = ?, end_date_iso = ?,
          is_all_day = ?, start_time_text = ?, end_time_text = ?, blocks_json = ?,
          lunch_breaks_json = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND activity_id = ?
    `).run(
      updated.title,
      updated.activityType,
      updated.visibilityScope,
      updated.colorHex,
      updated.location,
      updated.notes,
      updated.isRecurringWeekly ? 1 : 0,
      updated.startDateIso,
      updated.endDateIso,
      updated.isAllDay ? 1 : 0,
      updated.startTimeText,
      updated.endTimeText,
      updated.blocksJson,
      updated.lunchBreaksJson,
      updated.updatedAtMillis,
      updated.homeId,
      updated.activityId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/activities/:id', handleUpdateActivity);
  fastify.patch<{ Params: { id: string } }>('/activities/:id', handleUpdateActivity);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/activities/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid activity id');
      const row = findRowById(db, 'mihogar_calendar_activities', 'activity_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Activity not found', code: 'NOT_FOUND' });
      db.prepare(`
        UPDATE mihogar_calendar_activities
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND activity_id = ?
      `).run(Date.now(), String(row.home_id), id);
      return reply.send({ ok: true, activityId: id, isDeleted: true });
    },
  );

  // --- Days Off ---
  fastify.get<{ Querystring: { homeId?: string } }>('/days-off', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const conn = getConnection(db);
    const viewerUserId = conn?.userId ?? null;
    const refsIdx = getLinkedMindspaceRefsIndex(db);
    const rows = db
      .prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND is_deleted = 0 ORDER BY day_off_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>;
    const daysOff = rows
      .map(rowToCalendarDayOff)
      .filter((d) => !viewerUserId || d.visibilityScope !== 'SELF' || d.ownerUserId === viewerUserId)
      .map((d) => ({
        ...d,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_day_off', d.dayOffId, d.homeId),
      }));
    return reply.send({ daysOff });
  });

  fastify.get<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/days-off/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid day-off id');
      const row = findRowById(db, 'mihogar_calendar_days_off', 'day_off_id', id, request.query.homeId);
      if (!row || Number(row.is_deleted ?? 0) !== 0) {
        return reply.code(404).send({ error: 'Day off not found', code: 'NOT_FOUND' });
      }
      const dto = rowToCalendarDayOff(row);
      const refsIdx = getLinkedMindspaceRefsIndex(db);
      return reply.send({
        ...dto,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_day_off', dto.dayOffId, dto.homeId),
      });
    },
  );

  fastify.post('/days-off', async (request, reply) => {
    const parsed = dayOffCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid day-off payload');
    }
    const d = parsed.data;
    const endDateIso = d.endDateIso ?? d.startDateIso;
    if (endDateIso < d.startDateIso) {
      return sendValidationError(reply, 'endDateIso cannot precede startDateIso');
    }

    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const dayOffId = d.dayOffId ?? nextEntityId(db, 'mihogar_calendar_days_off', 'day_off_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    const created: CalendarDayOffDto = {
      dayOffId,
      homeId,
      ownerUserId: d.ownerUserId || conn?.userId || 'user_admin',
      ownerName: d.ownerName || conn?.displayName || 'Admin',
      title: d.title,
      startDateIso: d.startDateIso,
      endDateIso,
      isFullDay: d.isFullDay,
      startTimeText: d.startTimeText,
      endTimeText: d.endTimeText,
      targetActivityType: d.targetActivityType,
      targetActivityId: d.targetActivityId ?? null,
      colorHex: d.colorHex,
      visibilityScope: d.visibilityScope,
      isDeleted: false,
      updatedAtMillis,
    };

    db.prepare(`
      INSERT INTO mihogar_calendar_days_off (
        home_id, day_off_id, owner_user_id, owner_name, title, start_date_iso, end_date_iso,
        is_full_day, start_time_text, end_time_text, target_activity_type, target_activity_id,
        color_hex, visibility_scope, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_UPLOAD')
    `).run(
      created.homeId,
      created.dayOffId,
      created.ownerUserId,
      created.ownerName,
      created.title,
      created.startDateIso,
      created.endDateIso,
      created.isFullDay ? 1 : 0,
      created.startTimeText,
      created.endTimeText,
      created.targetActivityType,
      created.targetActivityId,
      created.colorHex,
      created.visibilityScope,
      created.updatedAtMillis,
    );
    return reply.code(201).send(created);
  });

  const handleUpdateDayOff = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid day-off id');
    const parsed = dayOffUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid day-off update');
    }
    const existingRow = findRowById(db, 'mihogar_calendar_days_off', 'day_off_id', id, parsed.data.homeId);
    if (!existingRow) return reply.code(404).send({ error: 'Day off not found', code: 'NOT_FOUND' });
    const existing = rowToCalendarDayOff(existingRow);
    const d = parsed.data;
    const nextStart = d.startDateIso ?? existing.startDateIso;
    const nextEnd = d.endDateIso ?? existing.endDateIso;
    if (nextEnd < nextStart) {
      return sendValidationError(reply, 'endDateIso cannot precede startDateIso');
    }

    const updated: CalendarDayOffDto = {
      ...existing,
      title: d.title ?? existing.title,
      startDateIso: nextStart,
      endDateIso: nextEnd,
      isFullDay: d.isFullDay ?? existing.isFullDay,
      startTimeText: d.startTimeText ?? existing.startTimeText,
      endTimeText: d.endTimeText ?? existing.endTimeText,
      targetActivityType: d.targetActivityType ?? existing.targetActivityType,
      targetActivityId:
        d.targetActivityId !== undefined ? d.targetActivityId : existing.targetActivityId,
      colorHex: d.colorHex ?? existing.colorHex,
      visibilityScope: d.visibilityScope ?? existing.visibilityScope,
      updatedAtMillis: d.updatedAtMillis ?? Date.now(),
    };

    db.prepare(`
      UPDATE mihogar_calendar_days_off
      SET title = ?, start_date_iso = ?, end_date_iso = ?, is_full_day = ?,
          start_time_text = ?, end_time_text = ?, target_activity_type = ?,
          target_activity_id = ?, color_hex = ?, visibility_scope = ?,
          updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND day_off_id = ?
    `).run(
      updated.title,
      updated.startDateIso,
      updated.endDateIso,
      updated.isFullDay ? 1 : 0,
      updated.startTimeText,
      updated.endTimeText,
      updated.targetActivityType,
      updated.targetActivityId,
      updated.colorHex,
      updated.visibilityScope,
      updated.updatedAtMillis,
      updated.homeId,
      updated.dayOffId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/days-off/:id', handleUpdateDayOff);
  fastify.patch<{ Params: { id: string } }>('/days-off/:id', handleUpdateDayOff);

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/days-off/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid day-off id');
      const row = findRowById(db, 'mihogar_calendar_days_off', 'day_off_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Day off not found', code: 'NOT_FOUND' });
      db.prepare(`
        UPDATE mihogar_calendar_days_off
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND day_off_id = ?
      `).run(Date.now(), String(row.home_id), id);
      return reply.send({ ok: true, dayOffId: id, isDeleted: true });
    },
  );

  // --- Tasks ---
  fastify.get<{ Querystring: { homeId?: string } }>('/tasks', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const conn = getConnection(db);
    const viewerUserId = conn?.userId ?? null;
    const refsIdx = getLinkedMindspaceRefsIndex(db);
    const rows = db
      .prepare(`SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND is_deleted = 0 ORDER BY due_date_iso ASC, task_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>;
    const tasks = rows
      .map(rowToCalendarTask)
      .filter((t) => !viewerUserId || t.visibilityScope !== 'SELF' || t.ownerUserId === viewerUserId)
      .map((t) => ({
        ...t,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_task', t.taskId, t.homeId),
      }));
    return reply.send({ tasks });
  });

  fastify.get<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/tasks/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid task id');
      const row = findRowById(db, 'mihogar_calendar_tasks', 'task_id', id, request.query.homeId);
      if (!row || Number(row.is_deleted ?? 0) !== 0) {
        return reply.code(404).send({ error: 'Task not found', code: 'NOT_FOUND' });
      }
      const dto = rowToCalendarTask(row);
      const refsIdx = getLinkedMindspaceRefsIndex(db);
      return reply.send({
        ...dto,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_task', dto.taskId, dto.homeId),
      });
    },
  );

  fastify.post('/tasks', async (request, reply) => {
    const parsed = taskCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid task payload');
    }
    const d = parsed.data;
    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const taskId = d.taskId ?? nextEntityId(db, 'mihogar_calendar_tasks', 'task_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    const created: CalendarTaskDto = {
      taskId,
      homeId,
      ownerUserId: d.ownerUserId || conn?.userId || 'user_admin',
      ownerName: d.ownerName || conn?.displayName || 'Admin',
      title: d.title,
      notes: d.notes,
      dueDateIso: d.dueDateIso,
      dueTimeText: d.dueTimeText,
      priority: d.priority,
      visibilityScope: d.visibilityScope,
      isCompleted: d.isCompleted,
      completedAtMillis: d.isCompleted ? (d.completedAtMillis ?? updatedAtMillis) : null,
      isDeleted: false,
      updatedAtMillis,
    };

    db.prepare(`
      INSERT INTO mihogar_calendar_tasks (
        home_id, task_id, owner_user_id, owner_name, title, notes, due_date_iso,
        due_time_text, priority, visibility_scope, is_completed, completed_at_ms,
        is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_UPLOAD')
    `).run(
      created.homeId,
      created.taskId,
      created.ownerUserId,
      created.ownerName,
      created.title,
      created.notes,
      created.dueDateIso,
      created.dueTimeText,
      created.priority,
      created.visibilityScope,
      created.isCompleted ? 1 : 0,
      created.completedAtMillis,
      created.updatedAtMillis,
    );
    return reply.code(201).send(created);
  });

  const handleUpdateTask = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid task id');
    const parsed = taskUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid task update');
    }
    const existingRow = findRowById(db, 'mihogar_calendar_tasks', 'task_id', id, parsed.data.homeId);
    if (!existingRow) return reply.code(404).send({ error: 'Task not found', code: 'NOT_FOUND' });
    const existing = rowToCalendarTask(existingRow);
    const d = parsed.data;
    const nowMs = d.updatedAtMillis ?? Date.now();
    const isCompleted = d.isCompleted ?? existing.isCompleted;
    const completedAtMillis = isCompleted
      ? (d.completedAtMillis ?? existing.completedAtMillis ?? nowMs)
      : null;

    const updated: CalendarTaskDto = {
      ...existing,
      title: d.title ?? existing.title,
      notes: d.notes ?? existing.notes,
      dueDateIso: d.dueDateIso ?? existing.dueDateIso,
      dueTimeText: d.dueTimeText ?? existing.dueTimeText,
      priority: d.priority ?? existing.priority,
      visibilityScope: d.visibilityScope ?? existing.visibilityScope,
      isCompleted,
      completedAtMillis,
      updatedAtMillis: nowMs,
    };

    db.prepare(`
      UPDATE mihogar_calendar_tasks
      SET title = ?, notes = ?, due_date_iso = ?, due_time_text = ?, priority = ?,
          visibility_scope = ?, is_completed = ?, completed_at_ms = ?,
          updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND task_id = ?
    `).run(
      updated.title,
      updated.notes,
      updated.dueDateIso,
      updated.dueTimeText,
      updated.priority,
      updated.visibilityScope,
      updated.isCompleted ? 1 : 0,
      updated.completedAtMillis,
      updated.updatedAtMillis,
      updated.homeId,
      updated.taskId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/tasks/:id', handleUpdateTask);
  fastify.patch<{ Params: { id: string } }>('/tasks/:id', handleUpdateTask);

  fastify.post<{ Params: { id: string }; Body: { isCompleted?: boolean; homeId?: string } }>(
    '/tasks/:id/complete',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid task id');
      const parsed = taskCompleteSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid task completion payload');
      }
      const existingRow = findRowById(db, 'mihogar_calendar_tasks', 'task_id', id, parsed.data.homeId);
      if (!existingRow) return reply.code(404).send({ error: 'Task not found', code: 'NOT_FOUND' });
      const existing = rowToCalendarTask(existingRow);
      const isCompleted = parsed.data.isCompleted ?? true;
      const nowMs = Date.now();
      const completedAtMillis = isCompleted ? nowMs : null;

      db.prepare(`
        UPDATE mihogar_calendar_tasks
        SET is_completed = ?, completed_at_ms = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND task_id = ?
      `).run(isCompleted ? 1 : 0, completedAtMillis, nowMs, existing.homeId, existing.taskId);

      return reply.send({
        ...existing,
        isCompleted,
        completedAtMillis,
        updatedAtMillis: nowMs,
      });
    },
  );

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/tasks/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid task id');
      const row = findRowById(db, 'mihogar_calendar_tasks', 'task_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Task not found', code: 'NOT_FOUND' });
      db.prepare(`
        UPDATE mihogar_calendar_tasks
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND task_id = ?
      `).run(Date.now(), String(row.home_id), id);
      return reply.send({ ok: true, taskId: id, isDeleted: true });
    },
  );

  // --- Household Chores ---
  fastify.get<{ Querystring: { homeId?: string } }>('/chores', async (request, reply) => {
    const homeId = resolveActiveHomeId(db, request.query.homeId);
    const conn = getConnection(db);
    const viewerUserId = conn?.userId ?? null;
    const refsIdx = getLinkedMindspaceRefsIndex(db);
    const rows = db
      .prepare(`SELECT * FROM mihogar_household_chores WHERE home_id = ? AND is_deleted = 0 ORDER BY next_due_date_iso ASC, chore_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>;
    const chores = rows
      .map(rowToHouseholdChore)
      .filter(
        (c) =>
          !viewerUserId ||
          c.visibilityScope !== 'SELF' ||
          c.createdByUserId === viewerUserId ||
          c.assignedUserId === viewerUserId,
      )
      .map((c) => ({
        ...c,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_chore', c.choreId, c.homeId),
      }));
    return reply.send({ chores });
  });

  fastify.get<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/chores/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid chore id');
      const row = findRowById(db, 'mihogar_household_chores', 'chore_id', id, request.query.homeId);
      if (!row || Number(row.is_deleted ?? 0) !== 0) {
        return reply.code(404).send({ error: 'Chore not found', code: 'NOT_FOUND' });
      }
      const dto = rowToHouseholdChore(row);
      const refsIdx = getLinkedMindspaceRefsIndex(db);
      return reply.send({
        ...dto,
        linkedMindspaceRefs: refsIdx.getRefs('mihogar_chore', dto.choreId, dto.homeId),
      });
    },
  );

  fastify.post('/chores', async (request, reply) => {
    const parsed = choreCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid chore payload');
    }
    const d = parsed.data;
    const homeId = resolveActiveHomeId(db, d.homeId);
    ensureHomeRow(db, homeId);
    const conn = getConnection(db);
    const choreId = d.choreId ?? nextEntityId(db, 'mihogar_household_chores', 'chore_id', homeId);
    const updatedAtMillis = d.updatedAtMillis ?? Date.now();

    const created: HouseholdChoreDto = {
      choreId,
      homeId,
      title: d.title,
      notes: d.notes,
      scheduleMode: d.scheduleMode,
      repeatEveryDays: d.repeatEveryDays,
      daysOfWeekCsv: d.daysOfWeekCsv,
      scheduledTimeText: d.scheduledTimeText,
      nextDueDateIso: d.nextDueDateIso,
      assignedUserId: d.assignedUserId ?? null,
      assignedUserName: d.assignedUserName ?? null,
      visibilityScope: d.visibilityScope,
      createdByUserId: d.createdByUserId || conn?.userId || 'user_admin',
      lastDoneByUserId: null,
      lastDoneByName: null,
      lastDoneAtMillis: null,
      lastDoneDateText: null,
      completionHistoryJson: '[]',
      isDeleted: false,
      updatedAtMillis,
    };

    db.prepare(`
      INSERT INTO mihogar_household_chores (
        home_id, chore_id, title, notes, schedule_mode, repeat_every_days, days_of_week_csv,
        scheduled_time_text, next_due_date_iso, assigned_user_id, assigned_user_name,
        visibility_scope, created_by_user_id, completion_history_json, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, ?, 'PENDING_UPLOAD')
    `).run(
      created.homeId,
      created.choreId,
      created.title,
      created.notes,
      created.scheduleMode,
      created.repeatEveryDays,
      created.daysOfWeekCsv,
      created.scheduledTimeText,
      created.nextDueDateIso,
      created.assignedUserId,
      created.assignedUserName,
      created.visibilityScope,
      created.createdByUserId,
      created.updatedAtMillis,
    );
    return reply.code(201).send(created);
  });

  const handleUpdateChore = async (
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
  ) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid chore id');
    const parsed = choreUpdateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid chore update');
    }
    const existingRow = findRowById(db, 'mihogar_household_chores', 'chore_id', id, parsed.data.homeId);
    if (!existingRow) return reply.code(404).send({ error: 'Chore not found', code: 'NOT_FOUND' });
    const existing = rowToHouseholdChore(existingRow);
    const d = parsed.data;
    const updated: HouseholdChoreDto = {
      ...existing,
      title: d.title ?? existing.title,
      notes: d.notes ?? existing.notes,
      scheduleMode: d.scheduleMode ?? existing.scheduleMode,
      repeatEveryDays: d.repeatEveryDays ?? existing.repeatEveryDays,
      daysOfWeekCsv: d.daysOfWeekCsv ?? existing.daysOfWeekCsv,
      scheduledTimeText: d.scheduledTimeText ?? existing.scheduledTimeText,
      nextDueDateIso: d.nextDueDateIso ?? existing.nextDueDateIso,
      assignedUserId: d.assignedUserId !== undefined ? d.assignedUserId : existing.assignedUserId,
      assignedUserName:
        d.assignedUserName !== undefined ? d.assignedUserName : existing.assignedUserName,
      visibilityScope: d.visibilityScope ?? existing.visibilityScope,
      updatedAtMillis: d.updatedAtMillis ?? Date.now(),
    };

    db.prepare(`
      UPDATE mihogar_household_chores
      SET title = ?, notes = ?, schedule_mode = ?, repeat_every_days = ?, days_of_week_csv = ?,
          scheduled_time_text = ?, next_due_date_iso = ?, assigned_user_id = ?,
          assigned_user_name = ?, visibility_scope = ?, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND chore_id = ?
    `).run(
      updated.title,
      updated.notes,
      updated.scheduleMode,
      updated.repeatEveryDays,
      updated.daysOfWeekCsv,
      updated.scheduledTimeText,
      updated.nextDueDateIso,
      updated.assignedUserId,
      updated.assignedUserName,
      updated.visibilityScope,
      updated.updatedAtMillis,
      updated.homeId,
      updated.choreId,
    );
    return reply.send(updated);
  };

  fastify.put<{ Params: { id: string } }>('/chores/:id', handleUpdateChore);
  fastify.patch<{ Params: { id: string } }>('/chores/:id', handleUpdateChore);

  fastify.post<{
    Params: { id: string };
    Body: { completedDateIso?: string; doneByUserId?: string; doneByName?: string; homeId?: string };
  }>('/chores/:id/complete', async (request, reply) => {
    const id = parseNumericId(request.params.id);
    if (!id) return sendValidationError(reply, 'Invalid chore id');
    const parsed = choreCompleteSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error.issues[0]?.message ?? 'Invalid chore completion payload');
    }
    const existingRow = findRowById(db, 'mihogar_household_chores', 'chore_id', id, parsed.data.homeId);
    if (!existingRow) return reply.code(404).send({ error: 'Chore not found', code: 'NOT_FOUND' });
    const existing = rowToHouseholdChore(existingRow);

    const completedDateIso = parsed.data.completedDateIso || new Date().toISOString().slice(0, 10);
    if (!isValidIsoDate(completedDateIso)) {
      return sendValidationError(reply, 'completedDateIso must be YYYY-MM-DD');
    }

    const conn = getConnection(db);
    const doneByUserId = parsed.data.doneByUserId || conn?.userId || 'user_admin';
    const doneByName = parsed.data.doneByName || conn?.displayName || 'Admin';
    const nowMs = Date.now();
    const nextDueDateIso = computeNextChoreDueDate(existing, completedDateIso);
    const completionHistoryJson = appendChoreCompletionHistory(existing.completionHistoryJson, {
      doneByUserId,
      doneByName,
      doneAtMillis: nowMs,
      doneDateText: completedDateIso,
    });

    db.prepare(`
      UPDATE mihogar_household_chores
      SET next_due_date_iso = ?, last_done_by_user_id = ?, last_done_by_name = ?,
          last_done_at_ms = ?, last_done_date_text = ?, completion_history_json = ?,
          updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
      WHERE home_id = ? AND chore_id = ?
    `).run(
      nextDueDateIso,
      doneByUserId,
      doneByName,
      nowMs,
      completedDateIso,
      completionHistoryJson,
      nowMs,
      existing.homeId,
      existing.choreId,
    );

    return reply.send({
      ...existing,
      nextDueDateIso,
      lastDoneByUserId: doneByUserId,
      lastDoneByName: doneByName,
      lastDoneAtMillis: nowMs,
      lastDoneDateText: completedDateIso,
      completionHistoryJson,
      updatedAtMillis: nowMs,
    });
  });

  fastify.delete<{ Params: { id: string }; Querystring: { homeId?: string } }>(
    '/chores/:id',
    async (request, reply) => {
      const id = parseNumericId(request.params.id);
      if (!id) return sendValidationError(reply, 'Invalid chore id');
      const row = findRowById(db, 'mihogar_household_chores', 'chore_id', id, request.query.homeId);
      if (!row) return reply.code(404).send({ error: 'Chore not found', code: 'NOT_FOUND' });
      db.prepare(`
        UPDATE mihogar_household_chores
        SET is_deleted = 1, updated_at_ms = ?, sync_state = 'PENDING_UPLOAD'
        WHERE home_id = ? AND chore_id = ?
      `).run(Date.now(), String(row.home_id), id);
      return reply.send({ ok: true, choreId: id, isDeleted: true });
    },
  );
}
