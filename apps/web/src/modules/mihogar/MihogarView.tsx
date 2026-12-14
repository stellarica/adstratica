import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  HomeSummaryDto,
  InventoryObjectDto,
  MihogarModel3DResponse,
  MihogarSyncStatus,
  Sector3DDto,
  StorageLocation3DDto,
  StorageType,
  VisibilityMode,
} from '@adstratica/shared';
import { mihogarApi } from './api';
import {
  STORAGE_TYPES,
  applyWorldDeltaToLocation,
  argbIntToHex,
  getInventoryDisplayInfo,
  getStorageTypeStyle,
  hexToArgbInt,
  snap05,
} from './geometry3d';
import { Home3DViewport, type InteractionMode3D } from './Home3DViewport';

export function MihogarView() {
  const [status, setStatus] = useState<MihogarSyncStatus | null>(null);
  const [homes, setHomes] = useState<HomeSummaryDto[]>([]);
  const [activeHomeId, setActiveHomeId] = useState<string>('depto_principal');
  const [model, setModel] = useState<MihogarModel3DResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [mode, setMode] = useState<InteractionMode3D>('camera');
  const [storageFilter, setStorageFilter] = useState<string>('ALL');
  const [selectedSectorId, setSelectedSectorId] = useState<number | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(null);

  // Add/Edit Sector modal/form
  const [showAddSector, setShowAddSector] = useState<boolean>(false);
  const [sectorName, setSectorName] = useState<string>('');
  const [sectorPosX, setSectorPosX] = useState<string>('0');
  const [sectorPosZ, setSectorPosZ] = useState<string>('0');
  const [sectorWidthX, setSectorWidthX] = useState<string>('3');
  const [sectorHeightY, setSectorHeightY] = useState<string>('2.6');
  const [sectorDepthZ, setSectorDepthZ] = useState<string>('3');
  const [sectorRotY, setSectorRotY] = useState<string>('0');
  const [sectorColor, setSectorColor] = useState<string>('#4fc3f7');

  // Add Location form
  const [showAddLocation, setShowAddLocation] = useState<boolean>(false);
  const [locName, setLocName] = useState<string>('');
  const [locSub, setLocSub] = useState<string>('General');
  const [locStorageType, setLocStorageType] = useState<StorageType>('AMBIENTE');
  const [locRelX, setLocRelX] = useState<string>('0.2');
  const [locRelY, setLocRelY] = useState<string>('0');
  const [locRelZ, setLocRelZ] = useState<string>('0.2');

  // Add Inventory Item form
  const [showAddItem, setShowAddItem] = useState<boolean>(false);
  const [itemName, setItemName] = useState<string>('');
  const [itemQty, setItemQty] = useState<string>('1');
  const [itemMinThresh, setItemMinThresh] = useState<string>('1');
  const [itemPrice, setItemPrice] = useState<string>('0');
  const [itemVisibility, setItemVisibility] = useState<VisibilityMode>('PUBLIC');
  const [itemApparentName, setItemApparentName] = useState<string>('');
  const [itemApparentPrice, setItemApparentPrice] = useState<string>('');

  const loadModel = useCallback(async (targetHomeId: string) => {
    setLoading(true);
    setError(null);
    try {
      const m = await mihogarApi.getModel3d(targetHomeId);
      setModel(m);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, homeList] = await Promise.all([mihogarApi.getStatus(), mihogarApi.listHomes()]);
      setStatus(st);
      setHomes(homeList);
      const chosen = st.homeId || homeList[0]?.homeId || 'depto_principal';
      setActiveHomeId(chosen);
      const m = await mihogarApi.getModel3d(chosen);
      setModel(m);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleHomeChange = async (nextHomeId: string) => {
    setActiveHomeId(nextHomeId);
    setSelectedSectorId(null);
    setSelectedLocationId(null);
    await loadModel(nextHomeId);
  };

  const handleSync = async (syncMode: 'two-way' | 'pull' = 'two-way') => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await mihogarApi.sync(activeHomeId, syncMode);
      setNotice(`Synced ${res.homeName}: pushed ${res.pushedCount}, pulled ${res.pulledCount}`);
      await loadModel(activeHomeId);
      const h = await mihogarApi.listHomes();
      setHomes(h);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const sectors = useMemo(() => model?.sectors3D ?? [], [model]);
  const locations = useMemo(() => model?.locations3D ?? [], [model]);
  const inventory = useMemo(() => model?.inventoryObjects ?? [], [model]);

  const selectedSector = useMemo(
    () => sectors.find((s) => s.sectorId === selectedSectorId) ?? null,
    [sectors, selectedSectorId],
  );
  const selectedLocation = useMemo(
    () => locations.find((l) => l.locationId === selectedLocationId) ?? null,
    [locations, selectedLocationId],
  );

  const visibleLocations = useMemo(
    () =>
      locations.filter((loc) => {
        if (selectedSectorId !== null && loc.sectorId !== selectedSectorId) return false;
        if (storageFilter !== 'ALL' && loc.storageType !== storageFilter) return false;
        return true;
      }),
    [locations, selectedSectorId, storageFilter],
  );

  const locationInventory = useMemo(() => {
    if (selectedLocationId === null) return [];
    return inventory.filter((o) => !o.isDeleted && o.locationId === selectedLocationId);
  }, [inventory, selectedLocationId]);

  const handleMoveLocation = useCallback(
    async (locationId: number, relX: number, relZ: number) => {
      const snappedX = snap05(relX);
      const snappedZ = snap05(relZ);
      try {
        const updated = await mihogarApi.updateLocation(locationId, {
          homeId: activeHomeId,
          relX: snappedX,
          relZ: snappedZ,
        });
        setModel((prev) =>
          prev
            ? {
                ...prev,
                locations3D: prev.locations3D.map((l) =>
                  l.locationId === locationId ? updated : l,
                ),
              }
            : prev,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeHomeId],
  );

  const handleMoveSector = useCallback(
    async (sectorId: number, posX: number, posZ: number) => {
      try {
        const updated = await mihogarApi.updateSector(sectorId, {
          homeId: activeHomeId,
          posX: snap05(posX),
          posZ: snap05(posZ),
        });
        setModel((prev) =>
          prev
            ? {
                ...prev,
                sectors3D: prev.sectors3D.map((s) => (s.sectorId === sectorId ? updated : s)),
              }
            : prev,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeHomeId],
  );

  const handleRotateSector = useCallback(
    async (sectorId: number, rotYDeg: number) => {
      try {
        const updated = await mihogarApi.updateSector(sectorId, {
          homeId: activeHomeId,
          rotYDeg,
        });
        setModel((prev) =>
          prev
            ? {
                ...prev,
                sectors3D: prev.sectors3D.map((s) => (s.sectorId === sectorId ? updated : s)),
              }
            : prev,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeHomeId],
  );

  const handleNudgeWorldX = async () => {
    if (!selectedLocation) return;
    const parentSector = sectors.find((s) => s.sectorId === selectedLocation.sectorId);
    const next = applyWorldDeltaToLocation(
      selectedLocation,
      parentSector?.rotYDeg ?? 0,
      0.33,
      0.12,
    );
    await handleMoveLocation(selectedLocation.locationId, next.relX, next.relZ);
  };

  const handleCreateSector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sectorName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await mihogarApi.createSector({
        homeId: activeHomeId,
        name: sectorName.trim(),
        posX: Number(sectorPosX) || 0,
        posY: 0,
        posZ: Number(sectorPosZ) || 0,
        widthX: Math.max(0.5, Number(sectorWidthX) || 2),
        heightY: Math.max(0.5, Number(sectorHeightY) || 2.6),
        depthZ: Math.max(0.5, Number(sectorDepthZ) || 2),
        rotYDeg: Number(sectorRotY) || 0,
        colorHex: hexToArgbInt(sectorColor),
      });
      setModel((prev) =>
        prev ? { ...prev, sectors3D: [...prev.sectors3D, created] } : prev,
      );
      setSelectedSectorId(created.sectorId);
      setSectorName('');
      setShowAddSector(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSectorId = selectedSectorId ?? sectors[0]?.sectorId;
    if (!targetSectorId || !locName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await mihogarApi.createLocation({
        homeId: activeHomeId,
        sectorId: targetSectorId,
        name: locName.trim(),
        subCompartment: locSub.trim() || 'General',
        storageType: locStorageType,
        relX: snap05(Number(locRelX) || 0),
        relY: snap05(Number(locRelY) || 0),
        relZ: snap05(Number(locRelZ) || 0),
      });
      setModel((prev) =>
        prev ? { ...prev, locations3D: [...prev.locations3D, created] } : prev,
      );
      setSelectedLocationId(created.locationId);
      setLocName('');
      setShowAddLocation(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedLocationId === null) return;
    const qty = Number(itemQty);
    const minThresh = Number(itemMinThresh);
    const price = Number(itemPrice);
    if (!itemName.trim() || !Number.isFinite(qty) || qty < 0) {
      setError('Product name is required and quantity must be >= 0.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await mihogarApi.createInventory({
        homeId: activeHomeId,
        locationId: selectedLocationId,
        productName: itemName.trim(),
        currentQuantity: qty,
        minThreshold: Number.isFinite(minThresh) && minThresh >= 0 ? minThresh : 1,
        unitPriceClp: Number.isFinite(price) && price >= 0 ? Math.round(price) : 0,
        visibilityMode: itemVisibility,
        apparentItemName: itemVisibility === 'CAMOUFLAGED' ? itemApparentName.trim() || null : null,
        apparentValueClp:
          itemVisibility === 'CAMOUFLAGED' && itemApparentPrice.trim()
            ? Math.max(0, Math.round(Number(itemApparentPrice) || 0))
            : null,
      });
      setModel((prev) =>
        prev ? { ...prev, inventoryObjects: [...prev.inventoryObjects, created] } : prev,
      );
      setItemName('');
      setItemQty('1');
      setItemPrice('0');
      setItemApparentName('');
      setItemApparentPrice('');
      setShowAddItem(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAdjustQuantity = async (item: InventoryObjectDto, delta: number) => {
    const nextQty = Math.max(0, Number((item.currentQuantity + delta).toFixed(2)));
    try {
      const updated = await mihogarApi.updateInventory(item.inventoryId, {
        homeId: activeHomeId,
        currentQuantity: nextQty,
      });
      setModel((prev) =>
        prev
          ? {
              ...prev,
              inventoryObjects: prev.inventoryObjects.map((o) =>
                o.inventoryId === item.inventoryId ? updated : o,
              ),
            }
          : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteInventory = async (item: InventoryObjectDto) => {
    try {
      await mihogarApi.deleteInventory(item.inventoryId, activeHomeId);
      setModel((prev) =>
        prev
          ? {
              ...prev,
              inventoryObjects: prev.inventoryObjects.filter(
                (o) => o.inventoryId !== item.inventoryId,
              ),
            }
          : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const homeOptions = useMemo(() => {
    if (homes.some((h) => h.homeId === activeHomeId)) return homes;
    return [
      ...homes,
      {
        homeId: activeHomeId,
        name: model?.homeName || activeHomeId,
        description: '',
        userRole: 'OWNER',
        sectorCount: sectors.length,
        storageCount: locations.length,
        objectCount: inventory.length,
      },
    ];
  }, [homes, activeHomeId, model?.homeName, sectors.length, locations.length, inventory.length]);

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h2 className="text-lg font-semibold">3D Home Layout & Inventory</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {status?.connected
              ? `Synced with ${status.serverUrl} (${status.username})`
              : 'Local mode — configure MiHogar-Core in Settings > MiHogar Sync'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            data-testid="mihogar-home-select"
            aria-label="Active Home"
            value={activeHomeId}
            onChange={(e) => void handleHomeChange(e.target.value)}
            className="rounded-lg border px-2.5 py-1.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            {homeOptions.map((h) => (
              <option key={h.homeId} value={h.homeId}>
                {h.name || h.homeId}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-lg border overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
            {(['camera', 'move', 'rotate'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className="px-2.5 py-1.5 text-xs font-medium capitalize"
                style={{
                  backgroundColor: mode === m ? 'var(--accent)' : 'var(--bg-elevated)',
                  color: mode === m ? '#ffffff' : 'var(--text-primary)',
                }}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={busy || !status?.connected}
            onClick={() => void handleSync('two-way')}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {busy ? 'Syncing...' : 'Sync Now'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)', backgroundColor: 'rgba(239,68,68,0.08)' }}
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--success)', color: 'var(--success)', backgroundColor: 'rgba(16,185,129,0.08)' }}
        >
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: 3D Viewport + Sectors & Locations */}
        <div className="lg:col-span-7 space-y-4">
          <Home3DViewport
            sectors={sectors}
            locations={locations}
            selectedSectorId={selectedSectorId}
            selectedLocationId={selectedLocationId}
            storageFilter={storageFilter}
            mode={mode}
            onSelectSector={setSelectedSectorId}
            onSelectLocation={setSelectedLocationId}
            onMoveLocation={handleMoveLocation}
            onMoveSector={handleMoveSector}
            onRotateSector={handleRotateSector}
          />

          {!loading && sectors.length === 0 && (
            <div
              className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <p className="text-sm font-medium">No sectors or storage locations in this home yet</p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Add a 3D sector room or connect to MiHogar-Core to pull your home layout.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddSector(true)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Add Sector
              </button>
            </div>
          )}

          {/* Sectors Bar */}
          <div
            className="rounded-xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold">Sectors ({sectors.length})</h3>
                {selectedSectorId !== null && (
                  <button
                    type="button"
                    onClick={() => setSelectedSectorId(null)}
                    className="text-xs underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    Show All
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowAddSector((v) => !v)}
                className="rounded-lg border px-2.5 py-1 text-xs font-medium"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                + Sector
              </button>
            </div>

            {showAddSector && (
              <form
                onSubmit={handleCreateSector}
                className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg border p-3 text-xs"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <label className="col-span-2 space-y-1">
                  <span>Sector Name</span>
                  <input
                    type="text"
                    value={sectorName}
                    onChange={(e) => setSectorName(e.target.value)}
                    required
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Pos X (m)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={sectorPosX}
                    onChange={(e) => setSectorPosX(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Pos Z (m)</span>
                  <input
                    type="number"
                    step="0.1"
                    value={sectorPosZ}
                    onChange={(e) => setSectorPosZ(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Width X</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.5"
                    value={sectorWidthX}
                    onChange={(e) => setSectorWidthX(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Height Y</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.5"
                    value={sectorHeightY}
                    onChange={(e) => setSectorHeightY(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Depth Z</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.5"
                    value={sectorDepthZ}
                    onChange={(e) => setSectorDepthZ(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Rot Y (°)</span>
                  <input
                    type="number"
                    step="5"
                    value={sectorRotY}
                    onChange={(e) => setSectorRotY(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Color</span>
                  <input
                    type="color"
                    value={sectorColor}
                    onChange={(e) => setSectorColor(e.target.value)}
                    className="h-7 w-full rounded border p-0.5"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <div className="col-span-2 sm:col-span-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddSector(false)}
                    className="rounded border px-2.5 py-1"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded px-3 py-1 text-white"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    Create Sector
                  </button>
                </div>
              </form>
            )}

            <div className="flex flex-wrap gap-2">
              {sectors.map((s) => {
                const hex = argbIntToHex(s.colorHex);
                const active = selectedSectorId === s.sectorId;
                return (
                  <button
                    key={s.sectorId}
                    type="button"
                    data-testid={`mihogar-sector-${s.sectorId}`}
                    data-color-hex={hex}
                    onClick={() => {
                      setSelectedSectorId(active ? null : s.sectorId);
                      setSelectedLocationId(null);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition"
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                    }}
                  >
                    <span
                      data-color-hex={hex}
                      className="inline-block h-3 w-3 rounded-sm border border-black/20"
                      style={{ backgroundColor: hex }}
                    />
                    <span>{s.name}</span>
                    {s.rotYDeg !== 0 && (
                      <span className="opacity-60">{Math.round(s.rotYDeg)}°</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Storage Locations List + Filter */}
          <div
            className="rounded-xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                Storage Locations ({visibleLocations.length})
              </h3>
              <div className="flex items-center gap-2">
                <select
                  data-testid="mihogar-storage-filter"
                  aria-label="Storage Type Filter"
                  value={storageFilter}
                  onChange={(e) => setStorageFilter(e.target.value)}
                  className="rounded-lg border px-2.5 py-1 text-xs"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="ALL">All Storage Types</option>
                  {STORAGE_TYPES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={sectors.length === 0}
                  onClick={() => setShowAddLocation((v) => !v)}
                  className="rounded-lg border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  + Location
                </button>
              </div>
            </div>

            {showAddLocation && (
              <form
                onSubmit={handleCreateLocation}
                className="grid grid-cols-2 sm:grid-cols-3 gap-2 rounded-lg border p-3 text-xs"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <label className="space-y-1">
                  <span>Location Name</span>
                  <input
                    type="text"
                    value={locName}
                    onChange={(e) => setLocName(e.target.value)}
                    required
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Sub-Compartment</span>
                  <input
                    type="text"
                    value={locSub}
                    onChange={(e) => setLocSub(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Storage Type</span>
                  <select
                    value={locStorageType}
                    onChange={(e) => setLocStorageType(e.target.value as StorageType)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  >
                    {STORAGE_TYPES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span>Rel X (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={locRelX}
                    onChange={(e) => setLocRelX(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Rel Y (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={locRelY}
                    onChange={(e) => setLocRelY(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>Rel Z (m)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={locRelZ}
                    onChange={(e) => setLocRelZ(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <div className="col-span-2 sm:col-span-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddLocation(false)}
                    className="rounded border px-2.5 py-1"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded px-3 py-1 text-white"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    Create Location
                  </button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[280px] overflow-y-auto">
              {visibleLocations.map((loc) => {
                const st = getStorageTypeStyle(loc.storageType);
                const active = selectedLocationId === loc.locationId;
                return (
                  <button
                    key={loc.locationId}
                    type="button"
                    data-testid={`mihogar-location-${loc.locationId}`}
                    onClick={() => {
                      setSelectedLocationId(loc.locationId);
                      setSelectedSectorId(loc.sectorId);
                    }}
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition"
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{loc.name}</div>
                      <div className="truncate opacity-70">
                        {loc.subCompartment} · ({loc.relX.toFixed(2)}, {loc.relZ.toFixed(2)})
                      </div>
                    </div>
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{ backgroundColor: st.badgeBg, color: st.badgeText }}
                    >
                      {loc.storageType}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Inspector & Inventory Editor */}
        <div className="lg:col-span-5 space-y-4">
          {selectedSector && (
            <div
              className="rounded-xl border p-4 space-y-2 text-xs"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Sector: {selectedSector.name}</h3>
                <span className="opacity-70">
                  {selectedSector.widthX}×{selectedSector.heightY}×{selectedSector.depthZ}m ·{' '}
                  {Math.round(selectedSector.rotYDeg)}°
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleRotateSector(
                      selectedSector.sectorId,
                      ((selectedSector.rotYDeg + 15 + 180) % 360) - 180,
                    )
                  }
                  className="rounded border px-2 py-1"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  Rotate +15°
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateSector(selectedSector.sectorId, 0)}
                  className="rounded border px-2 py-1"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                >
                  Reset 0°
                </button>
              </div>
            </div>
          )}

          <div
            className="rounded-xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            {selectedLocation ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">{selectedLocation.name}</h3>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {selectedLocation.storageType} · {selectedLocation.subCompartment} · rel (
                      {selectedLocation.relX.toFixed(2)}, {selectedLocation.relY.toFixed(2)},{' '}
                      {selectedLocation.relZ.toFixed(2)})
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="mihogar-nudge-world-x"
                      onClick={() => void handleNudgeWorldX()}
                      className="rounded-lg border px-2 py-1 text-xs font-medium"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                      title="Apply rotated world-space delta (+0.33m X, +0.12m Z) snapped to 0.05m"
                    >
                      Nudge World +X
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAddItem((v) => !v)}
                      className="rounded-lg px-2.5 py-1 text-xs font-medium text-white"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      Add Item
                    </button>
                  </div>
                </div>

                {showAddItem && (
                  <form
                    onSubmit={handleCreateInventory}
                    className="space-y-2 rounded-lg border p-3 text-xs"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <label className="block space-y-1">
                      <span>Product Name</span>
                      <input
                        type="text"
                        value={itemName}
                        onChange={(e) => setItemName(e.target.value)}
                        required
                        className="w-full rounded border px-2 py-1"
                        style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                      />
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block space-y-1">
                        <span>Quantity</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={itemQty}
                          onChange={(e) => setItemQty(e.target.value)}
                          required
                          className="w-full rounded border px-2 py-1"
                          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>Min Threshold</span>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={itemMinThresh}
                          onChange={(e) => setItemMinThresh(e.target.value)}
                          className="w-full rounded border px-2 py-1"
                          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>Unit Price (CLP)</span>
                        <input
                          type="number"
                          min="0"
                          value={itemPrice}
                          onChange={(e) => setItemPrice(e.target.value)}
                          className="w-full rounded border px-2 py-1"
                          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="block space-y-1">
                        <span>Visibility</span>
                        <select
                          value={itemVisibility}
                          onChange={(e) => setItemVisibility(e.target.value as VisibilityMode)}
                          className="w-full rounded border px-2 py-1"
                          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                        >
                          <option value="PUBLIC">PUBLIC</option>
                          <option value="HIDDEN">HIDDEN</option>
                          <option value="CAMOUFLAGED">CAMOUFLAGED</option>
                        </select>
                      </label>
                      {itemVisibility === 'CAMOUFLAGED' && (
                        <>
                          <label className="block space-y-1">
                            <span>Apparent Name</span>
                            <input
                              type="text"
                              value={itemApparentName}
                              onChange={(e) => setItemApparentName(e.target.value)}
                              className="w-full rounded border px-2 py-1"
                              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                            />
                          </label>
                          <label className="block space-y-1">
                            <span>Apparent CLP</span>
                            <input
                              type="number"
                              min="0"
                              value={itemApparentPrice}
                              onChange={(e) => setItemApparentPrice(e.target.value)}
                              className="w-full rounded border px-2 py-1"
                              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                            />
                          </label>
                        </>
                      )}
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAddItem(false)}
                        className="rounded border px-2.5 py-1"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded px-3 py-1 text-white"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        Save
                      </button>
                    </div>
                  </form>
                )}

                <div className="space-y-2">
                  {locationInventory.length === 0 ? (
                    <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                      No inventory items in this location yet.
                    </p>
                  ) : (
                    locationInventory.map((item) => {
                      const info = getInventoryDisplayInfo(item, status?.userId);
                      const lowStock = item.currentQuantity <= item.minThreshold;
                      return (
                        <div
                          key={item.inventoryId}
                          className="flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs"
                          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {info.displayName}
                              {item.visibilityMode !== 'PUBLIC' && (
                                <span
                                  className="ml-1.5 rounded px-1 py-0.5 text-[10px]"
                                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                                >
                                  {item.visibilityMode}
                                </span>
                              )}
                            </div>
                            <div className="opacity-70">
                              ${info.displayPriceClp.toLocaleString('es-CL')} CLP
                              {lowStock && (
                                <span className="ml-2 font-semibold" style={{ color: 'var(--danger)' }}>
                                  Low stock
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Decrease ${info.displayName}`}
                              onClick={() => void handleAdjustQuantity(item, -1)}
                              className="rounded border px-2 py-0.5 font-semibold"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              -
                            </button>
                            <span className="w-8 text-center font-medium">
                              {item.currentQuantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase ${info.displayName}`}
                              onClick={() => void handleAdjustQuantity(item, 1)}
                              className="rounded border px-2 py-0.5 font-semibold"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              +
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${info.displayName}`}
                              onClick={() => void handleDeleteInventory(item)}
                              className="ml-1 rounded border px-2 py-0.5"
                              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                            >
                              Del
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                Select a storage location in the 3D viewport or list to inspect and edit its
                inventory.
              </div>
            )}
          </div>

          {/* All Visible Inventory Summary (ensures CAMOUFLAGED masking & search visibility) */}
          <div
            className="rounded-xl border p-4 space-y-2 text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <h3 className="text-sm font-semibold">
              Home Inventory Overview ({inventory.length})
            </h3>
            {inventory.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No inventory objects recorded.</p>
            ) : (
              <div className="max-h-[160px] overflow-y-auto space-y-1">
                {inventory.slice(0, 25).map((item) => {
                  const info = getInventoryDisplayInfo(item, status?.userId);
                  return (
                    <div
                      key={item.inventoryId}
                      className="flex items-center justify-between py-1 border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <span className="truncate">{info.displayName}</span>
                      <span className="shrink-0 opacity-75">
                        qty {item.currentQuantity} · ${info.displayPriceClp.toLocaleString('es-CL')}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
