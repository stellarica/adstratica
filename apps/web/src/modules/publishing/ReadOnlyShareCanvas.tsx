import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReadOnlyShareCanvasHandle {
  fit: () => void;
  zoomBy: (factor: number) => void;
  resetZoom: () => void;
}

export interface ReadOnlyShareCanvasProps {
  /** World-space rectangles used to compute the fit-to-view bounds. */
  contentRects: CanvasRect[];
  /** World-space content (absolutely positioned at world coordinates, may be negative). */
  children: ReactNode;
  onViewportChange?: (viewport: CanvasViewport) => void;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;
const FIT_PADDING = 48;

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/** Zoom by `factor` keeping the world point under (cx, cy) fixed on screen. */
export function zoomAtPoint(vp: CanvasViewport, cx: number, cy: number, factor: number): CanvasViewport {
  const zoom = clampZoom(vp.zoom * factor);
  const worldX = (cx - vp.x) / vp.zoom;
  const worldY = (cy - vp.y) / vp.zoom;
  return { x: cx - worldX * zoom, y: cy - worldY * zoom, zoom };
}

export function boundsOf(rects: CanvasRect[]): CanvasRect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Viewport that shows all of `bounds` inside a (width x height) screen, never zooming past 100%. */
export function fitViewport(bounds: CanvasRect | null, width: number, height: number): CanvasViewport {
  if (!bounds || width <= 0 || height <= 0) return { x: FIT_PADDING, y: FIT_PADDING, zoom: 1 };
  // Smaller margins on phones so the overview isn't wasted on padding
  const pad = Math.min(FIT_PADDING, Math.round(Math.min(width, height) * 0.04));
  const availW = Math.max(1, width - pad * 2);
  const availH = Math.max(1, height - pad * 2);
  const zoom = clampZoom(Math.min(1, availW / Math.max(1, bounds.width), availH / Math.max(1, bounds.height)));
  return {
    x: (width - bounds.width * zoom) / 2 - bounds.x * zoom,
    y: (height - bounds.height * zoom) / 2 - bounds.y * zoom,
    zoom,
  };
}

/** True when a wheel event over `target` should scroll an inner scrollable card instead of zooming. */
function innerScrollWants(target: EventTarget | null, root: HTMLElement, deltaY: number): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== root) {
    if (el.dataset.shareScroll === '1' && el.scrollHeight > el.clientHeight + 1) {
      if (deltaY < 0 && el.scrollTop > 0) return true;
      if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Read-only infinite canvas for public shares: drag (mouse/touch) to pan, wheel / pinch /
 * ctrl+wheel to zoom at the cursor, keyboard +/-/0/arrows, fit-to-view on load.
 * Mirrors the Mind Space InfiniteCanvas transform model (translate + scale of a world stage).
 */
export const ReadOnlyShareCanvas = forwardRef<ReadOnlyShareCanvasHandle, ReadOnlyShareCanvasProps>(
  function ReadOnlyShareCanvas({ contentRects, children, onViewportChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [viewport, setViewportState] = useState<CanvasViewport>({ x: 0, y: 0, zoom: 1 });
    const viewportRef = useRef(viewport);
    const [isPanning, setIsPanning] = useState(false);
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const gesture = useRef<
      | { kind: 'pan'; startX: number; startY: number; orig: CanvasViewport }
      | { kind: 'pinch'; startDist: number; orig: CanvasViewport; midX: number; midY: number }
      | null
    >(null);

    // Keep the callback in a ref so a new inline handler never re-triggers fit/listeners.
    const onChangeRef = useRef(onViewportChange);
    onChangeRef.current = onViewportChange;
    // Until the viewer pans/zooms, keep the content fitted as the container resizes.
    const userMovedRef = useRef(false);
    const setViewport = useCallback((next: CanvasViewport, byUser = true) => {
      if (byUser) userMovedRef.current = true;
      viewportRef.current = next;
      setViewportState(next);
      onChangeRef.current?.(next);
    }, []);

    const size = () => {
      const el = containerRef.current;
      return { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0 };
    };

    const rectsRef = useRef(contentRects);
    rectsRef.current = contentRects;

    const fit = useCallback(() => {
      const { w, h } = size();
      userMovedRef.current = false;
      setViewport(fitViewport(boundsOf(rectsRef.current), w, h), false);
    }, [setViewport]);

    const zoomBy = useCallback(
      (factor: number) => {
        const { w, h } = size();
        setViewport(zoomAtPoint(viewportRef.current, w / 2, h / 2, factor));
      },
      [setViewport],
    );

    const resetZoom = useCallback(() => {
      const { w, h } = size();
      const vp = viewportRef.current;
      setViewport(zoomAtPoint(vp, w / 2, h / 2, 1 / vp.zoom));
    }, [setViewport]);

    useImperativeHandle(ref, () => ({ fit, zoomBy, resetZoom }), [fit, zoomBy, resetZoom]);

    // Fit once the container has a size (and again if content set changes identity length)
    const rectCount = contentRects.length;
    useLayoutEffect(() => {
      fit();
    }, [fit, rectCount]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => {
        if (!userMovedRef.current) fit();
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, [fit]);

    // Native non-passive wheel listener so ctrl+wheel / trackpad pinch never zooms the page.
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey && innerScrollWants(e.target, el, e.deltaY)) return;
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const vp = viewportRef.current;
        if (!e.ctrlKey && !e.metaKey && e.deltaMode === 0 && Math.abs(e.deltaY) < 4) {
          // tiny trackpad scroll deltas: pan instead of jittery zoom
          setViewport({ ...vp, x: vp.x - e.deltaX, y: vp.y - e.deltaY });
          return;
        }
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const factor = Math.exp(-Math.max(-60, Math.min(60, delta)) * (e.ctrlKey || e.metaKey ? 0.01 : 0.0025));
        setViewport(zoomAtPoint(vp, cx, cy, factor));
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [setViewport]);

    const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.button !== 1 && e.pointerType === 'mouse') return;
      const target = e.target as HTMLElement;
      if (target.closest('a,button,input,textarea,select,summary')) return;
      // Let users grab an inner card scrollbar with the mouse
      if (e.pointerType === 'mouse' && target.dataset.shareScroll === '1' && e.nativeEvent.offsetX > target.clientWidth) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pts = [...pointers.current.values()];
      if (pts.length >= 2) {
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        const rect = e.currentTarget.getBoundingClientRect();
        gesture.current = {
          kind: 'pinch',
          startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          orig: viewportRef.current,
          midX: (a.x + b.x) / 2 - rect.left,
          midY: (a.y + b.y) / 2 - rect.top,
        };
      } else {
        gesture.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, orig: viewportRef.current };
        setIsPanning(true);
      }
    };

    const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointers.current.has(e.pointerId)) return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = gesture.current;
      if (!g) return;
      if (g.kind === 'pan') {
        setViewport({ ...g.orig, x: g.orig.x + (e.clientX - g.startX), y: g.orig.y + (e.clientY - g.startY) });
      } else {
        const pts = [...pointers.current.values()];
        if (pts.length < 2) return;
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        const rect = e.currentTarget.getBoundingClientRect();
        const midX = (a.x + b.x) / 2 - rect.left;
        const midY = (a.y + b.y) / 2 - rect.top;
        const scaled = zoomAtPoint(g.orig, g.midX, g.midY, Math.hypot(a.x - b.x, a.y - b.y) / g.startDist);
        setViewport({ ...scaled, x: scaled.x + (midX - g.midX), y: scaled.y + (midY - g.midY) });
      }
    };

    const endPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointers.current.has(e.pointerId)) return;
      pointers.current.delete(e.pointerId);
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      const rest = [...pointers.current.entries()];
      if (rest.length === 1) {
        // pinch -> continue as a pan with the remaining finger
        const [, p] = rest[0]!;
        gesture.current = { kind: 'pan', startX: p.x, startY: p.y, orig: viewportRef.current };
      } else if (rest.length === 0) {
        gesture.current = null;
        setIsPanning(false);
      }
    };

    const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const vp = viewportRef.current;
      const step = 80;
      switch (e.key) {
        case '+':
        case '=':
          zoomBy(1.2);
          break;
        case '-':
        case '_':
          zoomBy(1 / 1.2);
          break;
        case '0':
          resetZoom();
          break;
        case 'f':
        case 'F':
          fit();
          break;
        case 'ArrowLeft':
          setViewport({ ...vp, x: vp.x + step });
          break;
        case 'ArrowRight':
          setViewport({ ...vp, x: vp.x - step });
          break;
        case 'ArrowUp':
          setViewport({ ...vp, y: vp.y + step });
          break;
        case 'ArrowDown':
          setViewport({ ...vp, y: vp.y - step });
          break;
        default:
          return;
      }
      e.preventDefault();
    };

    const grid = Math.max(12, 24 * viewport.zoom);

    return (
      <div
        ref={containerRef}
        data-testid="public-share-canvas"
        data-zoom={String(Math.round(viewport.zoom * 100) / 100)}
        role="region"
        aria-label="Shared Mind Space canvas (read-only). Drag to pan, scroll or pinch to zoom."
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onKeyDown={handleKeyDown}
        className="relative flex-1 overflow-hidden outline-none"
        style={{
          touchAction: 'none',
          cursor: isPanning ? 'grabbing' : 'grab',
          userSelect: isPanning ? 'none' : undefined,
          backgroundColor: 'var(--bg-canvas)',
          backgroundImage: 'radial-gradient(circle, rgba(148,163,184,0.18) 1px, transparent 1px)',
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${viewport.x}px ${viewport.y}px`,
        }}
      >
        <div
          data-testid="public-share-world"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            transformOrigin: '0 0',
          }}
        >
          {children}
        </div>
      </div>
    );
  },
);

/** Point where the segment from the rect's centre towards (tx, ty) leaves the rect. */
export function rectExitPoint(r: CanvasRect, tx: number, ty: number): { x: number; y: number } {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const sx = dx !== 0 ? r.width / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? r.height / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy, 1);
  return { x: cx + dx * s, y: cy + dy * s };
}
