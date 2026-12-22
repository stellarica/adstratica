import type { LinkedMindspaceRefDto } from './calendar.js';

export type StorageType = 'AMBIENTE' | 'REFRIGERADO' | 'CONGELADO' | 'QUIMICOS';
export type VisibilityMode = 'PUBLIC' | 'HIDDEN' | 'CAMOUFLAGED';
export type VisibilityScope = 'EVERYONE' | 'SELF';

export interface Sector3DDto {
  sectorId: number;
  homeId: string;
  name: string;
  posX: number;
  posY: number;
  posZ: number;
  widthX: number;
  heightY: number;
  depthZ: number;
  colorHex: number;
  rotYDeg: number;
  updatedAtMillis: number;
}

export interface StorageLocation3DDto {
  locationId: number;
  homeId: string;
  sectorId: number;
  name: string;
  subCompartment: string;
  storageType: StorageType | (string & {});
  relX: number;
  relY: number;
  relZ: number;
  boxWidth: number;
  boxHeight: number;
  boxDepth: number;
  updatedAtMillis: number;
}

export interface InventoryObjectDto {
  inventoryId: number;
  homeId: string;
  productId: number;
  productName: string;
  locationId: number;
  ownerUserId: string;
  currentQuantity: number;
  minThreshold: number;
  shelfHeightRatio: number;
  visibilityMode: VisibilityMode | (string & {});
  apparentItemName: string | null;
  apparentValueClp: number | null;
  unitPriceClp: number;
  isDeleted: boolean;
  updatedAtMillis: number;
}

export interface PriceRecordDto {
  recordId: number;
  homeId: string;
  barcodeEan: string | null;
  productName: string;
  storeName: string;
  capturedPriceClp: number;
  normalPriceClp: number | null;
  promoMinQty: number | null;
  promoBundlePriceClp: number | null;
  unitMeasurePriceText: string | null;
  isOffer: boolean;
  offerValidityText: string | null;
  capturedByUserId: string;
  recordedDateText: string;
  recordedAtMillis: number;
}

export interface ReceiptItemDto {
  receiptItemId: number;
  receiptId: number;
  ownerUserId: string;
  barcodeEan: string | null;
  realItemName: string;
  quantity: number;
  realUnitPriceClp: number;
  discountClp: number;
  visibilityMode: VisibilityMode | (string & {});
  apparentItemName: string | null;
  apparentUnitPriceClp: number | null;
}

export interface PastReceiptDto {
  receiptId: number;
  homeId: string;
  storeName: string;
  branchName: string;
  folioNumber: string;
  purchaseDateText: string;
  buyerUserId: string;
  realTotalClp: number;
  globalDiscountClp: number;
  items: ReceiptItemDto[];
  updatedAtMillis: number;
}

export interface PurchaseRequestDto {
  requestId: number;
  homeId: string;
  requesterUserId: string;
  requesterName: string;
  requestedItemName: string;
  quantity: number;
  estimatedPriceClp: number;
  visibilityMode: VisibilityMode | (string & {});
  apparentItemName: string | null;
  apparentPriceClp: number | null;
  status: string;
  targetScope: VisibilityScope | (string & {});
  itemsJson: string;
  boughtAtMillis: number | null;
  boughtByUserId: string | null;
  boughtByName: string | null;
  isDeleted: boolean;
  updatedAtMillis: number;
}

export interface CalendarActivityDto {
  activityId: number;
  homeId: string;
  ownerUserId: string;
  ownerName: string;
  title: string;
  activityType: 'CLASS' | 'WORK' | 'EVENT' | (string & {});
  visibilityScope: VisibilityScope | (string & {});
  colorHex: number;
  location: string;
  notes: string;
  isRecurringWeekly: boolean;
  startDateIso: string;
  endDateIso: string;
  isAllDay: boolean;
  startTimeText: string;
  endTimeText: string;
  blocksJson: string;
  lunchBreaksJson: string;
  googleCalendarId: string | null;
  googleEventId: string | null;
  isDeleted: boolean;
  updatedAtMillis: number;
  linkedMindspaceRefs?: LinkedMindspaceRefDto[];
}

export interface CalendarDayOffDto {
  dayOffId: number;
  homeId: string;
  ownerUserId: string;
  ownerName: string;
  title: string;
  startDateIso: string;
  endDateIso: string;
  isFullDay: boolean;
  startTimeText: string;
  endTimeText: string;
  targetActivityType: 'ALL' | 'WORK' | 'CLASS' | 'EVENT' | 'SPECIFIC' | (string & {});
  targetActivityId: number | null;
  colorHex: number;
  visibilityScope: VisibilityScope | (string & {});
  isDeleted: boolean;
  updatedAtMillis: number;
  linkedMindspaceRefs?: LinkedMindspaceRefDto[];
}

