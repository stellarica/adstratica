import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { Sector3DDto, StorageLocation3DDto } from '@adstratica/shared';
import {
  applyWorldDeltaToLocation,
  argbIntToHex,
  computeLocationLocalOffset,
  computeSectorPivot,
  getStorageTypeStyle,
  normalizeDeg,
  snap05,
} from './geometry3d';

export type InteractionMode3D = 'camera' | 'move' | 'rotate';

export interface Home3DViewportProps {
  sectors: Sector3DDto[];
  locations: StorageLocation3DDto[];
  selectedSectorId: number | null;
  selectedLocationId: number | null;
  storageFilter: string;
  mode: InteractionMode3D;
  onSelectSector: (sectorId: number | null) => void;
  onSelectLocation: (locationId: number | null) => void;
  onMoveLocation: (locationId: number, relX: number, relZ: number) => void;
  onMoveSector: (sectorId: number, posX: number, posZ: number) => void;
  onRotateSector: (sectorId: number, rotYDeg: number) => void;
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.Line) {
      obj.geometry?.dispose();
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) {
          m.dispose();
        }
      } else {
        obj.material?.dispose();
      }
    }
  });
}

function detectWebGLSupport(canvas: HTMLCanvasElement): boolean {
  if (typeof WebGLRenderingContext === 'undefined') return false;
  try {
    const gl =
      canvas.getContext('webgl2', { antialias: true, alpha: true, preserveDrawingBuffer: true }) ||
      canvas.getContext('webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true });
    return Boolean(gl);
  } catch {
    return false;
  }
}

export function Home3DViewport({
  sectors,
  locations,
  selectedSectorId,
  selectedLocationId,
  storageFilter,
  mode,
  onSelectSector,
  onSelectLocation,
  onMoveLocation,
  onMoveSector,
  onRotateSector,
}: Home3DViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [webglReady, setWebglReady] = useState<boolean>(true);
  const [zoomTrigger, setZoomTrigger] = useState<number>(0);

  // Camera spherical state kept in ref for smooth 60fps orbit without React re-renders
  const camRef = useRef({
    theta: Math.PI / 4,
    phi: Math.PI / 3.2,
    radius: 16,
    target: new THREE.Vector3(3, 0.8, 3),
  });

  // Scene refs
  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    dynamicGroup: THREE.Group;
    sectorMeshes: THREE.Mesh[];
    locationMeshes: THREE.Mesh[];
    renderNow: () => void;
  } | null>(null);

  // Latest props ref for pointer handlers
  const latestRef = useRef({
    sectors,
    locations,
    selectedSectorId,
    selectedLocationId,
    mode,
    onSelectSector,
    onSelectLocation,
    onMoveLocation,
    onMoveSector,
    onRotateSector,
  });
  latestRef.current = {
    sectors,
    locations,
    selectedSectorId,
    selectedLocationId,
    mode,
    onSelectSector,
    onSelectLocation,
    onMoveLocation,
    onMoveSector,
    onRotateSector,
  };

  // Drag state ref
  const dragRef = useRef<{
    active: boolean;
    button: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
    startTheta: number;
    startPhi: number;
    dragPlaneY: number;
    dragWorldStart: THREE.Vector3 | null;
    dragLocStart: { locationId: number; relX: number; relZ: number; sectorRotYDeg: number } | null;
    dragSectorStart: { sectorId: number; posX: number; posZ: number; rotYDeg: number } | null;
  }>({
    active: false,
    button: 0,
    startClientX: 0,
    startClientY: 0,
    moved: false,
    startTheta: 0,
    startPhi: 0,
    dragPlaneY: 0,
    dragWorldStart: null,
    dragLocStart: null,
    dragSectorStart: null,
  });

  // Center camera on layout when sectors first load
  const initialCenteredRef = useRef(false);
  useEffect(() => {
    if (sectors.length > 0 && !initialCenteredRef.current) {
      initialCenteredRef.current = true;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const s of sectors) {
        const p = computeSectorPivot(s);
        minX = Math.min(minX, p.x - s.widthX / 2);
        maxX = Math.max(maxX, p.x + s.widthX / 2);
        minZ = Math.min(minZ, p.z - s.depthZ / 2);
        maxZ = Math.max(maxZ, p.z + s.depthZ / 2);
      }
      if (Number.isFinite(minX) && Number.isFinite(maxX)) {
        camRef.current.target.set((minX + maxX) / 2, 0.8, (minZ + maxZ) / 2);
        const span = Math.max(maxX - minX, maxZ - minZ, 6);
        camRef.current.radius = Math.min(34, Math.max(10, span * 1.35));
        threeRef.current?.renderNow();
      }
    }
  }, [sectors]);

  const updateCameraTransform = useCallback((camera: THREE.PerspectiveCamera) => {
    const c = camRef.current;
    const clampedPhi = Math.max(0.18, Math.min(Math.PI / 2 - 0.04, c.phi));
    c.phi = clampedPhi;
    const x = c.target.x + c.radius * Math.sin(clampedPhi) * Math.cos(c.theta);
    const y = c.target.y + c.radius * Math.cos(clampedPhi);
    const z = c.target.z + c.radius * Math.sin(clampedPhi) * Math.sin(c.theta);
    camera.position.set(x, y, z);
    camera.lookAt(c.target);
  }, []);

  // Initialize Three.js WebGL renderer & lifecycle
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    if (!detectWebGLSupport(canvas)) {
      setWebglReady(false);
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
    } catch {
      setWebglReady(false);
      return;
    }

    setWebglReady(true);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a);

    const initW = Math.max(container.clientWidth || 640, 320);
    const initH = Math.max(container.clientHeight || 400, 240);
    const camera = new THREE.PerspectiveCamera(45, initW / initH, 0.1, 150);
    renderer.setSize(initW, initH, false);

    const ambient = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
    dirLight.position.set(12, 20, 14);
    scene.add(dirLight);

    const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.35);
    fillLight.position.set(-10, 8, -10);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(28, 28, 0x475569, 0x1e293b);
    grid.position.y = -0.005;
    scene.add(grid);

    const dynamicGroup = new THREE.Group();
    scene.add(dynamicGroup);

    const renderNow = () => {
      updateCameraTransform(camera);
      renderer.render(scene, camera);
    };

    threeRef.current = {
      renderer,
      scene,
      camera,
      dynamicGroup,
      sectorMeshes: [],
      locationMeshes: [],
      renderNow,
    };

    let rafId = 0;
    const animate = () => {
      rafId = window.requestAnimationFrame(animate);
      renderNow();
    };
    renderNow();
    rafId = window.requestAnimationFrame(animate);

    const handleResize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
        renderNow();
      }
    };

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(handleResize);
      observer.observe(container);
    }
    window.addEventListener('resize', handleResize);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
      disposeObject3D(scene);
      renderer.dispose();
      threeRef.current = null;
    };
  }, [updateCameraTransform]);

  // Rebuild dynamic meshes whenever sectors/locations/selection/filter changes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;

    disposeObject3D(ctx.dynamicGroup);
    ctx.dynamicGroup.clear();
    ctx.sectorMeshes = [];
    ctx.locationMeshes = [];

    const sectorMap = new Map<number, Sector3DDto>();
    const sectorGroupMap = new Map<number, THREE.Group>();

    for (const sector of sectors) {
      sectorMap.set(sector.sectorId, sector);
      const pivot = computeSectorPivot(sector);
      const group = new THREE.Group();
      group.position.set(pivot.x, pivot.y, pivot.z);
      group.rotation.y = pivot.rotYRad;

      const sw = Math.max(0.05, Number.isFinite(sector.widthX) ? sector.widthX : 1);
      const sh = Math.max(0.05, Number.isFinite(sector.heightY) ? sector.heightY : 2.5);
      const sd = Math.max(0.05, Number.isFinite(sector.depthZ) ? sector.depthZ : 1);

      const isSelected = selectedSectorId === sector.sectorId;
      const colorHex = argbIntToHex(sector.colorHex);
      const boxGeom = new THREE.BoxGeometry(sw, sh, sd);
      const mat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(colorHex),
        transparent: true,
        opacity: isSelected ? 0.42 : 0.22,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(boxGeom, mat);
      mesh.userData = { kind: 'sector', sectorId: sector.sectorId };
      group.add(mesh);
      ctx.sectorMeshes.push(mesh);

      const edges = new THREE.EdgesGeometry(boxGeom);
      const lineMat = new THREE.LineBasicMaterial({
        color: isSelected ? 0xffffff : new THREE.Color(colorHex),
      });
      const wire = new THREE.LineSegments(edges, lineMat);
      group.add(wire);

      ctx.dynamicGroup.add(group);
      sectorGroupMap.set(sector.sectorId, group);
    }

    for (const loc of locations) {
      const parentSector = sectorMap.get(loc.sectorId);
      const parentGroup = sectorGroupMap.get(loc.sectorId);
      if (!parentSector || !parentGroup) continue;

      const matchesFilter = storageFilter === 'ALL' || loc.storageType === storageFilter;
      const isSelected = selectedLocationId === loc.locationId;
      const style = getStorageTypeStyle(loc.storageType);

      const bw = Math.max(0.02, Number.isFinite(loc.boxWidth) ? loc.boxWidth : 0.8);
      const bh = Math.max(0.02, Number.isFinite(loc.boxHeight) ? loc.boxHeight : 1.2);
      const bd = Math.max(0.02, Number.isFinite(loc.boxDepth) ? loc.boxDepth : 0.6);

      const offset = computeLocationLocalOffset(loc, parentSector);
      const geom = new THREE.BoxGeometry(bw, bh, bd);
      const mat = new THREE.MeshLambertMaterial({
        color: style.colorInt,
        emissive: isSelected ? 0x334155 : 0x000000,
        transparent: !matchesFilter,
        opacity: matchesFilter ? 0.92 : 0.18,
      });
      const locMesh = new THREE.Mesh(geom, mat);
      locMesh.position.set(offset.x, offset.y, offset.z);
      locMesh.userData = { kind: 'location', locationId: loc.locationId, sectorId: loc.sectorId };
      parentGroup.add(locMesh);
      ctx.locationMeshes.push(locMesh);

      const edges = new THREE.EdgesGeometry(geom);
      const edgeMat = new THREE.LineBasicMaterial({
        color: isSelected ? 0xfef08a : 0x0f172a,
      });
      const wire = new THREE.LineSegments(edges, edgeMat);
      wire.position.copy(locMesh.position);
      parentGroup.add(wire);
    }

    ctx.renderNow();
  }, [sectors, locations, selectedSectorId, selectedLocationId, storageFilter, zoomTrigger]);

  // Raycast helper
  const getNdc = (clientX: number, clientY: number): THREE.Vector2 | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
  };

  const intersectFloor = (clientX: number, clientY: number, planeY = 0): THREE.Vector3 | null => {
    const ctx = threeRef.current;
    const ndc = getNdc(clientX, clientY);
    if (!ctx || !ndc) return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, ctx.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    d.active = true;
    d.button = e.button;
    d.startClientX = e.clientX;
    d.startClientY = e.clientY;
    d.moved = false;
    d.startTheta = camRef.current.theta;
    d.startPhi = camRef.current.phi;
    d.dragPlaneY = 0;
    d.dragWorldStart = null;
    d.dragLocStart = null;
    d.dragSectorStart = null;

    const { mode: curMode, locations: curLocs, sectors: curSectors, selectedLocationId: selLocId, selectedSectorId: selSecId } =
      latestRef.current;

    if (curMode === 'move' && e.button === 0) {
      if (selLocId !== null) {
        const loc = curLocs.find((l) => l.locationId === selLocId);
        const sec = loc ? curSectors.find((s) => s.sectorId === loc.sectorId) : undefined;
        if (loc && sec) {
          const planeY =
            (Number.isFinite(sec.posY) ? sec.posY : 0) + (Number.isFinite(loc.relY) ? loc.relY : 0);
          d.dragPlaneY = planeY;
          d.dragWorldStart = intersectFloor(e.clientX, e.clientY, planeY);
          d.dragLocStart = {
            locationId: loc.locationId,
            relX: loc.relX,
            relZ: loc.relZ,
            sectorRotYDeg: sec.rotYDeg,
          };
        }
      } else if (selSecId !== null) {
        const sec = curSectors.find((s) => s.sectorId === selSecId);
        if (sec) {
          const planeY = Number.isFinite(sec.posY) ? sec.posY : 0;
          d.dragPlaneY = planeY;
          d.dragWorldStart = intersectFloor(e.clientX, e.clientY, planeY);
          d.dragSectorStart = {
            sectorId: sec.sectorId,
            posX: sec.posX,
            posZ: sec.posZ,
            rotYDeg: sec.rotYDeg,
          };
        }
      }
    } else if (curMode === 'rotate' && e.button === 0 && selSecId !== null) {
      const sec = curSectors.find((s) => s.sectorId === selSecId);
      if (sec) {
        d.dragSectorStart = {
          sectorId: sec.sectorId,
          posX: sec.posX,
          posZ: sec.posZ,
          rotYDeg: sec.rotYDeg,
        };
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startClientX;
    const dy = e.clientY - d.startClientY;
    if (Math.hypot(dx, dy) > 4) {
      d.moved = true;
    }

    const { mode: curMode } = latestRef.current;
    if (curMode === 'camera' || e.button === 2 || (!d.dragLocStart && !d.dragSectorStart)) {
      camRef.current.theta = d.startTheta + dx * 0.008;
      camRef.current.phi = d.startPhi - dy * 0.008;
      threeRef.current?.renderNow();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;

    const {
      mode: curMode,
      onSelectLocation: selectLoc,
      onSelectSector: selectSec,
      onMoveLocation: moveLoc,
      onMoveSector: moveSec,
      onRotateSector: rotateSec,
    } = latestRef.current;

    if (!d.moved) {
      // Raycast click: location meshes first, then sector meshes
      const ctx = threeRef.current;
      const ndc = getNdc(e.clientX, e.clientY);
      if (ctx && ndc) {
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(ndc, ctx.camera);
        const locHits = raycaster.intersectObjects(ctx.locationMeshes, false);
        if (locHits.length > 0) {
          const hitData = locHits[0].object.userData as { locationId?: number; sectorId?: number };
          if (typeof hitData.sectorId === 'number') selectSec(hitData.sectorId);
          if (typeof hitData.locationId === 'number') selectLoc(hitData.locationId);
          return;
        }
        const secHits = raycaster.intersectObjects(ctx.sectorMeshes, false);
        if (secHits.length > 0) {
          const hitData = secHits[0].object.userData as { sectorId?: number };
          if (typeof hitData.sectorId === 'number') {
            selectSec(hitData.sectorId);
            selectLoc(null);
            return;
          }
        }
      }
      return;
    }

    if (curMode === 'move') {
      if (d.dragLocStart && d.dragWorldStart) {
        const endWorld = intersectFloor(e.clientX, e.clientY, d.dragPlaneY);
        if (endWorld) {
          const worldDx = endWorld.x - d.dragWorldStart.x;
          const worldDz = endWorld.z - d.dragWorldStart.z;
          const next = applyWorldDeltaToLocation(
            d.dragLocStart,
            d.dragLocStart.sectorRotYDeg,
            worldDx,
            worldDz,
          );
          moveLoc(d.dragLocStart.locationId, next.relX, next.relZ);
        }
      } else if (d.dragSectorStart && d.dragWorldStart) {
        const endWorld = intersectFloor(e.clientX, e.clientY, d.dragPlaneY);
        if (endWorld) {
          const worldDx = endWorld.x - d.dragWorldStart.x;
          const worldDz = endWorld.z - d.dragWorldStart.z;
          moveSec(
            d.dragSectorStart.sectorId,
            snap05(d.dragSectorStart.posX + worldDx),
            snap05(d.dragSectorStart.posZ + worldDz),
          );
        }
      }
    } else if (curMode === 'rotate' && d.dragSectorStart) {
      const dx = e.clientX - d.startClientX;
      const deltaDeg = Math.round((dx * 0.5) / 5) * 5;
      const nextRot = normalizeDeg(d.dragSectorStart.rotYDeg + deltaDeg);
      rotateSec(d.dragSectorStart.sectorId, nextRot);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    camRef.current.radius = Math.max(2.5, Math.min(40, camRef.current.radius + e.deltaY * 0.012));
    threeRef.current?.renderNow();
  };

  const adjustZoom = (delta: number) => {
    camRef.current.radius = Math.max(2.5, Math.min(40, camRef.current.radius + delta));
    threeRef.current?.renderNow();
    setZoomTrigger((z) => z + 1);
  };

  const resetCamera = () => {
    camRef.current.theta = Math.PI / 4;
    camRef.current.phi = Math.PI / 3.2;
    camRef.current.radius = 16;
    threeRef.current?.renderNow();
    setZoomTrigger((z) => z + 1);
  };

  const filteredLocationsCount = useMemo(
    () =>
      locations.filter((l) => storageFilter === 'ALL' || l.storageType === storageFilter).length,
    [locations, storageFilter],
  );

  return (
    <div
      ref={containerRef}
      className="relative w-full h-[400px] min-h-[360px] rounded-xl border overflow-hidden select-none"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: '#0f172a' }}
    >
      <canvas
        ref={canvasRef}
        data-testid="mihogar-3d-canvas"
        aria-label="3D Home Layout Canvas"
        width={640}
        height={400}
        className="block w-full h-full cursor-grab active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {!webglReady && (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-4 text-center text-xs"
          style={{ color: '#cbd5e1', backgroundColor: 'rgba(15, 23, 42, 0.85)' }}
        >
          <p className="font-semibold text-sm">3D Schematic Fallback (WebGL unavailable)</p>
          <p className="mt-1 opacity-80">
            {sectors.length} sectors · {filteredLocationsCount} visible locations
          </p>
        </div>
      )}

      <div className="absolute top-3 left-3 flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium bg-slate-900/80 text-slate-200 border border-slate-700/80">
        <span>Mode: {mode.toUpperCase()}</span>
        <span className="opacity-50">|</span>
        <span>
          {sectors.length} sectors · {filteredLocationsCount} locations
        </span>
      </div>

      <div className="absolute bottom-3 right-3 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => adjustZoom(-2)}
          aria-label="Zoom In"
          className="rounded-lg px-2.5 py-1 text-xs font-medium bg-slate-900/85 text-slate-100 border border-slate-700 hover:bg-slate-800"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => adjustZoom(2)}
          aria-label="Zoom Out"
          className="rounded-lg px-2.5 py-1 text-xs font-medium bg-slate-900/85 text-slate-100 border border-slate-700 hover:bg-slate-800"
        >
          -
        </button>
        <button
          type="button"
          onClick={resetCamera}
          aria-label="Reset Camera"
          className="rounded-lg px-2.5 py-1 text-xs font-medium bg-slate-900/85 text-slate-100 border border-slate-700 hover:bg-slate-800"
        >
          Reset View
        </button>
      </div>
    </div>
  );
}
