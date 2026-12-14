import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CalendarActivityDto, HomeSyncRequest, HomeSyncResponse } from '@adstratica/shared';
import { buildServer } from '../../../apps/server/dist/index.js';
import {
  MIHOGAR_MAX_BODY_BYTES,
  MihogarClientError,
  MihogarCoreClient,
  chunkSyncRequest,
  emptySyncRequest,
} from '../../../apps/server/dist/modules/mihogar/client.js';

function makeTempConfig() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-mihogar-test-'));
  const webDistDir = path.join(base, 'web-dist');
  fs.mkdirSync(webDistDir, { recursive: true });
  fs.writeFileSync(path.join(webDistDir, 'index.html'), '<!doctype html><html></html>', 'utf8');
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    webDistDir,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

interface MockState {
  totyFailures: number;
  mustSetPinUsers: Set<string>;
  syncBodySizes: number[];
  home: {
    homeId: string;
    homeName: string;
    sectors3D: HomeSyncResponse['sectors3D'];
    locations3D: HomeSyncResponse['locations3D'];
    inventoryObjects: HomeSyncResponse['inventoryObjects'];
    priceRecords: HomeSyncResponse['priceRecords'];
    pastReceipts: HomeSyncResponse['pastReceipts'];
    purchaseRequests: HomeSyncResponse['purchaseRequests'];
    calendarActivities: HomeSyncResponse['calendarActivities'];
    calendarDaysOff: HomeSyncResponse['calendarDaysOff'];
    calendarTasks: HomeSyncResponse['calendarTasks'];
    householdChores: HomeSyncResponse['householdChores'];
  };
}