export interface CalendarTaskDto {
  taskId: number;
  homeId: string;
  ownerUserId: string;
  ownerName: string;
  title: string;
  notes: string;
  dueDateIso: string;
  dueTimeText: string;
  priority: string;
  visibilityScope: VisibilityScope | (string & {});
  isCompleted: boolean;
  completedAtMillis: number | null;
  isDeleted: boolean;
  updatedAtMillis: number;
  linkedMindspaceRefs?: LinkedMindspaceRefDto[];
}

export interface HouseholdChoreDto {
  choreId: number;
  homeId: string;
  title: string;
  notes: string;
  scheduleMode: 'EVERY_N_DAYS' | 'WEEKLY_DAYS' | 'ONCE' | (string & {});
  repeatEveryDays: number;
  daysOfWeekCsv: string;
  scheduledTimeText: string;
  nextDueDateIso: string;
  assignedUserId: string | null;
  assignedUserName: string | null;
  visibilityScope: VisibilityScope | (string & {});
  createdByUserId: string;
  lastDoneByUserId: string | null;
  lastDoneByName: string | null;
  lastDoneAtMillis: number | null;
  lastDoneDateText: string | null;
  completionHistoryJson: string;
  isDeleted: boolean;
  updatedAtMillis: number;
  linkedMindspaceRefs?: LinkedMindspaceRefDto[];
}

export interface HomeSummaryDto {
  homeId: string;
  name: string;
  description: string;
  userRole: string;
  sectorCount: number;
  storageCount: number;
  objectCount: number;
}

export interface HomeSyncRequest {
  clientTimestampMillis: number;
  sectors3D: Sector3DDto[];
  locations3D: StorageLocation3DDto[];
  inventoryObjects: InventoryObjectDto[];
  priceRecords: PriceRecordDto[];
  pastReceipts: PastReceiptDto[];
  purchaseRequests: PurchaseRequestDto[];
  calendarActivities: CalendarActivityDto[];
  calendarDaysOff: CalendarDayOffDto[];
  calendarTasks: CalendarTaskDto[];
  householdChores: HouseholdChoreDto[];
}

export interface HomeSyncResponse {
  homeId: string;
  homeName: string;
  serverTimestampMillis: number;
  sectors3D: Sector3DDto[];
  locations3D: StorageLocation3DDto[];
  inventoryObjects: InventoryObjectDto[];
  priceRecords: PriceRecordDto[];
  pastReceipts: PastReceiptDto[];
  purchaseRequests: PurchaseRequestDto[];
  calendarActivities: CalendarActivityDto[];
  calendarDaysOff: CalendarDayOffDto[];
  calendarTasks: CalendarTaskDto[];
  householdChores: HouseholdChoreDto[];
}

export interface MihogarLoginRequest {
  serverUrl: string;
  username: string;
  pin: string;
  homeId?: string;
}

export interface MihogarSyncStatus {
  configured: boolean;
  serverUrl: string | null;
  homeId: string | null;
  homeName: string | null;
  lastSyncAtMs: number | null;
  lastError: string | null;
  username?: string | null;
  userId?: string | null;
  displayName?: string | null;
  connected?: boolean;
}

export type SyncState = 'SYNCED' | 'PENDING_UPLOAD';

export interface MihogarPublicUserInfoDto {
  userId: string;
  username: string;
  displayName: string;
  mustSetPin: boolean;
}

export interface MihogarAuthResponse {
  status: string;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  apiToken: string | null;
  message: string;
  isAdmin: boolean;
}

export interface MihogarSetPinRequest {
  serverUrl?: string;
  username: string;
  newPin: string;
  homeId?: string;
}

export interface MihogarConnectResponse {
  ok: boolean;
  connected: boolean;
  status: string;
  message: string;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  isAdmin: boolean;
  activeHomeId: string | null;
  homes: HomeSummaryDto[];
  code?: string;
}

export interface MihogarSyncRequestBody {
  homeId?: string;
  mode?: 'two-way' | 'pull';
}

export interface MihogarSyncResultDto {
  ok: boolean;
  synced: boolean;
  homeId: string;
  homeName: string;
  serverTimestampMillis: number;
  pushedCount: number;
  pulledCount: number;
  status?: string;
  error?: string;
  code?: string;
}

export interface MihogarModel3DResponse {
  homeId: string;
  homeName: string;
  serverTimestampMillis: number;
  sectors3D: Sector3DDto[];
  locations3D: StorageLocation3DDto[];
  inventoryObjects: InventoryObjectDto[];
  priceRecords: PriceRecordDto[];
  pastReceipts: PastReceiptDto[];
  purchaseRequests: PurchaseRequestDto[];
  calendarActivities: CalendarActivityDto[];
  calendarDaysOff: CalendarDayOffDto[];
  calendarTasks: CalendarTaskDto[];
  householdChores: HouseholdChoreDto[];
}
