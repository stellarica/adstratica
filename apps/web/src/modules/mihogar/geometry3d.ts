import type {
  InventoryObjectDto,
  Sector3DDto,
  StorageLocation3DDto,
  StorageType,
} from '@adstratica/shared';

export const STORAGE_TYPES: readonly StorageType[] = [
  'AMBIENTE',
  'REFRIGERADO',
  'CONGELADO',
  'QUIMICOS',
] as const;

export interface StorageTypeStyle {
  label: string;
  hex: string;
  colorInt: number;
  badgeBg: string;
  badgeText: string;
}

export const STORAGE_TYPE_STYLES: Record<StorageType, StorageTypeStyle> = {
  AMBIENTE: {
    label: 'Ambient',
    hex: '#fbbf24',
    colorInt: 0xfbbf24,
    badgeBg: 'rgba(251, 191, 36, 0.16)',
    badgeText: '#f59e0b',
  },
  REFRIGERADO: {
    label: 'Refrigerated',
    hex: '#38bdf8',
    colorInt: 0x38bdf8,
    badgeBg: 'rgba(56, 189, 248, 0.16)',
    badgeText: '#0284c7',
  },
  CONGELADO: {
    label: 'Frozen',
    hex: '#60a5fa',
    colorInt: 0x60a5fa,
    badgeBg: 'rgba(96, 165, 250, 0.16)',
    badgeText: '#2563eb',
  },
  QUIMICOS: {
    label: 'Chemicals',
    hex: '#f43f5e',
    colorInt: 0xf43f5e,
    badgeBg: 'rgba(244, 63, 94, 0.16)',
    badgeText: '#e11d48',
  },
};

export function getStorageTypeStyle(storageType: string): StorageTypeStyle {
  if (
    storageType === 'AMBIENTE' ||
    storageType === 'REFRIGERADO' ||
    storageType === 'CONGELADO' ||
    storageType === 'QUIMICOS'
  ) {
    return STORAGE_TYPE_STYLES[storageType];
  }
  return STORAGE_TYPE_STYLES.AMBIENTE;
}

function finiteOr(val: number | null | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

/**
 * Convert an unsigned 32-bit ARGB integer (e.g. 4283417591 = 0xFF4FC3F7)
 * to a lowercase 6-digit RGB hex color string ('#4fc3f7').
 */
export function argbIntToHex(colorHex: number | null | undefined): string {
  const valid =
    colorHex !== null &&
    colorHex !== undefined &&
    typeof colorHex !== 'boolean' &&
    String(colorHex).trim() !== '' &&
    Number.isFinite(Number(colorHex));
  const num = valid ? Number(colorHex) >>> 0 : 0xff4fc3f7;
  const rgb = num & 0xffffff;
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

/**
 * Convert '#RRGGBB' (or 'RRGGBB') to an unsigned 32-bit ARGB integer with alpha 0xFF.
 */
export function hexToArgbInt(hex: string): number {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return 0xff4fc3f7 >>> 0;
  }
  const rgb = Number.parseInt(clean, 16) & 0xffffff;
  return ((0xff << 24) | rgb) >>> 0;
}

/**
 * Snap a metric coordinate to 0.05 m precision (Math.round(val * 20) / 20),
 * normalizing -0 to 0.
 */
export function snap05(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const snapped = Math.round(val * 20) / 20;
  return Object.is(snapped, -0) ? 0 : snapped;
}

/**
 * Normalize an angle in degrees into (-180, 180].
 */
export function normalizeDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d <= -180) d += 360;
  return Object.is(d, -0) ? 0 : d;
}

export interface SectorPivot {
  x: number;
  y: number;
  z: number;
  rotYRad: number;
}

/**
 * Compute Three.js world-space pivot center and Y rotation (radians) for a corner-anchored Sector3DDto.
 */
