import assert from 'node:assert/strict';
import test from 'node:test';
import type { InventoryObjectDto, Sector3DDto, StorageLocation3DDto } from '@adstratica/shared';
import {
  applyWorldDeltaToLocation,
  argbIntToHex,
  computeLocationLocalOffset,
  computeSectorPivot,
  getInventoryDisplayInfo,
  hexToArgbInt,
  normalizeDeg,
  snap05,
  worldDeltaToSectorLocal,
} from '../../../apps/web/src/modules/mihogar/geometry3d.ts';

test('argbIntToHex and hexToArgbInt convert unsigned 32-bit ARGB integers accurately and handle null/undefined', () => {
  assert.equal(argbIntToHex(4283417591), '#4fc3f7'); // 0xFF4FC3F7
  assert.equal(argbIntToHex(0xff10b981), '#10b981');
  assert.equal(argbIntToHex(0), '#000000');
  assert.equal(argbIntToHex(null), '#4fc3f7');
  assert.equal(argbIntToHex(undefined), '#4fc3f7');
  assert.equal(argbIntToHex(Number.NaN), '#4fc3f7');
  assert.equal(hexToArgbInt('#4FC3F7'), 4283417591);
  assert.equal(hexToArgbInt('10b981'), 0xff10b981 >>> 0);
});

test('computeSectorPivot and computeLocationLocalOffset match MiHogar corner-anchored geometry without NaN', () => {
  const sector: Sector3DDto = {
    sectorId: 4,
    homeId: 'depto_principal',
    name: 'Cocina',
    posX: 1.0,
    posY: 0.0,
    posZ: 2.0,
    widthX: 4.0,
    heightY: 2.6,
    depthZ: 3.0,
    colorHex: 4283417591,
    rotYDeg: 90,
    updatedAtMillis: 1000,
  };

  const pivot = computeSectorPivot(sector);
  assert.equal(pivot.x, 3.0);
  assert.equal(pivot.y, 1.3);
  assert.equal(pivot.z, 3.5);
  assert.ok(Math.abs(pivot.rotYRad - Math.PI / 2) < 1e-9);

  const loc: StorageLocation3DDto = {
    locationId: 4,
    homeId: 'depto_principal',
    sectorId: 4,
    name: 'Estante 4',
    subCompartment: 'General',
    storageType: 'AMBIENTE',
    relX: 0.2,
    relY: 0.0,
    relZ: 0.4,
    boxWidth: 0.8,
    boxHeight: 1.2,
    boxDepth: 0.6,
    updatedAtMillis: 1000,
  };
  const offset = computeLocationLocalOffset(loc, sector);
  assert.ok(Math.abs(offset.x - (0.2 + 0.4 - 2.0)) < 1e-9);
  assert.ok(Math.abs(offset.y - (0.0 + 0.6 - 1.3)) < 1e-9);
  assert.ok(Math.abs(offset.z - (0.4 + 0.3 - 1.5)) < 1e-9);

  // Negative out-of-bounds relX and narrow 0.05m boxWidth must never produce NaN
  const edgeLoc: StorageLocation3DDto = { ...loc, locationId: 1, relX: -1.0, boxWidth: 0.05 };
  const edgeOffset = computeLocationLocalOffset(edgeLoc, sector);
  assert.ok(Number.isFinite(edgeOffset.x));
  assert.ok(Math.abs(edgeOffset.x - (-1.0 + 0.025 - 2.0)) < 1e-9);
});

test('worldDeltaToSectorLocal and applyWorldDeltaToLocation handle rotated sectors and 0.05m snap', () => {
  // rotYDeg = 0 -> identity
  const d0 = worldDeltaToSectorLocal(0.33, 0.12, 0);
  assert.ok(Math.abs(d0.dRelX - 0.33) < 1e-9);
  assert.ok(Math.abs(d0.dRelZ - 0.12) < 1e-9);

  // rotYDeg = 90 -> dRelX = -dz, dRelZ = dx
  const d90 = worldDeltaToSectorLocal(0.33, 0.12, 90);
  assert.ok(Math.abs(d90.dRelX - -0.12) < 1e-9);
  assert.ok(Math.abs(d90.dRelZ - 0.33) < 1e-9);

  // rotYDeg = -90 -> dRelX = dz, dRelZ = -dx
  const dNeg90 = worldDeltaToSectorLocal(0.33, 0.12, -90);
  assert.ok(Math.abs(dNeg90.dRelX - 0.12) < 1e-9);
  assert.ok(Math.abs(dNeg90.dRelZ - -0.33) < 1e-9);

  // rotYDeg = 180 -> dRelX = -dx, dRelZ = -dz
  const d180 = worldDeltaToSectorLocal(0.33, 0.12, 180);
  assert.ok(Math.abs(d180.dRelX - -0.33) < 1e-9);
  assert.ok(Math.abs(d180.dRelZ - -0.12) < 1e-9);

  // rotYDeg = 45
  const d45 = worldDeltaToSectorLocal(1, 0, 45);
  assert.ok(Math.abs(d45.dRelX - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(d45.dRelZ - Math.SQRT1_2) < 1e-9);

  // Snap to 0.05m
  assert.equal(snap05(1.024), 1.0);
  assert.equal(snap05(1.026), 1.05);
  assert.equal(snap05(-0.001), 0);

  const moved = applyWorldDeltaToLocation({ relX: 1.0, relZ: 0.5 }, 90, 0.33, 0.12);
  // 1.0 - 0.12 = 0.88 -> 0.90; 0.5 + 0.33 = 0.83 -> 0.85
  assert.equal(moved.relX, 0.9);
  assert.equal(moved.relZ, 0.85);
});

test('normalizeDeg wraps angles into (-180, 180] and getInventoryDisplayInfo masks CAMOUFLAGED', () => {
  assert.equal(normalizeDeg(270), -90);
  assert.equal(normalizeDeg(-180), 180);
  assert.equal(normalizeDeg(180), 180);
  assert.equal(normalizeDeg(360), 0);

  const item: InventoryObjectDto = {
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
    apparentItemName: null,
    apparentValueClp: 1500,
    unitPriceClp: 12990,
    isDeleted: false,
    updatedAtMillis: 1000,
  };

  const nonOwner = getInventoryDisplayInfo(item, 'user_stellarica');
  assert.equal(nonOwner.displayName, 'Artículo reservado');
  assert.equal(nonOwner.displayPriceClp, 1500);
  assert.equal(nonOwner.isMasked, true);

  const owner = getInventoryDisplayInfo(item, 'user_admin');
  assert.equal(owner.displayName, 'Chocolate Importado Premium');
  assert.equal(owner.isMasked, false);
});