function createMockMihogarServer() {
  const now = Date.now();
  const state: MockState = {
    totyFailures: 0,
    mustSetPinUsers: new Set(['new_user']),
    syncBodySizes: [],
    home: {
      homeId: 'depto_principal',
      homeName: 'Departamento Principal',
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
          colorHex: 4283417591,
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
          inventoryId: 101,
          homeId: 'depto_principal',
          productId: 101,
          productName: 'Café Molido',
          locationId: 4,
          ownerUserId: 'user_admin',
          currentQuantity: 2,
          minThreshold: 1,
          shelfHeightRatio: 0.5,
          visibilityMode: 'PUBLIC',
          apparentItemName: null,
          apparentValueClp: null,
          unitPriceClp: 4500,
          isDeleted: false,
          updatedAtMillis: 1000,
        },
        {
          inventoryId: 102,
          homeId: 'depto_principal',
          productId: 102,
          productName: 'Regalo Sorpresa Secreto',
          locationId: 4,
          ownerUserId: 'user_admin',
          currentQuantity: 1,
          minThreshold: 0,
          shelfHeightRatio: 0.5,
          visibilityMode: 'HIDDEN',
          apparentItemName: null,
          apparentValueClp: null,
          unitPriceClp: 20000,
          isDeleted: false,
          updatedAtMillis: 1000,
        },
        {
          inventoryId: 103,
          homeId: 'depto_principal',
          productId: 103,
          productName: 'Chocolate Importado Premium',
          locationId: 4,
          ownerUserId: 'user_admin',
          currentQuantity: 1,
          minThreshold: 0,
          shelfHeightRatio: 0.5,
          visibilityMode: 'CAMOUFLAGED',
          apparentItemName: 'Caja Genérica',
          apparentValueClp: 1500,
          unitPriceClp: 12990,
          isDeleted: false,
          updatedAtMillis: 1000,
        },
      ],
      priceRecords: [
        {
          recordId: 501,
          homeId: 'depto_principal',
          barcodeEan: '7801234567890',
          productName: 'Leche Descremada',
          storeName: 'Lider',
          capturedPriceClp: 1190,
          normalPriceClp: 1390,
          promoMinQty: null,
          promoBundlePriceClp: null,
          unitMeasurePriceText: '$1.190/L',
          isOffer: true,
          offerValidityText: null,
          capturedByUserId: 'user_admin',
          recordedDateText: '28/11/2026',
          recordedAtMillis: now - 100_000,
        },
      ],
      pastReceipts: [
        {
          receiptId: 701,
          homeId: 'depto_principal',
          storeName: 'Lider',
          branchName: 'Alameda',
          folioNumber: 'F-701',
          purchaseDateText: '28/11/2026',
          buyerUserId: 'user_admin',
          realTotalClp: 16500,
          globalDiscountClp: 500,
          items: [
            {
              receiptItemId: 1,
              receiptId: 701,
              ownerUserId: 'user_admin',
              barcodeEan: null,
              realItemName: 'Pan',
              quantity: 2,
              realUnitPriceClp: 2500,
              discountClp: 0,
              visibilityMode: 'PUBLIC',
              apparentItemName: null,
              apparentUnitPriceClp: null,
            },
            {
              receiptItemId: 2,
              receiptId: 701,
              ownerUserId: 'user_admin',
              barcodeEan: null,
              realItemName: 'Objeto Privado Admin',
              quantity: 1,
              realUnitPriceClp: 10000,
              discountClp: 0,
              visibilityMode: 'HIDDEN',
              apparentItemName: null,
              apparentUnitPriceClp: null,
            },
            {
              receiptItemId: 3,
              receiptId: 701,
              ownerUserId: 'user_admin',
              barcodeEan: null,
              realItemName: 'Item Camuflado',
              quantity: 1,
              realUnitPriceClp: 5000,
              discountClp: 0,
              visibilityMode: 'CAMOUFLAGED',
              apparentItemName: 'Snack Genérico',
              apparentUnitPriceClp: 2000,
            },
          ],
          updatedAtMillis: 1000,
        },
      ],
      purchaseRequests: [
        {
          requestId: 801,
          homeId: 'depto_principal',
          requesterUserId: 'user_admin',
          requesterName: 'Admin',
          requestedItemName: 'Legacy Approved',
          quantity: 1,
          estimatedPriceClp: 1000,
          visibilityMode: 'PUBLIC',
          apparentItemName: null,
          apparentPriceClp: null,
          status: 'APROBADA',
          targetScope: 'EVERYONE',
          itemsJson: '[]',
          boughtAtMillis: now - 1000,
          boughtByUserId: 'user_admin',
          boughtByName: 'Admin',
          isDeleted: false,
          updatedAtMillis: now - 1000,
        },
        {
          requestId: 802,
          homeId: 'depto_principal',
          requesterUserId: 'user_admin',
          requesterName: 'Admin',
          requestedItemName: 'Expired 8d Ago',
          quantity: 1,
          estimatedPriceClp: 1000,
          visibilityMode: 'PUBLIC',
          apparentItemName: null,
          apparentPriceClp: null,
          status: 'COMPRADA',
          targetScope: 'EVERYONE',
          itemsJson: '[]',
          boughtAtMillis: now - 8 * 24 * 60 * 60 * 1000,
          boughtByUserId: 'user_admin',
          boughtByName: 'Admin',
          isDeleted: false,
          updatedAtMillis: now - 8 * 24 * 60 * 60 * 1000,
        },
      ],
      calendarActivities: [
        {
          activityId: 903,
          homeId: 'depto_principal',
          ownerUserId: 'user_admin',
          ownerName: 'Admin',
          title: 'Cita Privada Admin',
          activityType: 'EVENT',
          visibilityScope: 'SELF',
          colorHex: 4281908984,
          location: '',
          notes: '',
          isRecurringWeekly: false,
          startDateIso: '2026-11-30',
          endDateIso: '2026-11-30',
          isAllDay: false,
          startTimeText: '10:00',
          endTimeText: '11:00',
          blocksJson: '[]',
          lunchBreaksJson: '[]',
          googleCalendarId: null,
          googleEventId: null,
          isDeleted: false,
          updatedAtMillis: 1000,
        },
      ],
      calendarDaysOff: [],
      calendarTasks: [],
      householdChores: [],
    },
  };

  function userFromToken(authHeader: string | undefined): string | null {
    if (!authHeader?.startsWith('Bearer ')) return null;
    const tok = authHeader.slice(7);
    if (tok === 'tok_admin') return 'user_admin';
    if (tok === 'tok_stellarica') return 'user_stellarica';
    if (tok === 'tok_readonly') return 'user_readonly';
    if (tok === 'tok_new_user') return 'user_new';
    return null;
  }

  function buildFilteredResponse(viewerId: string): HomeSyncResponse {
    const h = state.home;
    const inv = h.inventoryObjects
      .filter((o) => !o.isDeleted)
      .flatMap((o) => {
        if (o.ownerUserId === viewerId || o.visibilityMode === 'PUBLIC') return [o];
        if (o.visibilityMode === 'HIDDEN') return [];
        return [
          {
            ...o,
            productName: o.apparentItemName ?? 'Artículo reservado',
            unitPriceClp: o.apparentValueClp ?? o.unitPriceClp,
            apparentItemName: null,
          },
        ];
      });
    const receipts = h.pastReceipts.map((r) => {
      const items = r.items.flatMap((it) => {
        if (it.ownerUserId === viewerId || it.visibilityMode === 'PUBLIC') return [it];
        if (it.visibilityMode === 'HIDDEN') return [];
        return [
          {
            ...it,
            realItemName: it.apparentItemName ?? 'Artículo de hogar',
            realUnitPriceClp: it.apparentUnitPriceClp ?? it.realUnitPriceClp,
          },
        ];
      });
      const total = Math.max(
        0,
        items.reduce((s, it) => s + it.realUnitPriceClp * it.quantity - it.discountClp, 0) -
          r.globalDiscountClp,
      );
      return { ...r, items, realTotalClp: total };
    });
    const prs = h.purchaseRequests
      .map((p) =>
        p.status === 'APROBADA'
          ? { ...p, status: 'COMPRADA', boughtAtMillis: p.boughtAtMillis ?? p.updatedAtMillis }
          : p,
      )
      .filter(
        (p) =>
          !p.isDeleted &&
          !(p.status === 'COMPRADA' && Date.now() - (p.boughtAtMillis ?? p.updatedAtMillis) > 7 * 86400_000) &&
          ((p.targetScope !== 'SELF' && p.visibilityMode !== 'HIDDEN') || p.requesterUserId === viewerId),
      );
    const acts = h.calendarActivities.filter(
      (a) => !a.isDeleted && (a.visibilityScope !== 'SELF' || a.ownerUserId === viewerId),
    );
    return {
      homeId: h.homeId,
      homeName: h.homeName,
      serverTimestampMillis: Date.now(),
      sectors3D: h.sectors3D,
      locations3D: h.locations3D,
      inventoryObjects: inv,
      priceRecords: h.priceRecords,
      pastReceipts: receipts,
      purchaseRequests: prs,
      calendarActivities: acts,
      calendarDaysOff: h.calendarDaysOff,
      calendarTasks: h.calendarTasks,
      householdChores: h.householdChores,
    };
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const urlPath = (req.url ?? '/').split('?')[0];
      res.setHeader('Content-Type', 'application/json');

      if (req.method === 'POST' && urlPath === '/api/v1/auth/login') {
        const body = JSON.parse(raw.toString('utf8') || '{}') as { username?: string; pin?: string };
        const u = (body.username ?? '').toLowerCase();
        if (state.mustSetPinUsers.has(u)) {
          res.writeHead(200);
          res.end(
            JSON.stringify({
              status: 'MUST_SET_PIN',
              userId: 'user_new',
              username: u,
              displayName: 'New User',
              apiToken: null,
              message: 'Debe configurar PIN',
              isAdmin: false,
            }),
          );
          return;
        }
        if (u === 'toty') {
          if (state.totyFailures >= 5) {
            res.writeHead(429);
            res.end(JSON.stringify({ status: 'RATE_LIMITED', message: 'Too many attempts', isAdmin: false }));
            return;
          }
          if (body.pin !== '3456') {
            state.totyFailures += 1;
            res.writeHead(401);
            res.end(JSON.stringify({ status: 'INVALID_CREDENTIALS', message: 'Wrong PIN', isAdmin: false }));
            return;
          }
        }
        const tokenMap: Record<string, [string, string, boolean]> = {
          admin: ['user_admin', 'tok_admin', true],
          stellarica: ['user_stellarica', 'tok_stellarica', false],
          readonly_user: ['user_readonly', 'tok_readonly', false],
        };
        const hit = tokenMap[u];
        if (!hit) {
          res.writeHead(401);
          res.end(JSON.stringify({ status: 'INVALID_CREDENTIALS', message: 'Invalid credentials', isAdmin: false }));
          return;
        }
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'OK',
            userId: hit[0],
            username: u,
            displayName: u,
            apiToken: hit[1],
            message: 'OK',
            isAdmin: hit[2],
          }),
        );
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/v1/auth/set-pin') {
        const body = JSON.parse(raw.toString('utf8') || '{}') as { username?: string; newPin?: string };
        const u = (body.username ?? '').toLowerCase();
        state.mustSetPinUsers.delete(u);
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'OK',
            userId: 'user_new',
            username: u,
            displayName: 'New User',
            apiToken: 'tok_new_user',
            message: 'PIN set',
            isAdmin: false,
          }),
        );
        return;
      }

      const viewerId = userFromToken(req.headers.authorization);
      if (!viewerId) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/v1/homes') {
        res.writeHead(200);
        res.end(
          JSON.stringify([
            {
              homeId: 'depto_principal',
              name: 'Departamento Principal',
              description: '',
              userRole: viewerId === 'user_readonly' ? 'READ_ONLY' : 'OWNER',
              sectorCount: state.home.sectors3D.length,
              storageCount: state.home.locations3D.length,
              objectCount: state.home.inventoryObjects.length,
            },
          ]),
        );
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/v1/homes/depto_principal/model3d') {
        res.writeHead(200);
        res.end(JSON.stringify(buildFilteredResponse(viewerId)));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/v1/homes/depto_principal/sync') {
        if (viewerId === 'user_readonly') {
          res.writeHead(403);
          res.end(JSON.stringify({ error: 'READ_ONLY member cannot push', message: 'READ_ONLY' }));
          return;
        }
        if (raw.byteLength > 5 * 1024 * 1024) {
          res.writeHead(413);
          res.end(JSON.stringify({ error: 'Payload exceeds 5 MB' }));
          return;
        }
        state.syncBodySizes.push(raw.byteLength);
        const inc = JSON.parse(raw.toString('utf8')) as HomeSyncRequest;

        // LWW >= merge on inventoryObjects
        for (const o of inc.inventoryObjects ?? []) {
          const idx = state.home.inventoryObjects.findIndex((x) => x.inventoryId === o.inventoryId);
          if (idx === -1) {
            if (!o.isDeleted) state.home.inventoryObjects.push(o);
          } else if (o.updatedAtMillis >= state.home.inventoryObjects[idx].updatedAtMillis) {
            if (o.isDeleted) {
              if (viewerId === state.home.inventoryObjects[idx].ownerUserId || state.home.inventoryObjects[idx].visibilityMode !== 'HIDDEN') {
                state.home.inventoryObjects.splice(idx, 1);
              }
            } else {
              state.home.inventoryObjects[idx] = o;
            }
          }
        }
        for (const a of inc.calendarActivities ?? []) {
          const idx = state.home.calendarActivities.findIndex((x) => x.activityId === a.activityId);
          if (idx === -1 && !a.isDeleted) state.home.calendarActivities.push(a);
          else if (idx !== -1 && a.updatedAtMillis >= state.home.calendarActivities[idx].updatedAtMillis) {
            state.home.calendarActivities[idx] = a;
          }
        }

        res.writeHead(200);
        res.end(JSON.stringify(buildFilteredResponse(viewerId)));
        return;
      }

      res.writeHead(404);
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  return { server, state };
}

