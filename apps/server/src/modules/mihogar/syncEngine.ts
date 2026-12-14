import type { DatabaseSync } from 'node:sqlite';
import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarTaskDto,
  HomeSummaryDto,
  HomeSyncRequest,
  HomeSyncResponse,
  HouseholdChoreDto,
  InventoryObjectDto,
  MihogarConnectResponse,
  MihogarLoginRequest,
  MihogarModel3DResponse,
  MihogarSetPinRequest,
  MihogarSyncResultDto,
  MihogarSyncStatus,
  PastReceiptDto,
  PriceRecordDto,
  PurchaseRequestDto,
  ReceiptItemDto,
} from '@adstratica/shared';
import {
  MihogarClientError,
  MihogarCoreClient,
  chunkSyncRequest,
  emptySyncRequest,
  normalizeServerUrl,
} from './client.js';
import {
  ensureHomeRow,
  getConnection,
  listHomesFromDb,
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

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function normalizePurchaseRequest(req: PurchaseRequestDto, nowMs: number): PurchaseRequestDto {
  if (req.status === 'APROBADA') {
    return {
      ...req,
      status: 'COMPRADA',
      boughtAtMillis: req.boughtAtMillis ?? req.updatedAtMillis ?? nowMs,
    };
  }
  return req;
}

function isPurchaseRequestExpired(req: PurchaseRequestDto, nowMs: number): boolean {
  if (req.isDeleted) return true;
  if (req.status === 'COMPRADA') {
    const fulfilledAt = req.boughtAtMillis ?? req.updatedAtMillis ?? nowMs;
    if (nowMs - fulfilledAt > WEEK_MS) return true;
  }
  return false;
}

export function recomputeVisibleReceipt(
  receipt: PastReceiptDto,
  viewerUserId?: string | null,
): PastReceiptDto {
  const visibleItems: ReceiptItemDto[] = [];
  for (const item of receipt.items ?? []) {
    const vis = item.visibilityMode || 'PUBLIC';
    if (!viewerUserId || item.ownerUserId === viewerUserId || vis === 'PUBLIC') {
      visibleItems.push({ ...item });
    } else if (vis === 'HIDDEN') {
      continue;
    } else {
      visibleItems.push({
        ...item,
        realItemName: item.apparentItemName || 'Artículo de hogar',
        realUnitPriceClp:
          item.apparentUnitPriceClp !== null && item.apparentUnitPriceClp !== undefined
            ? item.apparentUnitPriceClp
            : item.realUnitPriceClp,
      });
    }
  }
  const subtotal = visibleItems.reduce(
    (sum, it) => sum + it.realUnitPriceClp * (it.quantity || 1) - (it.discountClp || 0),
    0,
  );
  const realTotalClp = Math.max(0, subtotal - (receipt.globalDiscountClp || 0));
  return {
    ...receipt,
    items: visibleItems,
    realTotalClp: receipt.items && receipt.items.length > 0 ? realTotalClp : receipt.realTotalClp,
  };
}

export function filterInventoryForViewer(
  items: InventoryObjectDto[],
  viewerUserId?: string | null,
): InventoryObjectDto[] {
  const out: InventoryObjectDto[] = [];
  for (const obj of items) {
    if (obj.isDeleted) continue;
    const vis = obj.visibilityMode || 'PUBLIC';
    if (!viewerUserId || obj.ownerUserId === viewerUserId || vis === 'PUBLIC') {
      out.push(obj);
    } else if (vis === 'HIDDEN') {
      continue;
    } else {
      out.push({
        ...obj,
        productName: obj.apparentItemName || 'Artículo reservado',
        unitPriceClp:
          obj.apparentValueClp !== null && obj.apparentValueClp !== undefined
            ? obj.apparentValueClp
            : obj.unitPriceClp,
        apparentItemName: null,
      });
    }
  }
  return out;
}

export function getSyncStatus(db: DatabaseSync): MihogarSyncStatus {
  const conn = getConnection(db);
  if (!conn) {
    return {
      configured: false,
      serverUrl: null,
      homeId: null,
      homeName: null,
      lastSyncAtMs: null,
      lastError: null,
      connected: false,
    };
  }
  const activeHomeId = conn.activeHomeId ?? resolveActiveHomeId(db);
  const homeRow = db
    .prepare(`SELECT name FROM mihogar_homes WHERE home_id = ?`)
    .get(activeHomeId) as { name: string } | undefined;

  return {
    configured: Boolean(conn.apiToken),
    serverUrl: conn.serverUrl,
    homeId: activeHomeId,
    homeName: homeRow?.name ?? activeHomeId,
    lastSyncAtMs: conn.lastSyncAtMs,
    lastError: conn.lastError,
    username: conn.username,
    userId: conn.userId,
    displayName: conn.displayName,
    connected: Boolean(conn.apiToken),
  };
}

function upsertHomes(db: DatabaseSync, homes: HomeSummaryDto[], nowMs: number): void {
  const stmt = db.prepare(`
    INSERT INTO mihogar_homes (
      home_id, name, description, user_role, sector_count, storage_count, object_count, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(home_id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      user_role = excluded.user_role,
      sector_count = excluded.sector_count,
      storage_count = excluded.storage_count,
      object_count = excluded.object_count,
      updated_at_ms = excluded.updated_at_ms
  `);
  for (const h of homes) {
    stmt.run(
      h.homeId,
      h.name,
      h.description ?? '',
      h.userRole ?? 'MEMBER',
      h.sectorCount ?? 0,
      h.storageCount ?? 0,
      h.objectCount ?? 0,
      nowMs,
    );
  }
}

export async function connectMihogar(
  db: DatabaseSync,
  req: MihogarLoginRequest,
): Promise<{ statusCode: number; body: MihogarConnectResponse }> {
  const serverUrl = normalizeServerUrl(req.serverUrl);
  const client = new MihogarCoreClient(serverUrl);
  const nowMs = Date.now();

  const authRes = await client.login(req.username.trim(), req.pin ?? '');
  if (authRes.status === 'MUST_SET_PIN' || !authRes.apiToken) {
    db.prepare(
      `INSERT INTO mihogar_connections (
        id, server_url, username, user_id, display_name, api_token, active_home_id, is_admin, last_error, updated_at_ms
      ) VALUES ('default', ?, ?, ?, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        server_url = excluded.server_url,
        username = excluded.username,
        user_id = excluded.user_id,
        display_name = excluded.display_name,
        api_token = NULL,
        active_home_id = COALESCE(excluded.active_home_id, mihogar_connections.active_home_id),
        is_admin = excluded.is_admin,
        last_error = excluded.last_error,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      serverUrl,
      authRes.username ?? req.username.trim(),
      authRes.userId,
      authRes.displayName,
      req.homeId ?? null,
      authRes.isAdmin ? 1 : 0,
      authRes.message,
      nowMs,
    );

    const statusCode = authRes.status === 'MUST_SET_PIN' ? 200 : 401;
    return {
      statusCode,
      body: {
        ok: false,
        connected: false,
        status: authRes.status,
        message: authRes.message,
        userId: authRes.userId,
        username: authRes.username,
        displayName: authRes.displayName,
        isAdmin: authRes.isAdmin,
        activeHomeId: req.homeId ?? null,
        homes: [],
        code: authRes.status,
      },
    };
  }

  const homes = await client.getHomes(authRes.apiToken);
  const requestedHome = req.homeId?.trim();
  const activeHomeId =
    requestedHome && homes.some((h) => h.homeId === requestedHome)
      ? requestedHome
      : requestedHome || homes[0]?.homeId || 'depto_principal';

  db.exec('BEGIN IMMEDIATE');
  try {
    upsertHomes(db, homes, nowMs);
    db.prepare(
      `INSERT INTO mihogar_connections (
        id, server_url, username, user_id, display_name, api_token, active_home_id, is_admin, last_error, updated_at_ms
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        server_url = excluded.server_url,
        username = excluded.username,
        user_id = excluded.user_id,
        display_name = excluded.display_name,
        api_token = excluded.api_token,
        active_home_id = excluded.active_home_id,
        is_admin = excluded.is_admin,
        last_error = NULL,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      serverUrl,
      authRes.username ?? req.username.trim(),
      authRes.userId,
      authRes.displayName,
      authRes.apiToken,
      activeHomeId,
      authRes.isAdmin ? 1 : 0,
      nowMs,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      connected: true,
      status: authRes.status,
      message: authRes.message,
      userId: authRes.userId,
      username: authRes.username,
      displayName: authRes.displayName,
      isAdmin: authRes.isAdmin,
      activeHomeId,
      homes,
    },
  };
}

export async function setPinMihogar(
  db: DatabaseSync,
  req: MihogarSetPinRequest,
): Promise<MihogarConnectResponse> {
  const existing = getConnection(db);
  const serverUrl = normalizeServerUrl(req.serverUrl ?? existing?.serverUrl ?? '');
  const client = new MihogarCoreClient(serverUrl);
  const nowMs = Date.now();

  const authRes = await client.setPin(req.username.trim(), req.newPin.trim());
  if (!authRes.apiToken) {
    throw new MihogarClientError(400, 'BAD_REQUEST', authRes.message || 'Failed to set PIN');
  }

  const homes = await client.getHomes(authRes.apiToken);
  const activeHomeId = req.homeId?.trim() || existing?.activeHomeId || homes[0]?.homeId || 'depto_principal';

  db.exec('BEGIN IMMEDIATE');
  try {
    upsertHomes(db, homes, nowMs);
    db.prepare(
      `INSERT INTO mihogar_connections (
        id, server_url, username, user_id, display_name, api_token, active_home_id, is_admin, last_error, updated_at_ms
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        server_url = excluded.server_url,
        username = excluded.username,
        user_id = excluded.user_id,
        display_name = excluded.display_name,
        api_token = excluded.api_token,
        active_home_id = excluded.active_home_id,
        is_admin = excluded.is_admin,
        last_error = NULL,
        updated_at_ms = excluded.updated_at_ms`,
    ).run(
      serverUrl,
      authRes.username ?? req.username.trim(),
      authRes.userId,
      authRes.displayName,
      authRes.apiToken,
      activeHomeId,
      authRes.isAdmin ? 1 : 0,
      nowMs,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    ok: true,
    connected: true,
    status: authRes.status,
    message: authRes.message,
    userId: authRes.userId,
    username: authRes.username,
    displayName: authRes.displayName,
    isAdmin: authRes.isAdmin,
    activeHomeId,
    homes,
  };
}

export function disconnectMihogar(db: DatabaseSync): void {
  db.prepare(`DELETE FROM mihogar_connections WHERE id = 'default'`).run();
}

export async function refreshHomesFromMihogar(db: DatabaseSync): Promise<HomeSummaryDto[]> {
  const conn = getConnection(db);
  if (!conn?.apiToken) {
    return listHomesFromDb(db);
  }
  try {
    const client = new MihogarCoreClient(conn.serverUrl);
    const homes = await client.getHomes(conn.apiToken);
    upsertHomes(db, homes, Date.now());
    return homes;
  } catch {
    return listHomesFromDb(db);
  }
}

interface PendingSnapshot {
  req: HomeSyncRequest;
  sectorTs: Map<number, number>;
  locationTs: Map<number, number>;
  inventoryTs: Map<number, number>;
  purchaseTs: Map<number, number>;
  activityTs: Map<number, number>;
  dayOffTs: Map<number, number>;
  taskTs: Map<number, number>;
  choreTs: Map<number, number>;
  pushedCount: number;
}

function collectPendingUploads(db: DatabaseSync, homeId: string): PendingSnapshot {
  const nowMs = Date.now();
  const req = emptySyncRequest(nowMs);

  const sectorRows = db
    .prepare(`SELECT * FROM mihogar_sectors WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const sectorTs = new Map<number, number>();
  for (const r of sectorRows) {
    const dto = rowToSector(r);
    req.sectors3D.push(dto);
    sectorTs.set(dto.sectorId, dto.updatedAtMillis);
  }

  const locRows = db
    .prepare(`SELECT * FROM mihogar_locations WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const locationTs = new Map<number, number>();
  for (const r of locRows) {
    const dto = rowToLocation(r);
    req.locations3D.push(dto);
    locationTs.set(dto.locationId, dto.updatedAtMillis);
  }

  const invRows = db
    .prepare(`SELECT * FROM mihogar_inventory WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const inventoryTs = new Map<number, number>();
  for (const r of invRows) {
    const dto = rowToInventory(r);
    req.inventoryObjects.push(dto);
    inventoryTs.set(dto.inventoryId, dto.updatedAtMillis);
  }

  const prRows = db
    .prepare(`SELECT * FROM mihogar_purchase_requests WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const purchaseTs = new Map<number, number>();
  for (const r of prRows) {
    const dto = normalizePurchaseRequest(rowToPurchaseRequest(r), nowMs);
    req.purchaseRequests.push(dto);
    purchaseTs.set(dto.requestId, dto.updatedAtMillis);
  }

  const actRows = db
    .prepare(`SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const activityTs = new Map<number, number>();
  for (const r of actRows) {
    const dto = rowToCalendarActivity(r);
    req.calendarActivities.push(dto);
    activityTs.set(dto.activityId, dto.updatedAtMillis);
  }

  const dayOffRows = db
    .prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const dayOffTs = new Map<number, number>();
  for (const r of dayOffRows) {
    const dto = rowToCalendarDayOff(r);
    req.calendarDaysOff.push(dto);
    dayOffTs.set(dto.dayOffId, dto.updatedAtMillis);
  }

  const taskRows = db
    .prepare(`SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const taskTs = new Map<number, number>();
  for (const r of taskRows) {
    const dto = rowToCalendarTask(r);
    req.calendarTasks.push(dto);
    taskTs.set(dto.taskId, dto.updatedAtMillis);
  }

  const choreRows = db
    .prepare(`SELECT * FROM mihogar_household_chores WHERE home_id = ? AND sync_state = 'PENDING_UPLOAD'`)
    .all(homeId) as Array<Record<string, unknown>>;
  const choreTs = new Map<number, number>();
  for (const r of choreRows) {
    const dto = rowToHouseholdChore(r);
    req.householdChores.push(dto);
    choreTs.set(dto.choreId, dto.updatedAtMillis);
  }

  const pushedCount =
    req.sectors3D.length +
    req.locations3D.length +
    req.inventoryObjects.length +
    req.purchaseRequests.length +
    req.calendarActivities.length +
    req.calendarDaysOff.length +
    req.calendarTasks.length +
    req.householdChores.length;

  return {
    req,
    sectorTs,
    locationTs,
    inventoryTs,
    purchaseTs,
    activityTs,
    dayOffTs,
    taskTs,
    choreTs,
    pushedCount,
  };
}

function markUploadedIfUnchanged(
  db: DatabaseSync,
  homeId: string,
  table: string,
  idCol: string,
  map: Map<number, number>,
  supportsTombstone: boolean,
): void {
  const markSynced = db.prepare(
    `UPDATE ${table} SET sync_state = 'SYNCED' WHERE home_id = ? AND ${idCol} = ? AND updated_at_ms = ?`,
  );
  const deleteTombstone = supportsTombstone
    ? db.prepare(
        `DELETE FROM ${table} WHERE home_id = ? AND ${idCol} = ? AND is_deleted = 1 AND updated_at_ms = ?`,
      )
    : null;

  for (const [id, ts] of map.entries()) {
    if (deleteTombstone) {
      deleteTombstone.run(homeId, id, ts);
    }
    markSynced.run(homeId, id, ts);
  }
}

function pruneMissingSynced(
  db: DatabaseSync,
  homeId: string,
  table: string,
  idCol: string,
  remoteIds: Set<number>,
): void {
  const localSynced = db
    .prepare(`SELECT ${idCol} AS id FROM ${table} WHERE home_id = ? AND sync_state = 'SYNCED'`)
    .all(homeId) as Array<{ id: number }>;
  const delStmt = db.prepare(
    `DELETE FROM ${table} WHERE home_id = ? AND ${idCol} = ? AND sync_state = 'SYNCED'`,
  );
  for (const row of localSynced) {
    if (!remoteIds.has(Number(row.id))) {
      delStmt.run(homeId, Number(row.id));
    }
  }
}

export function applyRemoteSyncSnapshot(
  db: DatabaseSync,
  homeId: string,
  res: HomeSyncResponse,
  pushedSnapshot: PendingSnapshot | null,
): number {
  const nowMs = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureHomeRow(db, homeId, res.homeName || homeId);

    if (pushedSnapshot) {
      markUploadedIfUnchanged(db, homeId, 'mihogar_sectors', 'sector_id', pushedSnapshot.sectorTs, false);
      markUploadedIfUnchanged(db, homeId, 'mihogar_locations', 'location_id', pushedSnapshot.locationTs, false);
      markUploadedIfUnchanged(db, homeId, 'mihogar_inventory', 'inventory_id', pushedSnapshot.inventoryTs, true);
      markUploadedIfUnchanged(db, homeId, 'mihogar_purchase_requests', 'request_id', pushedSnapshot.purchaseTs, true);
      markUploadedIfUnchanged(db, homeId, 'mihogar_calendar_activities', 'activity_id', pushedSnapshot.activityTs, true);
      markUploadedIfUnchanged(db, homeId, 'mihogar_calendar_days_off', 'day_off_id', pushedSnapshot.dayOffTs, true);
      markUploadedIfUnchanged(db, homeId, 'mihogar_calendar_tasks', 'task_id', pushedSnapshot.taskTs, true);
      markUploadedIfUnchanged(db, homeId, 'mihogar_household_chores', 'chore_id', pushedSnapshot.choreTs, true);
    }

    // 1. Sectors (LWW >= for SYNCED or older local; never overwrite newer local PENDING_UPLOAD)
    const upsertSector = db.prepare(`
      INSERT INTO mihogar_sectors (
        home_id, sector_id, name, pos_x, pos_y, pos_z, width_x, height_y, depth_z,
        color_hex, rot_y_deg, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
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
        sync_state = 'SYNCED'
      WHERE mihogar_sectors.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_sectors.updated_at_ms
    `);
    const remoteSectorIds = new Set<number>();
    for (const s of res.sectors3D ?? []) {
      remoteSectorIds.add(s.sectorId);
      upsertSector.run(
        homeId,
        s.sectorId,
        s.name,
        s.posX,
        s.posY,
        s.posZ,
        s.widthX,
        s.heightY,
        s.depthZ,
        s.colorHex,
        s.rotYDeg,
        s.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_sectors', 'sector_id', remoteSectorIds);

    // 2. Locations
    const upsertLoc = db.prepare(`
      INSERT INTO mihogar_locations (
        home_id, location_id, sector_id, name, sub_compartment, storage_type,
        rel_x, rel_y, rel_z, box_width, box_height, box_depth, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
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
        sync_state = 'SYNCED'
      WHERE mihogar_locations.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_locations.updated_at_ms
    `);
    const remoteLocIds = new Set<number>();
    for (const l of res.locations3D ?? []) {
      remoteLocIds.add(l.locationId);
      upsertLoc.run(
        homeId,
        l.locationId,
        l.sectorId,
        l.name,
        l.subCompartment ?? 'General',
        l.storageType ?? 'AMBIENTE',
        l.relX,
        l.relY,
        l.relZ,
        l.boxWidth,
        l.boxHeight,
        l.boxDepth,
        l.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_locations', 'location_id', remoteLocIds);

    // 3. Inventory
    const upsertInv = db.prepare(`
      INSERT INTO mihogar_inventory (
        home_id, inventory_id, product_id, product_name, location_id, owner_user_id,
        current_quantity, min_threshold, shelf_height_ratio, visibility_mode,
        apparent_item_name, apparent_value_clp, unit_price_clp, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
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
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_inventory.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_inventory.updated_at_ms
    `);
    const conn = getConnection(db);
    const viewerUserId = conn?.userId ?? null;
    const remoteInvIds = new Set<number>();
    for (const o of res.inventoryObjects ?? []) {
      if (o.isDeleted) continue;
      remoteInvIds.add(o.inventoryId);
      const isRemoteMaskedCamouflaged =
        o.visibilityMode === 'CAMOUFLAGED' &&
        Boolean(viewerUserId) &&
        o.ownerUserId !== viewerUserId &&
        (o.apparentItemName === null || o.apparentItemName === undefined);
      upsertInv.run(
        homeId,
        o.inventoryId,
        o.productId ?? o.inventoryId,
        o.productName,
        o.locationId,
        o.ownerUserId ?? '',
        o.currentQuantity,
        o.minThreshold ?? 1,
        o.shelfHeightRatio ?? 0.5,
        o.visibilityMode ?? 'PUBLIC',
        isRemoteMaskedCamouflaged ? o.productName : (o.apparentItemName ?? null),
        isRemoteMaskedCamouflaged ? o.unitPriceClp : (o.apparentValueClp ?? null),
        o.unitPriceClp ?? 0,
        0,
        o.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_inventory', 'inventory_id', remoteInvIds);

    // 4. Price Records (append-only deduplicated by (home_id, record_id, recorded_at_millis))
    const upsertPrice = db.prepare(`
      INSERT OR IGNORE INTO mihogar_price_records (
        home_id, record_id, barcode_ean, product_name, store_name, captured_price_clp,
        normal_price_clp, promo_min_qty, promo_bundle_price_clp, unit_measure_price_text,
        is_offer, offer_validity_text, captured_by_user_id, recorded_date_text,
        recorded_at_millis, is_deleted, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'SYNCED')
    `);
    for (const p of res.priceRecords ?? []) {
      upsertPrice.run(
        homeId,
        p.recordId,
        p.barcodeEan ?? null,
        p.productName ?? '',
        p.storeName ?? 'Lider',
        p.capturedPriceClp,
        p.normalPriceClp ?? null,
        p.promoMinQty ?? null,
        p.promoBundlePriceClp ?? null,
        p.unitMeasurePriceText ?? null,
        p.isOffer ? 1 : 0,
        p.offerValidityText ?? null,
        p.capturedByUserId ?? '',
        p.recordedDateText ?? '',
        p.recordedAtMillis,
      );
    }

    // 5. Past Receipts + normalized Receipt Items (LWW >=)
    const upsertReceipt = db.prepare(`
      INSERT INTO mihogar_past_receipts (
        home_id, receipt_id, store_name, branch_name, folio_number, purchase_date_text,
        buyer_user_id, real_total_clp, global_discount_clp, items_json, updated_at_millis,
        is_deleted, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'SYNCED')
      ON CONFLICT(home_id, receipt_id) DO UPDATE SET
        store_name = excluded.store_name,
        branch_name = excluded.branch_name,
        folio_number = excluded.folio_number,
        purchase_date_text = excluded.purchase_date_text,
        buyer_user_id = excluded.buyer_user_id,
        real_total_clp = excluded.real_total_clp,
        global_discount_clp = excluded.global_discount_clp,
        items_json = excluded.items_json,
        updated_at_millis = excluded.updated_at_millis,
        sync_state = 'SYNCED'
      WHERE excluded.updated_at_millis >= mihogar_past_receipts.updated_at_millis
    `);
    const deleteReceiptItems = db.prepare(
      `DELETE FROM mihogar_receipt_items WHERE home_id = ? AND receipt_id = ?`,
    );
    const insertReceiptItem = db.prepare(`
      INSERT OR REPLACE INTO mihogar_receipt_items (
        home_id, receipt_item_id, receipt_id, owner_user_id, barcode_ean, real_item_name,
        quantity, real_unit_price_clp, discount_clp, visibility_mode,
        apparent_item_name, apparent_unit_price_clp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const rc of res.pastReceipts ?? []) {
      const items = rc.items ?? [];
      upsertReceipt.run(
        homeId,
        rc.receiptId,
        rc.storeName ?? 'Lider',
        rc.branchName ?? '',
        rc.folioNumber ?? '',
        rc.purchaseDateText ?? '',
        rc.buyerUserId ?? 'user_admin',
        rc.realTotalClp ?? 0,
        rc.globalDiscountClp ?? 0,
        JSON.stringify(items),
        rc.updatedAtMillis,
      );
      deleteReceiptItems.run(homeId, rc.receiptId);
      for (const it of items) {
        insertReceiptItem.run(
          homeId,
          it.receiptItemId,
          rc.receiptId,
          it.ownerUserId ?? '',
          it.barcodeEan ?? null,
          it.realItemName,
          it.quantity ?? 1,
          it.realUnitPriceClp,
          it.discountClp ?? 0,
          it.visibilityMode ?? 'PUBLIC',
          it.apparentItemName ?? null,
          it.apparentUnitPriceClp ?? null,
        );
      }
    }

    // 6. Purchase Requests (normalize APROBADA -> COMPRADA & prune expired >7d)
    const upsertPR = db.prepare(`
      INSERT INTO mihogar_purchase_requests (
        home_id, request_id, requester_user_id, requester_name, requested_item_name,
        quantity, estimated_price_clp, visibility_mode, apparent_item_name, apparent_price_clp,
        status, target_scope, items_json, bought_at_ms, bought_by_user_id, bought_by_name,
        is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
      ON CONFLICT(home_id, request_id) DO UPDATE SET
        requester_user_id = excluded.requester_user_id,
        requester_name = excluded.requester_name,
        requested_item_name = excluded.requested_item_name,
        quantity = excluded.quantity,
        estimated_price_clp = excluded.estimated_price_clp,
        visibility_mode = excluded.visibility_mode,
        apparent_item_name = excluded.apparent_item_name,
        apparent_price_clp = excluded.apparent_price_clp,
        status = excluded.status,
        target_scope = excluded.target_scope,
        items_json = excluded.items_json,
        bought_at_ms = excluded.bought_at_ms,
        bought_by_user_id = excluded.bought_by_user_id,
        bought_by_name = excluded.bought_by_name,
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_purchase_requests.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_purchase_requests.updated_at_ms
    `);
    const remotePrIds = new Set<number>();
    for (const rawPr of res.purchaseRequests ?? []) {
      const pr = normalizePurchaseRequest(rawPr, nowMs);
      if (isPurchaseRequestExpired(pr, nowMs)) continue;
      remotePrIds.add(pr.requestId);
      upsertPR.run(
        homeId,
        pr.requestId,
        pr.requesterUserId ?? '',
        pr.requesterName ?? '',
        pr.requestedItemName,
        pr.quantity ?? 1,
        pr.estimatedPriceClp ?? 0,
        pr.visibilityMode ?? 'PUBLIC',
        pr.apparentItemName ?? null,
        pr.apparentPriceClp ?? null,
        pr.status ?? 'PENDIENTE',
        pr.targetScope ?? 'EVERYONE',
        pr.itemsJson ?? '[]',
        pr.boughtAtMillis ?? null,
        pr.boughtByUserId ?? null,
        pr.boughtByName ?? null,
        0,
        pr.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_purchase_requests', 'request_id', remotePrIds);
    // Also expire old local purchase requests (>7d COMPRADA)
    db.prepare(
      `DELETE FROM mihogar_purchase_requests
       WHERE home_id = ? AND status = 'COMPRADA'
         AND COALESCE(bought_at_ms, updated_at_ms) < ?`,
    ).run(homeId, nowMs - WEEK_MS);

    // 7. Calendar Activities
    const upsertAct = db.prepare(`
      INSERT INTO mihogar_calendar_activities (
        home_id, activity_id, owner_user_id, owner_name, title, activity_type,
        visibility_scope, color_hex, location, notes, is_recurring_weekly,
        start_date_iso, end_date_iso, is_all_day, start_time_text, end_time_text,
        blocks_json, lunch_breaks_json, google_calendar_id, google_event_id,
        is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
      ON CONFLICT(home_id, activity_id) DO UPDATE SET
        owner_user_id = excluded.owner_user_id,
        owner_name = excluded.owner_name,
        title = excluded.title,
        activity_type = excluded.activity_type,
        visibility_scope = excluded.visibility_scope,
        color_hex = excluded.color_hex,
        location = excluded.location,
        notes = excluded.notes,
        is_recurring_weekly = excluded.is_recurring_weekly,
        start_date_iso = excluded.start_date_iso,
        end_date_iso = excluded.end_date_iso,
        is_all_day = excluded.is_all_day,
        start_time_text = excluded.start_time_text,
        end_time_text = excluded.end_time_text,
        blocks_json = excluded.blocks_json,
        lunch_breaks_json = excluded.lunch_breaks_json,
        google_calendar_id = excluded.google_calendar_id,
        google_event_id = excluded.google_event_id,
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_calendar_activities.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_calendar_activities.updated_at_ms
    `);
    const remoteActIds = new Set<number>();
    for (const a of res.calendarActivities ?? []) {
      if (a.isDeleted) continue;
      remoteActIds.add(a.activityId);
      upsertAct.run(
        homeId,
        a.activityId,
        a.ownerUserId ?? '',
        a.ownerName ?? '',
        a.title,
        a.activityType ?? 'EVENT',
        a.visibilityScope ?? 'EVERYONE',
        a.colorHex ?? 4281908984,
        a.location ?? '',
        a.notes ?? '',
        a.isRecurringWeekly ? 1 : 0,
        a.startDateIso,
        a.endDateIso ?? '',
        a.isAllDay ? 1 : 0,
        a.startTimeText ?? '',
        a.endTimeText ?? '',
        a.blocksJson ?? '[]',
        a.lunchBreaksJson ?? '[]',
        a.googleCalendarId ?? null,
        a.googleEventId ?? null,
        0,
        a.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_calendar_activities', 'activity_id', remoteActIds);

    // 8. Calendar Days Off
    const upsertDayOff = db.prepare(`
      INSERT INTO mihogar_calendar_days_off (
        home_id, day_off_id, owner_user_id, owner_name, title, start_date_iso, end_date_iso,
        is_full_day, start_time_text, end_time_text, target_activity_type, target_activity_id,
        color_hex, visibility_scope, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
      ON CONFLICT(home_id, day_off_id) DO UPDATE SET
        owner_user_id = excluded.owner_user_id,
        owner_name = excluded.owner_name,
        title = excluded.title,
        start_date_iso = excluded.start_date_iso,
        end_date_iso = excluded.end_date_iso,
        is_full_day = excluded.is_full_day,
        start_time_text = excluded.start_time_text,
        end_time_text = excluded.end_time_text,
        target_activity_type = excluded.target_activity_type,
        target_activity_id = excluded.target_activity_id,
        color_hex = excluded.color_hex,
        visibility_scope = excluded.visibility_scope,
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_calendar_days_off.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_calendar_days_off.updated_at_ms
    `);
    const remoteDayOffIds = new Set<number>();
    for (const d of res.calendarDaysOff ?? []) {
      if (d.isDeleted) continue;
      remoteDayOffIds.add(d.dayOffId);
      upsertDayOff.run(
        homeId,
        d.dayOffId,
        d.ownerUserId ?? '',
        d.ownerName ?? '',
        d.title,
        d.startDateIso,
        d.endDateIso ?? d.startDateIso,
        d.isFullDay ? 1 : 0,
        d.startTimeText ?? '',
        d.endTimeText ?? '',
        d.targetActivityType ?? 'ALL',
        d.targetActivityId ?? null,
        d.colorHex ?? 4294287883,
        d.visibilityScope ?? 'EVERYONE',
        0,
        d.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_calendar_days_off', 'day_off_id', remoteDayOffIds);

    // 9. Calendar Tasks
    const upsertTask = db.prepare(`
      INSERT INTO mihogar_calendar_tasks (
        home_id, task_id, owner_user_id, owner_name, title, notes, due_date_iso,
        due_time_text, priority, visibility_scope, is_completed, completed_at_ms,
        is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
      ON CONFLICT(home_id, task_id) DO UPDATE SET
        owner_user_id = excluded.owner_user_id,
        owner_name = excluded.owner_name,
        title = excluded.title,
        notes = excluded.notes,
        due_date_iso = excluded.due_date_iso,
        due_time_text = excluded.due_time_text,
        priority = excluded.priority,
        visibility_scope = excluded.visibility_scope,
        is_completed = excluded.is_completed,
        completed_at_ms = excluded.completed_at_ms,
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_calendar_tasks.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_calendar_tasks.updated_at_ms
    `);
    const remoteTaskIds = new Set<number>();
    for (const t of res.calendarTasks ?? []) {
      if (t.isDeleted) continue;
      remoteTaskIds.add(t.taskId);
      upsertTask.run(
        homeId,
        t.taskId,
        t.ownerUserId ?? '',
        t.ownerName ?? '',
        t.title,
        t.notes ?? '',
        t.dueDateIso,
        t.dueTimeText ?? '',
        t.priority ?? 'NORMAL',
        t.visibilityScope ?? 'EVERYONE',
        t.isCompleted ? 1 : 0,
        t.completedAtMillis ?? null,
        0,
        t.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_calendar_tasks', 'task_id', remoteTaskIds);

    // 10. Household Chores
    const upsertChore = db.prepare(`
      INSERT INTO mihogar_household_chores (
        home_id, chore_id, title, notes, schedule_mode, repeat_every_days, days_of_week_csv,
        scheduled_time_text, next_due_date_iso, assigned_user_id, assigned_user_name,
        visibility_scope, created_by_user_id, last_done_by_user_id, last_done_by_name,
        last_done_at_ms, last_done_date_text, completion_history_json, is_deleted, updated_at_ms, sync_state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
      ON CONFLICT(home_id, chore_id) DO UPDATE SET
        title = excluded.title,
        notes = excluded.notes,
        schedule_mode = excluded.schedule_mode,
        repeat_every_days = excluded.repeat_every_days,
        days_of_week_csv = excluded.days_of_week_csv,
        scheduled_time_text = excluded.scheduled_time_text,
        next_due_date_iso = excluded.next_due_date_iso,
        assigned_user_id = excluded.assigned_user_id,
        assigned_user_name = excluded.assigned_user_name,
        visibility_scope = excluded.visibility_scope,
        created_by_user_id = excluded.created_by_user_id,
        last_done_by_user_id = excluded.last_done_by_user_id,
        last_done_by_name = excluded.last_done_by_name,
        last_done_at_ms = excluded.last_done_at_ms,
        last_done_date_text = excluded.last_done_date_text,
        completion_history_json = excluded.completion_history_json,
        is_deleted = excluded.is_deleted,
        updated_at_ms = excluded.updated_at_ms,
        sync_state = 'SYNCED'
      WHERE mihogar_household_chores.sync_state = 'SYNCED' OR excluded.updated_at_ms >= mihogar_household_chores.updated_at_ms
    `);
    const remoteChoreIds = new Set<number>();
    for (const ch of res.householdChores ?? []) {
      if (ch.isDeleted) continue;
      remoteChoreIds.add(ch.choreId);
      upsertChore.run(
        homeId,
        ch.choreId,
        ch.title,
        ch.notes ?? '',
        ch.scheduleMode ?? 'EVERY_N_DAYS',
        ch.repeatEveryDays ?? 3,
        ch.daysOfWeekCsv ?? '',
        ch.scheduledTimeText ?? '',
        ch.nextDueDateIso,
        ch.assignedUserId ?? null,
        ch.assignedUserName ?? null,
        ch.visibilityScope ?? 'EVERYONE',
        ch.createdByUserId ?? '',
        ch.lastDoneByUserId ?? null,
        ch.lastDoneByName ?? null,
        ch.lastDoneAtMillis ?? null,
        ch.lastDoneDateText ?? null,
        ch.completionHistoryJson ?? '[]',
        0,
        ch.updatedAtMillis,
      );
    }
    pruneMissingSynced(db, homeId, 'mihogar_household_chores', 'chore_id', remoteChoreIds);

    // Update home counts and connection metadata
    db.prepare(
      `UPDATE mihogar_homes
       SET name = ?,
           sector_count = ?,
           storage_count = ?,
           object_count = ?,
           last_synced_at_ms = ?,
           updated_at_ms = ?
       WHERE home_id = ?`,
    ).run(
      res.homeName || homeId,
      remoteSectorIds.size,
      remoteLocIds.size,
      remoteInvIds.size,
      nowMs,
      nowMs,
      homeId,
    );

    db.prepare(
      `UPDATE mihogar_connections
       SET active_home_id = ?, last_sync_at_ms = ?, last_error = NULL, updated_at_ms = ?
       WHERE id = 'default'`,
    ).run(homeId, nowMs, nowMs);

    db.exec('COMMIT');

    return (
      remoteSectorIds.size +
      remoteLocIds.size +
      remoteInvIds.size +
      (res.priceRecords?.length ?? 0) +
      (res.pastReceipts?.length ?? 0) +
      remotePrIds.size +
      remoteActIds.size +
      remoteDayOffIds.size +
      remoteTaskIds.size +
      remoteChoreIds.size
    );
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export async function syncMihogarHome(
  db: DatabaseSync,
  homeIdArg?: string,
  mode: 'two-way' | 'pull' = 'two-way',
): Promise<MihogarSyncResultDto> {
  const conn = getConnection(db);
  const homeId = resolveActiveHomeId(db, homeIdArg);

  if (!conn?.apiToken) {
    throw new MihogarClientError(400, 'BAD_REQUEST', 'MiHogar-Core is not connected');
  }

  const client = new MihogarCoreClient(conn.serverUrl);

  try {
    if (mode === 'pull') {
      const response = await client.getModel3d(conn.apiToken, homeId);
      const pulledCount = applyRemoteSyncSnapshot(db, homeId, response, null);
      return {
        ok: true,
        synced: true,
        homeId: response.homeId,
        homeName: response.homeName,
        serverTimestampMillis: response.serverTimestampMillis,
        pushedCount: 0,
        pulledCount,
        status: 'OK',
      };
    }

    const pending = collectPendingUploads(db, homeId);
    const chunks = chunkSyncRequest(pending.req);

    let lastResponse: HomeSyncResponse | null = null;
    for (const chunk of chunks) {
      lastResponse = await client.syncHome(conn.apiToken, homeId, chunk);
    }
    if (!lastResponse) {
      lastResponse = await client.syncHome(conn.apiToken, homeId, pending.req);
    }

    const pulledCount = applyRemoteSyncSnapshot(db, homeId, lastResponse, pending);
    return {
      ok: true,
      synced: true,
      homeId: lastResponse.homeId,
      homeName: lastResponse.homeName,
      serverTimestampMillis: lastResponse.serverTimestampMillis,
      pushedCount: pending.pushedCount,
      pulledCount,
      status: 'OK',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE mihogar_connections SET last_error = ?, updated_at_ms = ? WHERE id = 'default'`,
    ).run(msg, Date.now());
    throw err;
  }
}

export function getLocalModel3d(
  db: DatabaseSync,
  homeIdArg?: string,
): MihogarModel3DResponse {
  const homeId = resolveActiveHomeId(db, homeIdArg);
  const conn = getConnection(db);
  const viewerUserId = conn?.userId ?? null;
  const nowMs = Date.now();

  const homeRow = db
    .prepare(`SELECT name FROM mihogar_homes WHERE home_id = ?`)
    .get(homeId) as { name: string } | undefined;

  const sectors3D = (
    db
      .prepare(`SELECT * FROM mihogar_sectors WHERE home_id = ? ORDER BY sector_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  ).map(rowToSector);

  const locations3D = (
    db
      .prepare(`SELECT * FROM mihogar_locations WHERE home_id = ? ORDER BY location_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  ).map(rowToLocation);

  const rawInventory = (
    db
      .prepare(`SELECT * FROM mihogar_inventory WHERE home_id = ? AND is_deleted = 0 ORDER BY inventory_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  ).map(rowToInventory);
  const inventoryObjects = filterInventoryForViewer(rawInventory, viewerUserId);

  const priceRecords: PriceRecordDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_price_records WHERE home_id = ? AND is_deleted = 0 ORDER BY recorded_at_millis DESC`)
      .all(homeId) as Array<Record<string, unknown>>
  ).map(rowToPriceRecord);

  const pastReceipts: PastReceiptDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_past_receipts WHERE home_id = ? AND is_deleted = 0 ORDER BY updated_at_millis DESC`)
      .all(homeId) as Array<Record<string, unknown>>
  ).map((r) => recomputeVisibleReceipt(rowToPastReceipt(r), viewerUserId));

  const purchaseRequests: PurchaseRequestDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_purchase_requests WHERE home_id = ? AND is_deleted = 0 ORDER BY updated_at_ms DESC`)
      .all(homeId) as Array<Record<string, unknown>>
  )
    .map((r) => normalizePurchaseRequest(rowToPurchaseRequest(r), nowMs))
    .filter((pr) => {
      if (isPurchaseRequestExpired(pr, nowMs)) return false;
      const isPersonal = pr.targetScope === 'SELF' || pr.visibilityMode === 'HIDDEN';
      if (viewerUserId && isPersonal && pr.requesterUserId !== viewerUserId) return false;
      return true;
    });

  const calendarActivities: CalendarActivityDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_calendar_activities WHERE home_id = ? AND is_deleted = 0 ORDER BY activity_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  )
    .map(rowToCalendarActivity)
    .filter((a) => !viewerUserId || a.visibilityScope !== 'SELF' || a.ownerUserId === viewerUserId);

  const calendarDaysOff: CalendarDayOffDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_calendar_days_off WHERE home_id = ? AND is_deleted = 0 ORDER BY day_off_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  )
    .map(rowToCalendarDayOff)
    .filter((d) => !viewerUserId || d.visibilityScope !== 'SELF' || d.ownerUserId === viewerUserId);

  const calendarTasks: CalendarTaskDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_calendar_tasks WHERE home_id = ? AND is_deleted = 0 ORDER BY task_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  )
    .map(rowToCalendarTask)
    .filter((t) => !viewerUserId || t.visibilityScope !== 'SELF' || t.ownerUserId === viewerUserId);

  const householdChores: HouseholdChoreDto[] = (
    db
      .prepare(`SELECT * FROM mihogar_household_chores WHERE home_id = ? AND is_deleted = 0 ORDER BY chore_id ASC`)
      .all(homeId) as Array<Record<string, unknown>>
  )
    .map(rowToHouseholdChore)
    .filter(
      (c) =>
        !viewerUserId ||
        c.visibilityScope !== 'SELF' ||
        c.createdByUserId === viewerUserId ||
        c.assignedUserId === viewerUserId,
    );

  return {
    homeId,
    homeName: homeRow?.name ?? homeId,
    serverTimestampMillis: nowMs,
    sectors3D,
    locations3D,
    inventoryObjects,
    priceRecords,
    pastReceipts,
    purchaseRequests,
    calendarActivities,
    calendarDaysOff,
    calendarTasks,
    householdChores,
  };
}
