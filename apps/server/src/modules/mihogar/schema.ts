import type { DatabaseSync } from 'node:sqlite';
import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarTaskDto,
  HomeSummaryDto,
  HouseholdChoreDto,
  InventoryObjectDto,
  PastReceiptDto,
  PriceRecordDto,
  PurchaseRequestDto,
  ReceiptItemDto,
  Sector3DDto,
  StorageLocation3DDto,
  SyncState,
} from '@adstratica/shared';

export interface MihogarConnectionRow {
  id: string;
  serverUrl: string;
  username: string;
  userId: string | null;
  displayName: string | null;
  apiToken: string | null;
  activeHomeId: string | null;
  isAdmin: boolean;
  lastSyncAtMs: number | null;
  lastError: string | null;
  updatedAtMs: number;
}

export function initMihogarSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mihogar_connections (
      id TEXT PRIMARY KEY DEFAULT 'default',
      server_url TEXT NOT NULL,
      username TEXT NOT NULL,
      user_id TEXT,
      display_name TEXT,
      api_token TEXT,
      active_home_id TEXT,
      is_admin INTEGER NOT NULL DEFAULT 0,
      last_sync_at_ms INTEGER,
      last_error TEXT,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mihogar_homes (
      home_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      user_role TEXT NOT NULL DEFAULT 'MEMBER',
      sector_count INTEGER NOT NULL DEFAULT 0,
      storage_count INTEGER NOT NULL DEFAULT 0,
      object_count INTEGER NOT NULL DEFAULT 0,
      last_synced_at_ms INTEGER,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mihogar_sectors (
      home_id TEXT NOT NULL,
      sector_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      pos_x REAL NOT NULL DEFAULT 0,
      pos_y REAL NOT NULL DEFAULT 0,
      pos_z REAL NOT NULL DEFAULT 0,
      width_x REAL NOT NULL DEFAULT 1,
      height_y REAL NOT NULL DEFAULT 2.5,
      depth_z REAL NOT NULL DEFAULT 1,
      color_hex INTEGER NOT NULL DEFAULT 4283417591,
      rot_y_deg REAL NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, sector_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_locations (
      home_id TEXT NOT NULL,
      location_id INTEGER NOT NULL,
      sector_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      sub_compartment TEXT NOT NULL DEFAULT 'General',
      storage_type TEXT NOT NULL DEFAULT 'AMBIENTE',
      rel_x REAL NOT NULL DEFAULT 0.2,
      rel_y REAL NOT NULL DEFAULT 0,
      rel_z REAL NOT NULL DEFAULT 0.2,
      box_width REAL NOT NULL DEFAULT 0.8,
      box_height REAL NOT NULL DEFAULT 1.2,
      box_depth REAL NOT NULL DEFAULT 0.6,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, location_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_inventory (
      home_id TEXT NOT NULL,
      inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL DEFAULT 0,
      product_name TEXT NOT NULL,
      location_id INTEGER NOT NULL,
      owner_user_id TEXT NOT NULL DEFAULT 'user_admin',
      current_quantity REAL NOT NULL DEFAULT 0,
      min_threshold REAL NOT NULL DEFAULT 1,
      shelf_height_ratio REAL NOT NULL DEFAULT 0.5,
      visibility_mode TEXT NOT NULL DEFAULT 'PUBLIC',
      apparent_item_name TEXT,
      apparent_value_clp INTEGER,
      unit_price_clp INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, inventory_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_price_records (
      home_id TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      barcode_ean TEXT,
      product_name TEXT NOT NULL DEFAULT '',
      store_name TEXT NOT NULL DEFAULT 'Lider',
      captured_price_clp INTEGER NOT NULL,
      normal_price_clp INTEGER,
      promo_min_qty INTEGER,
      promo_bundle_price_clp INTEGER,
      unit_measure_price_text TEXT,
      is_offer INTEGER NOT NULL DEFAULT 0,
      offer_validity_text TEXT,
      captured_by_user_id TEXT NOT NULL DEFAULT '',
      recorded_date_text TEXT NOT NULL DEFAULT '',
      recorded_at_millis INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, record_id, recorded_at_millis)
    );

    CREATE TABLE IF NOT EXISTS mihogar_past_receipts (
      home_id TEXT NOT NULL,
      receipt_id INTEGER NOT NULL,
      store_name TEXT NOT NULL DEFAULT 'Lider',
      branch_name TEXT NOT NULL DEFAULT '',
      folio_number TEXT NOT NULL DEFAULT '',
      purchase_date_text TEXT NOT NULL DEFAULT '',
      buyer_user_id TEXT NOT NULL DEFAULT 'user_admin',
      real_total_clp INTEGER NOT NULL DEFAULT 0,
      global_discount_clp INTEGER NOT NULL DEFAULT 0,
      items_json TEXT NOT NULL DEFAULT '[]',
      updated_at_millis INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, receipt_id)
    );

    CREATE INDEX IF NOT EXISTS idx_mihogar_receipts_folio
      ON mihogar_past_receipts (home_id, store_name, folio_number);

    CREATE TABLE IF NOT EXISTS mihogar_receipt_items (
      home_id TEXT NOT NULL,
      receipt_item_id INTEGER NOT NULL,
      receipt_id INTEGER NOT NULL,
      owner_user_id TEXT NOT NULL DEFAULT '',
      barcode_ean TEXT,
      real_item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      real_unit_price_clp INTEGER NOT NULL DEFAULT 0,
      discount_clp INTEGER NOT NULL DEFAULT 0,
      visibility_mode TEXT NOT NULL DEFAULT 'PUBLIC',
      apparent_item_name TEXT,
      apparent_unit_price_clp INTEGER,
      PRIMARY KEY (home_id, receipt_item_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_purchase_requests (
      home_id TEXT NOT NULL,
      request_id INTEGER NOT NULL,
      requester_user_id TEXT NOT NULL DEFAULT '',
      requester_name TEXT NOT NULL DEFAULT '',
      requested_item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      estimated_price_clp INTEGER NOT NULL DEFAULT 0,
      visibility_mode TEXT NOT NULL DEFAULT 'PUBLIC',
      apparent_item_name TEXT,
      apparent_price_clp INTEGER,
      status TEXT NOT NULL DEFAULT 'PENDIENTE',
      target_scope TEXT NOT NULL DEFAULT 'EVERYONE',
      items_json TEXT NOT NULL DEFAULT '[]',
      bought_at_ms INTEGER,
      bought_by_user_id TEXT,
      bought_by_name TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_calendar_activities (
      home_id TEXT NOT NULL,
      activity_id INTEGER NOT NULL,
      owner_user_id TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      activity_type TEXT NOT NULL DEFAULT 'EVENT',
      visibility_scope TEXT NOT NULL DEFAULT 'EVERYONE',
      color_hex INTEGER NOT NULL DEFAULT 4281908984,
      location TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_recurring_weekly INTEGER NOT NULL DEFAULT 0,
      start_date_iso TEXT NOT NULL,
      end_date_iso TEXT NOT NULL DEFAULT '',
      is_all_day INTEGER NOT NULL DEFAULT 0,
      start_time_text TEXT NOT NULL DEFAULT '',
      end_time_text TEXT NOT NULL DEFAULT '',
      blocks_json TEXT NOT NULL DEFAULT '[]',
      lunch_breaks_json TEXT NOT NULL DEFAULT '[]',
      google_calendar_id TEXT,
      google_event_id TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, activity_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_calendar_days_off (
      home_id TEXT NOT NULL,
      day_off_id INTEGER NOT NULL,
      owner_user_id TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      start_date_iso TEXT NOT NULL,
      end_date_iso TEXT NOT NULL,
      is_full_day INTEGER NOT NULL DEFAULT 1,
      start_time_text TEXT NOT NULL DEFAULT '',
      end_time_text TEXT NOT NULL DEFAULT '',
      target_activity_type TEXT NOT NULL DEFAULT 'ALL',
      target_activity_id INTEGER,
      color_hex INTEGER NOT NULL DEFAULT 4294287883,
      visibility_scope TEXT NOT NULL DEFAULT 'EVERYONE',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, day_off_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_calendar_tasks (
      home_id TEXT NOT NULL,
      task_id INTEGER NOT NULL,
      owner_user_id TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      due_date_iso TEXT NOT NULL,
      due_time_text TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'NORMAL',
      visibility_scope TEXT NOT NULL DEFAULT 'EVERYONE',
      is_completed INTEGER NOT NULL DEFAULT 0,
      completed_at_ms INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS mihogar_household_chores (
      home_id TEXT NOT NULL,
      chore_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      schedule_mode TEXT NOT NULL DEFAULT 'EVERY_N_DAYS',
      repeat_every_days INTEGER NOT NULL DEFAULT 3,
      days_of_week_csv TEXT NOT NULL DEFAULT '',
      scheduled_time_text TEXT NOT NULL DEFAULT '',
      next_due_date_iso TEXT NOT NULL,
      assigned_user_id TEXT,
      assigned_user_name TEXT,
      visibility_scope TEXT NOT NULL DEFAULT 'EVERYONE',
      created_by_user_id TEXT NOT NULL DEFAULT '',
      last_done_by_user_id TEXT,
      last_done_by_name TEXT,
      last_done_at_ms INTEGER,
      last_done_date_text TEXT,
      completion_history_json TEXT NOT NULL DEFAULT '[]',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      sync_state TEXT NOT NULL DEFAULT 'SYNCED',
      PRIMARY KEY (home_id, chore_id)
    );
  `);
}

export function getConnection(db: DatabaseSync): MihogarConnectionRow | null {
  const row = db
    .prepare(
      `SELECT id, server_url, username, user_id, display_name, api_token,
              active_home_id, is_admin, last_sync_at_ms, last_error, updated_at_ms
       FROM mihogar_connections WHERE id = 'default'`,
    )
    .get() as
    | {
        id: string;
        server_url: string;
        username: string;
        user_id: string | null;
        display_name: string | null;
        api_token: string | null;
        active_home_id: string | null;
        is_admin: number;
        last_sync_at_ms: number | null;
        last_error: string | null;
        updated_at_ms: number;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    serverUrl: row.server_url,
    username: row.username,
    userId: row.user_id,
    displayName: row.display_name,
    apiToken: row.api_token,
    activeHomeId: row.active_home_id,
    isAdmin: Boolean(row.is_admin),
    lastSyncAtMs: row.last_sync_at_ms !== null ? Number(row.last_sync_at_ms) : null,
    lastError: row.last_error,
    updatedAtMs: Number(row.updated_at_ms),
  };
}

export function resolveActiveHomeId(db: DatabaseSync, explicitHomeId?: string | null): string {
  if (explicitHomeId && explicitHomeId.trim()) {
    return explicitHomeId.trim();
  }
  const conn = getConnection(db);
  if (conn?.activeHomeId) {
    return conn.activeHomeId;
  }
  const firstHome = db
    .prepare(`SELECT home_id FROM mihogar_homes ORDER BY rowid ASC LIMIT 1`)
    .get() as { home_id: string } | undefined;
  return firstHome?.home_id ?? 'depto_principal';
}

export function ensureHomeRow(db: DatabaseSync, homeId: string, name?: string): void {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO mihogar_homes (home_id, name, description, user_role, updated_at_ms)
     VALUES (?, ?, '', 'OWNER', ?)`,
  ).run(homeId, name ?? homeId, now);
}

export function nextEntityId(db: DatabaseSync, table: string, idCol: string, homeId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(MAX(${idCol}), 0) AS max_id FROM ${table} WHERE home_id = ?`)
    .get(homeId) as { max_id: number } | undefined;
  const maxExisting = Number(row?.max_id ?? 0);
  // Start generated IDs at 10000+ when empty to avoid colliding with seed IDs (1..999)
  return maxExisting >= 10_000 ? maxExisting + 1 : Math.max(10_001, maxExisting + 1);
}

export function listHomesFromDb(db: DatabaseSync): HomeSummaryDto[] {
  const rows = db
    .prepare(
      `SELECT home_id, name, description, user_role, sector_count, storage_count, object_count
       FROM mihogar_homes ORDER BY rowid ASC`,
    )
    .all() as Array<{
    home_id: string;
    name: string;
    description: string;
    user_role: string;
    sector_count: number;
    storage_count: number;
    object_count: number;
  }>;
  return rows.map((r) => ({
    homeId: r.home_id,
    name: r.name,
    description: r.description,
    userRole: r.user_role,
    sectorCount: Number(r.sector_count),
    storageCount: Number(r.storage_count),
    objectCount: Number(r.object_count),
  }));
}

export function rowToSector(r: Record<string, unknown>): Sector3DDto {
  return {
    sectorId: Number(r.sector_id),
    homeId: String(r.home_id),
    name: String(r.name),
    posX: Number(r.pos_x),
    posY: Number(r.pos_y),
    posZ: Number(r.pos_z),
    widthX: Number(r.width_x),
    heightY: Number(r.height_y),
    depthZ: Number(r.depth_z),
    colorHex: Number(r.color_hex),
    rotYDeg: Number(r.rot_y_deg),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToLocation(r: Record<string, unknown>): StorageLocation3DDto {
  return {
    locationId: Number(r.location_id),
    homeId: String(r.home_id),
    sectorId: Number(r.sector_id),
    name: String(r.name),
    subCompartment: String(r.sub_compartment),
    storageType: String(r.storage_type) as StorageLocation3DDto['storageType'],
    relX: Number(r.rel_x),
    relY: Number(r.rel_y),
    relZ: Number(r.rel_z),
    boxWidth: Number(r.box_width),
    boxHeight: Number(r.box_height),
    boxDepth: Number(r.box_depth),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToInventory(r: Record<string, unknown>): InventoryObjectDto {
  return {
    inventoryId: Number(r.inventory_id),
    homeId: String(r.home_id),
    productId: Number(r.product_id),
    productName: String(r.product_name),
    locationId: Number(r.location_id),
    ownerUserId: String(r.owner_user_id),
    currentQuantity: Number(r.current_quantity),
    minThreshold: Number(r.min_threshold),
    shelfHeightRatio: Number(r.shelf_height_ratio),
    visibilityMode: String(r.visibility_mode) as InventoryObjectDto['visibilityMode'],
    apparentItemName: r.apparent_item_name !== null && r.apparent_item_name !== undefined ? String(r.apparent_item_name) : null,
    apparentValueClp: r.apparent_value_clp !== null && r.apparent_value_clp !== undefined ? Number(r.apparent_value_clp) : null,
    unitPriceClp: Number(r.unit_price_clp),
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToPriceRecord(r: Record<string, unknown>): PriceRecordDto {
  return {
    recordId: Number(r.record_id),
    homeId: String(r.home_id),
    barcodeEan: r.barcode_ean !== null && r.barcode_ean !== undefined ? String(r.barcode_ean) : null,
    productName: String(r.product_name),
    storeName: String(r.store_name),
    capturedPriceClp: Number(r.captured_price_clp),
    normalPriceClp: r.normal_price_clp !== null && r.normal_price_clp !== undefined ? Number(r.normal_price_clp) : null,
    promoMinQty: r.promo_min_qty !== null && r.promo_min_qty !== undefined ? Number(r.promo_min_qty) : null,
    promoBundlePriceClp: r.promo_bundle_price_clp !== null && r.promo_bundle_price_clp !== undefined ? Number(r.promo_bundle_price_clp) : null,
    unitMeasurePriceText: r.unit_measure_price_text !== null && r.unit_measure_price_text !== undefined ? String(r.unit_measure_price_text) : null,
    isOffer: Boolean(r.is_offer),
    offerValidityText: r.offer_validity_text !== null && r.offer_validity_text !== undefined ? String(r.offer_validity_text) : null,
    capturedByUserId: String(r.captured_by_user_id),
    recordedDateText: String(r.recorded_date_text),
    recordedAtMillis: Number(r.recorded_at_millis),
  };
}

export function rowToPastReceipt(r: Record<string, unknown>): PastReceiptDto {
  let items: ReceiptItemDto[] = [];
  try {
    items = JSON.parse(String(r.items_json ?? '[]')) as ReceiptItemDto[];
  } catch {
    items = [];
  }
  return {
    receiptId: Number(r.receipt_id),
    homeId: String(r.home_id),
    storeName: String(r.store_name),
    branchName: String(r.branch_name),
    folioNumber: String(r.folio_number),
    purchaseDateText: String(r.purchase_date_text),
    buyerUserId: String(r.buyer_user_id),
    realTotalClp: Number(r.real_total_clp),
    globalDiscountClp: Number(r.global_discount_clp),
    items,
    updatedAtMillis: Number(r.updated_at_millis),
  };
}

export function rowToPurchaseRequest(r: Record<string, unknown>): PurchaseRequestDto {
  return {
    requestId: Number(r.request_id),
    homeId: String(r.home_id),
    requesterUserId: String(r.requester_user_id),
    requesterName: String(r.requester_name),
    requestedItemName: String(r.requested_item_name),
    quantity: Number(r.quantity),
    estimatedPriceClp: Number(r.estimated_price_clp),
    visibilityMode: String(r.visibility_mode) as PurchaseRequestDto['visibilityMode'],
    apparentItemName: r.apparent_item_name !== null && r.apparent_item_name !== undefined ? String(r.apparent_item_name) : null,
    apparentPriceClp: r.apparent_price_clp !== null && r.apparent_price_clp !== undefined ? Number(r.apparent_price_clp) : null,
    status: String(r.status),
    targetScope: String(r.target_scope) as PurchaseRequestDto['targetScope'],
    itemsJson: String(r.items_json ?? '[]'),
    boughtAtMillis: r.bought_at_ms !== null && r.bought_at_ms !== undefined ? Number(r.bought_at_ms) : null,
    boughtByUserId: r.bought_by_user_id !== null && r.bought_by_user_id !== undefined ? String(r.bought_by_user_id) : null,
    boughtByName: r.bought_by_name !== null && r.bought_by_name !== undefined ? String(r.bought_by_name) : null,
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToCalendarActivity(r: Record<string, unknown>): CalendarActivityDto {
  return {
    activityId: Number(r.activity_id),
    homeId: String(r.home_id),
    ownerUserId: String(r.owner_user_id),
    ownerName: String(r.owner_name),
    title: String(r.title),
    activityType: String(r.activity_type) as CalendarActivityDto['activityType'],
    visibilityScope: String(r.visibility_scope) as CalendarActivityDto['visibilityScope'],
    colorHex: Number(r.color_hex),
    location: String(r.location),
    notes: String(r.notes),
    isRecurringWeekly: Boolean(r.is_recurring_weekly),
    startDateIso: String(r.start_date_iso),
    endDateIso: String(r.end_date_iso),
    isAllDay: Boolean(r.is_all_day),
    startTimeText: String(r.start_time_text),
    endTimeText: String(r.end_time_text),
    blocksJson: String(r.blocks_json ?? '[]'),
    lunchBreaksJson: String(r.lunch_breaks_json ?? '[]'),
    googleCalendarId: r.google_calendar_id !== null && r.google_calendar_id !== undefined ? String(r.google_calendar_id) : null,
    googleEventId: r.google_event_id !== null && r.google_event_id !== undefined ? String(r.google_event_id) : null,
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToCalendarDayOff(r: Record<string, unknown>): CalendarDayOffDto {
  return {
    dayOffId: Number(r.day_off_id),
    homeId: String(r.home_id),
    ownerUserId: String(r.owner_user_id),
    ownerName: String(r.owner_name),
    title: String(r.title),
    startDateIso: String(r.start_date_iso),
    endDateIso: String(r.end_date_iso),
    isFullDay: Boolean(r.is_full_day),
    startTimeText: String(r.start_time_text),
    endTimeText: String(r.end_time_text),
    targetActivityType: String(r.target_activity_type) as CalendarDayOffDto['targetActivityType'],
    targetActivityId: r.target_activity_id !== null && r.target_activity_id !== undefined ? Number(r.target_activity_id) : null,
    colorHex: Number(r.color_hex),
    visibilityScope: String(r.visibility_scope) as CalendarDayOffDto['visibilityScope'],
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToCalendarTask(r: Record<string, unknown>): CalendarTaskDto {
  return {
    taskId: Number(r.task_id),
    homeId: String(r.home_id),
    ownerUserId: String(r.owner_user_id),
    ownerName: String(r.owner_name),
    title: String(r.title),
    notes: String(r.notes),
    dueDateIso: String(r.due_date_iso),
    dueTimeText: String(r.due_time_text),
    priority: String(r.priority),
    visibilityScope: String(r.visibility_scope) as CalendarTaskDto['visibilityScope'],
    isCompleted: Boolean(r.is_completed),
    completedAtMillis: r.completed_at_ms !== null && r.completed_at_ms !== undefined ? Number(r.completed_at_ms) : null,
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export function rowToHouseholdChore(r: Record<string, unknown>): HouseholdChoreDto {
  return {
    choreId: Number(r.chore_id),
    homeId: String(r.home_id),
    title: String(r.title),
    notes: String(r.notes),
    scheduleMode: String(r.schedule_mode) as HouseholdChoreDto['scheduleMode'],
    repeatEveryDays: Number(r.repeat_every_days),
    daysOfWeekCsv: String(r.days_of_week_csv),
    scheduledTimeText: String(r.scheduled_time_text),
    nextDueDateIso: String(r.next_due_date_iso),
    assignedUserId: r.assigned_user_id !== null && r.assigned_user_id !== undefined ? String(r.assigned_user_id) : null,
    assignedUserName: r.assigned_user_name !== null && r.assigned_user_name !== undefined ? String(r.assigned_user_name) : null,
    visibilityScope: String(r.visibility_scope) as HouseholdChoreDto['visibilityScope'],
    createdByUserId: String(r.created_by_user_id),
    lastDoneByUserId: r.last_done_by_user_id !== null && r.last_done_by_user_id !== undefined ? String(r.last_done_by_user_id) : null,
    lastDoneByName: r.last_done_by_name !== null && r.last_done_by_name !== undefined ? String(r.last_done_by_name) : null,
    lastDoneAtMillis: r.last_done_at_ms !== null && r.last_done_at_ms !== undefined ? Number(r.last_done_at_ms) : null,
    lastDoneDateText: r.last_done_date_text !== null && r.last_done_date_text !== undefined ? String(r.last_done_date_text) : null,
    completionHistoryJson: String(r.completion_history_json ?? '[]'),
    isDeleted: Boolean(r.is_deleted),
    updatedAtMillis: Number(r.updated_at_ms),
  };
}

export type { SyncState };