test('MiHogar Connector: auth (MUST_SET_PIN, 429), LWW >=, tombstones, privacy modes, 7d expiry, READ_ONLY 403, 5MB chunking, and offline queue', async () => {
  const dirs = makeTempConfig();
  const mock = createMockMihogarServer();
  await new Promise<void>((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  const addr = mock.server.address();
  assert.ok(addr && typeof addr === 'object');
  const mockUrl = `http://127.0.0.1:${addr.port}`;

  const { app, db } = await buildServer({
    dbPath: ':memory:',
    vaultDir: dirs.vaultDir,
    ttrpgDir: dirs.ttrpgDir,
    webDistDir: dirs.webDistDir,
    host: '127.0.0.1',
    port: 0,
  });

  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: { username: 'prime', displayName: 'Prime', password: 'Password123!' },
    });
    assert.equal(setup.statusCode, 201);
    const { token } = setup.json() as { token: string };
    const auth = { authorization: `Bearer ${token}` };

    // 1. MUST_SET_PIN & set-pin
    const pinResp = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/connect',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'new_user', pin: '' },
    });
    assert.equal(pinResp.statusCode, 200);
    assert.equal((pinResp.json() as { status: string }).status, 'MUST_SET_PIN');

    const setPinResp = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/set-pin',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'new_user', newPin: '9876' },
    });
    assert.equal(setPinResp.statusCode, 200);
    assert.equal((setPinResp.json() as { connected: boolean }).connected, true);

    // 2. 429 rate-limit surfacing
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/mihogar/connect',
        headers: auth,
        payload: { serverUrl: mockUrl, username: 'toty', pin: '0000' },
      });
      assert.equal(r.statusCode, 401);
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/connect',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'toty', pin: '3456' },
    });
    assert.equal(locked.statusCode, 429);

    // 3. Non-owner stellarica privacy rules + 7-day purchase request expiry + APROBADA->COMPRADA + M4 receipt/price tables
    const connSt = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/connect',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'stellarica', pin: '2345', homeId: 'depto_principal' },
    });
    assert.equal(connSt.statusCode, 200);

    const syncSt = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.equal(syncSt.statusCode, 200);

    const modelSt = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/mihogar/homes/depto_principal/model3d',
        headers: auth,
      })
    ).json() as HomeSyncResponse;

    // HIDDEN 102 omitted, CAMOUFLAGED 103 masked, SELF activity 903 omitted
    assert.ok(!modelSt.inventoryObjects.some((o) => o.inventoryId === 102));
    const cam = modelSt.inventoryObjects.find((o) => o.inventoryId === 103);
    assert.equal(cam?.productName, 'Caja Genérica');
    assert.equal(cam?.unitPriceClp, 1500);
    assert.ok(!modelSt.calendarActivities.some((a) => a.activityId === 903));
    assert.equal(modelSt.pastReceipts[0].realTotalClp, 6500);

    // Purchase request 801 normalized to COMPRADA, 802 expired (>7d) pruned
    assert.equal(modelSt.purchaseRequests.length, 1);
    assert.equal(modelSt.purchaseRequests[0].requestId, 801);
    assert.equal(modelSt.purchaseRequests[0].status, 'COMPRADA');

    // M4 standardized SQLite tables populated
    const prCount = db.prepare(`SELECT COUNT(*) AS c FROM mihogar_price_records`).get() as { c: number };
    const rcCount = db.prepare(`SELECT COUNT(*) AS c FROM mihogar_past_receipts`).get() as { c: number };
    assert.equal(Number(prCount.c), 1);
    assert.equal(Number(rcCount.c), 1);

    // 4. READ_ONLY 403 preserves local PENDING_UPLOAD queue
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/connect',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'readonly_user', pin: '4567', homeId: 'depto_principal' },
    });
    const localQueued = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/inventory',
      headers: auth,
      payload: { homeId: 'depto_principal', productName: 'Queued RO', locationId: 4, currentQuantity: 2 },
    });
    assert.equal(localQueued.statusCode, 201);

    const roSync = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.equal(roSync.statusCode, 403);
    const pendingAfterRo = db
      .prepare(`SELECT COUNT(*) AS c FROM mihogar_inventory WHERE product_name = 'Queued RO' AND sync_state = 'PENDING_UPLOAD'`)
      .get() as { c: number };
    assert.equal(Number(pendingAfterRo.c), 1);

    // 5. Admin LWW >= tie-breaker & tombstone propagation
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/connect',
      headers: auth,
      payload: { serverUrl: mockUrl, username: 'admin', pin: '1234', homeId: 'depto_principal' },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });

    // Equal timestamp push wins (>=)
    const upd101 = await app.inject({
      method: 'PUT',
      url: '/api/v1/mihogar/inventory/101',
      headers: auth,
      payload: { currentQuantity: 9, updatedAtMillis: 1000 },
    });
    assert.equal(upd101.statusCode, 200);
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.equal(mock.state.home.inventoryObjects.find((o) => o.inventoryId === 101)?.currentQuantity, 9);

    // Delete 101 -> tombstone removes from server without resurrection
    await app.inject({ method: 'DELETE', url: '/api/v1/mihogar/inventory/101', headers: auth });
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.ok(!mock.state.home.inventoryObjects.some((o) => o.inventoryId === 101));

    // 6. >5 MB chunked sync succeeds with every HTTP request strictly < 5 MB
    mock.state.syncBodySizes = [];
    const bigNote = 'A'.repeat(900_000);
    for (let i = 0; i < 6; i++) {
      const actRes = await app.inject({
        method: 'POST',
        url: '/api/v1/calendar/activities',
        headers: auth,
        payload: {
          homeId: 'depto_principal',
          title: `Big ${i}`,
          activityType: 'EVENT',
          startDateIso: '2026-12-10',
          endDateIso: '2026-12-10',
          notes: bigNote,
        },
      });
      assert.equal(actRes.statusCode, 201);
    }
    const chunkedSync = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.equal(chunkedSync.statusCode, 200);
    assert.ok(mock.state.syncBodySizes.length >= 2);
    assert.ok(mock.state.syncBodySizes.every((b) => b < 5 * 1024 * 1024));

    // 7. Unreachable MiHogar (503) preserves local PENDING_UPLOAD queue
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/inventory',
      headers: auth,
      payload: { homeId: 'depto_principal', productName: 'Offline Item', locationId: 4, currentQuantity: 1 },
    });
    const offlineSync = await app.inject({
      method: 'POST',
      url: '/api/v1/mihogar/sync',
      headers: auth,
      payload: { homeId: 'depto_principal' },
    });
    assert.equal(offlineSync.statusCode, 503);
    const offlineQueued = db
      .prepare(`SELECT COUNT(*) AS c FROM mihogar_inventory WHERE product_name = 'Offline Item' AND sync_state = 'PENDING_UPLOAD'`)
      .get() as { c: number };
    assert.equal(Number(offlineQueued.c), 1);
  } finally {
    await app.close();
    mock.server.close();
    dirs.cleanup();
  }
});

