import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { InventoryObjectDto, MihogarModel3DResponse } from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { MihogarView } from '../MihogarView';
import { MihogarSettingsPanel } from '../MihogarSettingsPanel';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('MiHogar 3D Home & Settings UI (F4 / F5)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_mihogar_ui_test_token');
  });

  it('renders 3D viewport fallback safely in jsdom, ARGB sector swatch, storage filter, rotated world nudge, inventory CRUD, and CAMOUFLAGED masking', async () => {
    let modelState: MihogarModel3DResponse = {
      homeId: 'depto_principal',
      homeName: 'Departamento Principal',
      serverTimestampMillis: 1000,
      sectors3D: [
        {
          sectorId: 4,
          homeId: 'depto_principal',
          name: 'Cocina',
          posX: 0,
          posY: 0,
          posZ: 0,
          widthX: 3,
          heightY: 2.6,
          depthZ: 3,
          colorHex: 4283417591, // 0xFF4FC3F7 -> #4fc3f7
          rotYDeg: 90,
          updatedAtMillis: 1000,
        },
      ],
      locations3D: [
        {
          locationId: 4,
          homeId: 'depto_principal',
          sectorId: 4,
          name: 'Estante 4',
          subCompartment: 'General',
          storageType: 'AMBIENTE',
          relX: 1.0,
          relY: 0,
          relZ: 0.5,
          boxWidth: 0.8,
          boxHeight: 1.2,
          boxDepth: 0.6,
          updatedAtMillis: 1000,
        },
        {
          locationId: 5,
          homeId: 'depto_principal',
          sectorId: 4,
          name: 'Freezer 1',
          subCompartment: 'Top',
          storageType: 'CONGELADO',
          relX: 0.2,
          relY: 0,
          relZ: 0.2,
          boxWidth: 0.8,
          boxHeight: 1.2,
          boxDepth: 0.6,
          updatedAtMillis: 1000,
        },
      ],
      inventoryObjects: [
        {
          inventoryId: 103,
          homeId: 'depto_principal',
          productId: 103,
          productName: 'Chocolate Importado Premium',
          locationId: 4,
          ownerUserId: 'user_admin',
          currentQuantity: 2,
          minThreshold: 1,
          shelfHeightRatio: 0.5,
          visibilityMode: 'CAMOUFLAGED',
          apparentItemName: null,
          apparentValueClp: 1500,
          unitPriceClp: 12990,
          isDeleted: false,
          updatedAtMillis: 1000,
        },
      ],
      priceRecords: [],
      pastReceipts: [],
      purchaseRequests: [],
      calendarActivities: [],
      calendarDaysOff: [],
      calendarTasks: [],
      householdChores: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/mihogar/status')) {
        return jsonResponse({
          configured: true,
          connected: true,
          serverUrl: 'http://127.0.0.1:8080',
          homeId: 'depto_principal',
          homeName: 'Departamento Principal',
          username: 'stellarica',
          userId: 'user_stellarica',
          lastSyncAtMs: 1000,
          lastError: null,
        });
      }
      if (url.endsWith('/api/v1/mihogar/homes')) {
        return jsonResponse({
          homes: [
            { homeId: 'depto_principal', name: 'Departamento Principal', description: '', userRole: 'MEMBER', sectorCount: 1, storageCount: 2, objectCount: 1 },
            { homeId: 'segundo_hogar', name: 'Segundo Hogar', description: '', userRole: 'OWNER', sectorCount: 0, storageCount: 0, objectCount: 0 },
          ],
        });
      }
      if (url.endsWith('/api/v1/mihogar/homes/depto_principal/model3d')) {
        return jsonResponse(modelState);
      }
      if (url.endsWith('/api/v1/mihogar/homes/segundo_hogar/model3d')) {
        return jsonResponse({
          ...modelState,
          homeId: 'segundo_hogar',
          homeName: 'Segundo Hogar',
          sectors3D: [],
          locations3D: [],
          inventoryObjects: [],
        });
      }
      if (url.endsWith('/api/v1/mihogar/locations/4') && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { relX: number; relZ: number };
        const updated = { ...modelState.locations3D[0], relX: body.relX, relZ: body.relZ };
        modelState = {
          ...modelState,
          locations3D: [updated, modelState.locations3D[1]],
        };
        return jsonResponse(updated);
      }
      if (url.endsWith('/api/v1/mihogar/inventory') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { productName: string; locationId: number; currentQuantity: number; unitPriceClp: number };
        const created: InventoryObjectDto = {
          inventoryId: 10001,
          homeId: 'depto_principal',
          productId: 10001,
          productName: body.productName,
          locationId: body.locationId,
          ownerUserId: 'user_stellarica',
          currentQuantity: body.currentQuantity,
          minThreshold: 1,
          shelfHeightRatio: 0.5,
          visibilityMode: 'PUBLIC',
          apparentItemName: null,
          apparentValueClp: null,
          unitPriceClp: body.unitPriceClp ?? 0,
          isDeleted: false,
          updatedAtMillis: 2000,
        };
        modelState = { ...modelState, inventoryObjects: [...modelState.inventoryObjects, created] };
        return jsonResponse(created, 201);
      }
      if (url.endsWith('/api/v1/mihogar/inventory/10001') && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { currentQuantity: number };
        const item = modelState.inventoryObjects.find((o) => o.inventoryId === 10001)!;
        const updated = { ...item, currentQuantity: body.currentQuantity };
        modelState = {
          ...modelState,
          inventoryObjects: modelState.inventoryObjects.map((o) => (o.inventoryId === 10001 ? updated : o)),
        };
        return jsonResponse(updated);
      }
      if (url.includes('/api/v1/mihogar/inventory/10001') && method === 'DELETE') {
        modelState = {
          ...modelState,
          inventoryObjects: modelState.inventoryObjects.filter((o) => o.inventoryId !== 10001),
        };
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(<MihogarView />);

    await screen.findByTestId('mihogar-3d-canvas');
    const sectorBtn = await screen.findByTestId('mihogar-sector-4');
    expect(sectorBtn).toHaveAttribute('data-color-hex', '#4fc3f7');

    // CAMOUFLAGED item owned by user_admin must show safe fallback for user_stellarica
    expect(screen.getByText('Artículo reservado')).toBeInTheDocument();
    expect(screen.queryByText('Chocolate Importado Premium')).not.toBeInTheDocument();

    // Filter by CONGELADO narrows locations
    fireEvent.change(screen.getByTestId('mihogar-storage-filter'), { target: { value: 'CONGELADO' } });
    expect(screen.getByTestId('mihogar-location-5')).toBeInTheDocument();
    expect(screen.queryByTestId('mihogar-location-4')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('mihogar-storage-filter'), { target: { value: 'ALL' } });
    fireEvent.click(screen.getByTestId('mihogar-location-4'));

    // Nudge World +X on rotYDeg=90 sector -> (relX=0.90, relZ=0.85)
    fireEvent.click(screen.getByTestId('mihogar-nudge-world-x'));
    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/mihogar/locations/4') && i?.method === 'PUT',
      );
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({ relX: 0.9, relZ: 0.85 });
    });

    // Add Inventory Item, increment quantity, then delete
    fireEvent.click(screen.getByRole('button', { name: 'Add Item' }));
    fireEvent.change(screen.getByLabelText('Product Name'), { target: { value: 'Café Molido' } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Unit Price (CLP)'), { target: { value: '4990' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByRole('button', { name: 'Increase Café Molido' });
    fireEvent.click(screen.getByRole('button', { name: 'Increase Café Molido' }));
    await waitFor(() => {
      const incCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith('/api/v1/mihogar/inventory/10001') && i?.method === 'PUT',
      );
      expect(JSON.parse(String(incCall?.[1]?.body))).toMatchObject({ currentQuantity: 3 });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete Café Molido' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete Café Molido' })).not.toBeInTheDocument();
    });

    // Switch to empty home segundo_hogar
    fireEvent.change(screen.getByTestId('mihogar-home-select'), { target: { value: 'segundo_hogar' } });
    await screen.findByText('No sectors or storage locations in this home yet');

    unmount();
  });

  it('MihogarSettingsPanel handles MUST_SET_PIN -> set-pin flow and 429 RATE_LIMITED error banner', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/mihogar/status')) {
        return jsonResponse({ configured: false, connected: false, serverUrl: null, homeId: null, homeName: null, lastSyncAtMs: null, lastError: null });
      }
      if (url.endsWith('/api/v1/mihogar/homes')) {
        return jsonResponse({ homes: [] });
      }
      if (url.endsWith('/api/v1/mihogar/connect')) {
        return jsonResponse({
          ok: false,
          connected: false,
          status: 'MUST_SET_PIN',
          code: 'MUST_SET_PIN',
          message: 'Debe configurar PIN',
          userId: 'u_new',
          username: 'new_user',
          displayName: 'New User',
          isAdmin: false,
          activeHomeId: null,
          homes: [],
        });
      }
      if (url.endsWith('/api/v1/mihogar/set-pin')) {
        return jsonResponse({ error: 'Too many attempts', code: 'RATE_LIMITED' }, 429);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MihogarSettingsPanel />);
    await screen.findByText('MiHogar-Core Server Sync');

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'new_user' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    await screen.findByText('Set Initial 4-Digit PIN for new_user');
    fireEvent.change(screen.getByPlaceholderText('New 4-digit PIN'), { target: { value: '1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set PIN' }));

    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts');
  });
});