export function computeSectorPivot(sector: Sector3DDto): SectorPivot {
  const posX = finiteOr(sector.posX, 0);
  const posY = finiteOr(sector.posY, 0);
  const posZ = finiteOr(sector.posZ, 0);
  const widthX = Math.max(0.05, finiteOr(sector.widthX, 1));
  const heightY = Math.max(0.05, finiteOr(sector.heightY, 2.5));
  const depthZ = Math.max(0.05, finiteOr(sector.depthZ, 1));
  const rotYDeg = finiteOr(sector.rotYDeg, 0);

  return {
    x: posX + widthX / 2,
    y: posY + heightY / 2,
    z: posZ + depthZ / 2,
    rotYRad: (rotYDeg * Math.PI) / 180,
  };
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Compute child StorageLocation3DDto mesh offset inside its parent sector's centered pivot group.
 */
export function computeLocationLocalOffset(
  loc: StorageLocation3DDto,
  sector: Sector3DDto,
): Vec3 {
  const relX = finiteOr(loc.relX, 0);
  const relY = finiteOr(loc.relY, 0);
  const relZ = finiteOr(loc.relZ, 0);
  const bw = Math.max(0.02, finiteOr(loc.boxWidth, 0.8));
  const bh = Math.max(0.02, finiteOr(loc.boxHeight, 1.2));
  const bd = Math.max(0.02, finiteOr(loc.boxDepth, 0.6));
  const sw = Math.max(0.05, finiteOr(sector.widthX, 1));
  const sh = Math.max(0.05, finiteOr(sector.heightY, 2.5));
  const sd = Math.max(0.05, finiteOr(sector.depthZ, 1));

  return {
    x: relX + bw / 2 - sw / 2,
    y: relY + bh / 2 - sh / 2,
    z: relZ + bd / 2 - sd / 2,
  };
}

/**
 * Convert a world-space horizontal drag delta (dx, dz) into sector-local (dRelX, dRelZ)
 * via inverse Y-rotation matching MiHogar AdminDashboard.html.
 */
export function worldDeltaToSectorLocal(
  dx: number,
  dz: number,
  rotYDeg: number,
): { dRelX: number; dRelZ: number } {
  const fx = finiteOr(dx, 0);
  const fz = finiteOr(dz, 0);
  const rad = (finiteOr(rotYDeg, 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    dRelX: fx * cos - fz * sin,
    dRelZ: fx * sin + fz * cos,
  };
}

/**
 * Apply a world-space horizontal drag delta to a location inside its parent sector,
 * returning the new 0.05m-snapped (relX, relZ).
 */
export function applyWorldDeltaToLocation(
  loc: Pick<StorageLocation3DDto, 'relX' | 'relZ'>,
  sectorRotYDeg: number,
  dx: number,
  dz: number,
): { relX: number; relZ: number } {
  const { dRelX, dRelZ } = worldDeltaToSectorLocal(dx, dz, sectorRotYDeg);
  return {
    relX: snap05(finiteOr(loc.relX, 0) + dRelX),
    relZ: snap05(finiteOr(loc.relZ, 0) + dRelZ),
  };
}

/**
 * Safely format an inventory item's display name and unit price for UI rendering,
 * respecting CAMOUFLAGED masking even if client receives an unmasked owner/viewer edge case.
 */
export function getInventoryDisplayInfo(
  item: InventoryObjectDto,
  viewerUserId?: string | null,
): { displayName: string; displayPriceClp: number; isMasked: boolean } {
  const isOwner = !viewerUserId || item.ownerUserId === viewerUserId;
  if (item.visibilityMode === 'CAMOUFLAGED' && !isOwner) {
    return {
      displayName: item.apparentItemName || 'Artículo reservado',
      displayPriceClp:
        item.apparentValueClp !== null && item.apparentValueClp !== undefined
          ? item.apparentValueClp
          : item.unitPriceClp,
      isMasked: true,
    };
  }
  return {
    displayName: item.productName,
    displayPriceClp: item.unitPriceClp,
    isMasked: false,
  };
}