function makeSizedActivityRequest(targetBytes: number): HomeSyncRequest {
  const req = emptySyncRequest(1000);
  const template: CalendarActivityDto = {
    activityId: 1,
    homeId: 'depto_principal',
    ownerUserId: 'user_admin',
    ownerName: 'Admin',
    title: 'Sized',
    activityType: 'EVENT',
    visibilityScope: 'EVERYONE',
    colorHex: 0xff38bdf8,
    location: '',
    notes: '',
    isRecurringWeekly: false,
    startDateIso: '2026-12-01',
    endDateIso: '2026-12-01',
    isAllDay: false,
    startTimeText: '09:00',
    endTimeText: '10:00',
    blocksJson: '[]',
    lunchBreaksJson: '[]',
    googleCalendarId: null,
    googleEventId: null,
    isDeleted: false,
    updatedAtMillis: 1000,
  };
  req.calendarActivities.push(template);
  const baseBytes = Buffer.byteLength(JSON.stringify(req), 'utf8');
  const padLen = targetBytes - baseBytes;
  assert.ok(padLen >= 0);
  req.calendarActivities[0].notes = 'x'.repeat(padLen);
  assert.equal(Buffer.byteLength(JSON.stringify(req), 'utf8'), targetBytes);
  return req;
}

function countRequestItems(req: HomeSyncRequest): number {
  return (
    req.sectors3D.length +
    req.locations3D.length +
    req.inventoryObjects.length +
    req.priceRecords.length +
    req.pastReceipts.length +
    req.purchaseRequests.length +
    req.calendarActivities.length +
    req.calendarDaysOff.length +
    req.calendarTasks.length +
    req.householdChores.length
  );
}

