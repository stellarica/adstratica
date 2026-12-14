import type {
  HomeSummaryDto,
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
  Sector3DDto,
  StorageLocation3DDto,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';

export const mihogarApi = {
  getStatus: () => apiFetch<MihogarSyncStatus>('/api/v1/mihogar/status'),

  connect: (payload: MihogarLoginRequest) =>
    apiFetch<MihogarConnectResponse>('/api/v1/mihogar/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setPin: (payload: MihogarSetPinRequest) =>
    apiFetch<MihogarConnectResponse>('/api/v1/mihogar/set-pin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  disconnect: () =>
    apiFetch<{ ok: boolean }>('/api/v1/mihogar/disconnect', {
      method: 'POST',
    }),

  listHomes: async (): Promise<HomeSummaryDto[]> => {
    const res = await apiFetch<{ homes: HomeSummaryDto[] } | HomeSummaryDto[]>('/api/v1/mihogar/homes');
    return Array.isArray(res) ? res : res.homes ?? [];
  },

  sync: (homeId?: string, mode: 'two-way' | 'pull' = 'two-way') =>
    apiFetch<MihogarSyncResultDto>('/api/v1/mihogar/sync', {
      method: 'POST',
      body: JSON.stringify({ ...(homeId ? { homeId } : {}), mode }),
    }),

  getModel3d: (homeId: string) =>
    apiFetch<MihogarModel3DResponse>(`/api/v1/mihogar/homes/${encodeURIComponent(homeId)}/model3d`),

  createSector: (payload: Partial<Sector3DDto> & { name: string; homeId?: string }) =>
    apiFetch<Sector3DDto>('/api/v1/mihogar/sectors', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSector: (sectorId: number, payload: Partial<Sector3DDto>) =>
    apiFetch<Sector3DDto>(`/api/v1/mihogar/sectors/${sectorId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteSector: (sectorId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mihogar/sectors/${sectorId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`, {
      method: 'DELETE',
    }),

  createLocation: (
    payload: Partial<StorageLocation3DDto> & { sectorId: number; name: string; homeId?: string },
  ) =>
    apiFetch<StorageLocation3DDto>('/api/v1/mihogar/locations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateLocation: (locationId: number, payload: Partial<StorageLocation3DDto>) =>
    apiFetch<StorageLocation3DDto>(`/api/v1/mihogar/locations/${locationId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteLocation: (locationId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mihogar/locations/${locationId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`, {
      method: 'DELETE',
    }),

  createInventory: (
    payload: Partial<InventoryObjectDto> & {
      productName: string;
      locationId: number;
      currentQuantity: number;
      homeId?: string;
    },
  ) =>
    apiFetch<InventoryObjectDto>('/api/v1/mihogar/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateInventory: (inventoryId: number, payload: Partial<InventoryObjectDto>) =>
    apiFetch<InventoryObjectDto>(`/api/v1/mihogar/inventory/${inventoryId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteInventory: (inventoryId: number, homeId?: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/mihogar/inventory/${inventoryId}${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`, {
      method: 'DELETE',
    }),

  listReceipts: (homeId?: string) =>
    apiFetch<{ receipts: PastReceiptDto[] }>(
      `/api/v1/mihogar/receipts${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    ),

  listPriceRecords: (homeId?: string) =>
    apiFetch<{ priceRecords: PriceRecordDto[] }>(
      `/api/v1/mihogar/price-records${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    ),

  listPurchaseRequests: (homeId?: string) =>
    apiFetch<{ purchaseRequests: PurchaseRequestDto[] }>(
      `/api/v1/mihogar/purchase-requests${homeId ? `?homeId=${encodeURIComponent(homeId)}` : ''}`,
    ),
};