test('MiHogar 5 MB payload guard accepts exact 5,242,880 bytes, rejects 5,242,881 bytes, and chunkSyncRequest emits zero empty chunks', async () => {
  const exactReq = makeSizedActivityRequest(MIHOGAR_MAX_BODY_BYTES);
  const overReq = makeSizedActivityRequest(MIHOGAR_MAX_BODY_BYTES + 1);

  const exactChunks = chunkSyncRequest(exactReq);
  assert.equal(exactChunks.length, 1);
  assert.ok(exactChunks.every((c) => countRequestItems(c) > 0));

  assert.throws(
    () => chunkSyncRequest(overReq),
    (err: unknown) => err instanceof MihogarClientError && err.statusCode === 413 && err.code === 'PAYLOAD_TOO_LARGE',
  );

  // 4.5 MB single item (> 4 MB chunk target, <= 5 MB limit) must not emit a leading empty chunk
  const midReq = makeSizedActivityRequest(4_500_000);
  const midChunks = chunkSyncRequest(midReq);
  assert.equal(midChunks.length, 1);
  assert.equal(countRequestItems(midChunks[0]), 1);

  // Two 4.5 MB items -> 2 non-empty chunks
  const twoMidReq = makeSizedActivityRequest(4_500_000);
  twoMidReq.calendarActivities.push({ ...twoMidReq.calendarActivities[0], activityId: 2 });
  const twoMidChunks = chunkSyncRequest(twoMidReq);
  assert.equal(twoMidChunks.length, 2);
  assert.ok(twoMidChunks.every((c) => countRequestItems(c) === 1));

  // Verify MihogarCoreClient.syncHome accepts exact 5,242,880 bytes and rejects 5,242,881 bytes
  let seenBytes = 0;
  const server = http.createServer((req, res) => {
    const bufs: Buffer[] = [];
    req.on('data', (c: Buffer) => bufs.push(c));
    req.on('end', () => {
      seenBytes = Buffer.concat(bufs).byteLength;
      res.setHeader('Content-Type', 'application/json');
      res.writeHead(200);
      res.end(
        JSON.stringify({
          homeId: 'depto_principal',
          homeName: 'Depto',
          serverTimestampMillis: 2000,
          sectors3D: [],
          locations3D: [],
          inventoryObjects: [],
          priceRecords: [],
          pastReceipts: [],
          purchaseRequests: [],
          calendarActivities: [],
          calendarDaysOff: [],
          calendarTasks: [],
          householdChores: [],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const client = new MihogarCoreClient(`http://127.0.0.1:${addr.port}`);
  try {
    await client.syncHome('tok_test', 'depto_principal', exactReq);
    assert.equal(seenBytes, MIHOGAR_MAX_BODY_BYTES);

    await assert.rejects(
      () => client.syncHome('tok_test', 'depto_principal', overReq),
      (err: unknown) => err instanceof MihogarClientError && err.statusCode === 413 && err.code === 'PAYLOAD_TOO_LARGE',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('MiHogar URL guard blocks cloud metadata/link-local SSRF while allowing loopback and LAN addresses (ADV-10)', () => {
  for (const blocked of [
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.0.1:8080',
    'http://[::ffff:169.254.169.254]/',
    'http://[fe80::1]:8080',
    'http://[fd00:ec2::254]/',
    'http://metadata.google.internal/',
    'file:///etc/passwd',
  ]) {
    assert.throws(
      () => new MihogarCoreClient(blocked),
      (err: unknown) => err instanceof MihogarClientError && err.statusCode === 400 && err.code === 'BAD_REQUEST',
      `Expected blocked URL to throw 400: ${blocked}`,
    );
  }

  for (const allowed of [
    'http://127.0.0.1:8080',
    'http://localhost:8080',
    'http://[::1]:8080',
    'http://192.168.1.50:8080',
    'https://mihogar.example.com/',
  ]) {
    assert.doesNotThrow(() => new MihogarCoreClient(allowed), `Expected allowed URL: ${allowed}`);
  }
});
