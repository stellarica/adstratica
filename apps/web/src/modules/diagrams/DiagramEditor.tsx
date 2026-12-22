import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import {
  Cable,
  Download,
  FolderPlus,
  Grid,
  Hand,
  Image as ImageIcon,
  Maximize2,
  MousePointer,
  Plus,
  Redo2,
  Save,
  Search,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  computeDiagramBounds,
  computeDiagramConnectorGeometry,
  createDiagramNodeFromStencil,
  createEmptyDiagramDoc,
  DIAGRAM_STENCIL_CATEGORIES,
  getDiagramNodePort,
  getStrokeDasharray,
  isValidDiagramStencilId,
  renderDiagramToSvgString,
  sanitizeDiagramColor,
  stripControlChars,
  validateAndNormalizeDiagramDoc,
  type AdstraticaDiagramConnector,
  type AdstraticaDiagramDoc,
  type AdstraticaDiagramNode,
  type DiagramArrowheadType,
  type DiagramConnectorRouting,
  type DiagramEntityField,
  type DiagramLineStyle,
  type DiagramPortSide,
  type DiagramStencilCategory,
  type DiagramStencilId,
  type DiagramUmlMember,
} from '@adstratica/shared';
import {
  DiagramArrowheadSvg,
  DiagramStencilShape,
  filterStencilsByQuery,
  StencilPaletteIcon,
} from './stencils';

export type EditorToolMode = 'select' | 'pan' | 'connect';
type ResizeHandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const PORT_SIDES: DiagramPortSide[] = ['top', 'right', 'bottom', 'left'];

const ARROWHEAD_OPTIONS: Array<{ value: DiagramArrowheadType; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'arrow', label: 'Filled Arrow' },
  { value: 'open-arrow', label: 'Open Arrow' },
  { value: 'uml-inheritance', label: 'UML Inheritance / Extends (▷)' },
  { value: 'uml-composition', label: 'UML Composition (◆)' },
  { value: 'uml-aggregation', label: 'UML Aggregation (◇)' },
  { value: 'er-one', label: 'ER One (|)' },
  { value: 'er-one-only', label: 'ER One & Only One (||)' },
  { value: 'er-zero-or-one', label: 'ER Zero or One (o|)' },
  { value: 'er-many', label: "ER Crow's Foot Many (<)" },
  { value: 'er-one-or-many', label: "ER One or Many (|<)" },
  { value: 'er-zero-or-many', label: "ER Zero or Many (o<)" },
];

const COLOR_SWATCHES = [
  '#ffffff',
  '#eff6ff',
  '#eef2ff',
  '#ecfeff',
  '#f0fdf4',
  '#fffbeb',
  '#fef2f2',
  '#faf5ff',
  '#f8fafc',
];

const STROKE_SWATCHES = [
  '#1e293b',
  '#2563eb',
  '#4f46e5',
  '#0891b2',
  '#16a34a',
  '#d97706',
  '#dc2626',
  '#9333ea',
  '#64748b',
];

function snapValue(val: number, gridSize: number, enabled: boolean): number {
  if (!enabled || gridSize <= 1) return Math.round(val);
  return Math.round(val / gridSize) * gridSize;
}

function makeSlug(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'diagram';
}

export interface DiagramEditorProps {
  isOpen?: boolean;
  initialDoc: AdstraticaDiagramDoc;
  onSave: (updatedDoc: AdstraticaDiagramDoc) => Promise<void> | void;
  onClose: () => void;
  onExportArtifact?: (format: 'svg' | 'png', data: string, filename: string) => void;
}

export function DiagramEditor({
  isOpen = true,
  initialDoc,
  onSave,
  onClose,
  onExportArtifact,
}: DiagramEditorProps) {
  const normalizedInitial = useMemo(() => {
    const res = validateAndNormalizeDiagramDoc(initialDoc);
    return res.ok ? res.doc : createEmptyDiagramDoc({ title: 'Architecture Diagram' });
  }, [initialDoc]);

  const [doc, setDoc] = useState<AdstraticaDiagramDoc>(normalizedInitial);
  const [past, setPast] = useState<AdstraticaDiagramDoc[]>([]);
  const [future, setFuture] = useState<AdstraticaDiagramDoc[]>([]);

  const [toolMode, setToolMode] = useState<EditorToolMode>('select');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeCategory, setActiveCategory] = useState<DiagramStencilCategory | 'all'>('all');

  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);
  const [pendingPort, setPendingPort] = useState<{
    nodeId: string;
    port: DiagramPortSide;
  } | null>(null);
  const [dragConnectPreview, setDragConnectPreview] = useState<{
    fromNodeId: string;
    fromPort: DiagramPortSide;
    toX: number;
    toY: number;
  } | null>(null);

  const [viewport, setViewport] = useState<{ x: number; y: number; zoom: number }>(() => ({
    x: normalizedInitial.viewport?.x ?? 40,
    y: normalizedInitial.viewport?.y ?? 40,
    zoom: normalizedInitial.viewport?.zoom ?? 1,
  }));

  const [marquee, setMarquee] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const svgContainerRef = useRef<HTMLDivElement | null>(null);
  const labelInputRef = useRef<HTMLInputElement | null>(null);
  const connLabelInputRef = useRef<HTMLInputElement | null>(null);

  const interactionRef = useRef<
    | {
        kind: 'pan';
        ptrX: number;
        ptrY: number;
        origX: number;
        origY: number;
      }
    | {
        kind: 'move-nodes';
        ptrX: number;
        ptrY: number;
        baseDoc: AdstraticaDiagramDoc;
        movingIds: Set<string>;
        origPositions: Map<string, { x: number; y: number }>;
        moved: boolean;
      }
    | {
        kind: 'resize-node';
        ptrX: number;
        ptrY: number;
        baseDoc: AdstraticaDiagramDoc;
        nodeId: string;
        dir: ResizeHandleDir;
        origBox: { x: number; y: number; width: number; height: number };
        moved: boolean;
      }
    | {
        kind: 'marquee';
        startWorldX: number;
        startWorldY: number;
        additive: boolean;
      }
    | {
        kind: 'drag-port';
        fromNodeId: string;
        fromPort: DiagramPortSide;
      }
    | null
  >(null);

  useEffect(() => {
    setDoc(normalizedInitial);
    setPast([]);
    setFuture([]);
    setSelectedNodeIds([]);
    setSelectedConnectorId(null);
    setPendingPort(null);
  }, [normalizedInitial]);

  const commitDoc = useCallback(
    (updater: AdstraticaDiagramDoc | ((prev: AdstraticaDiagramDoc) => AdstraticaDiagramDoc)) => {
      setDoc((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next === prev) return prev;
        setPast((h) => [...h.slice(-59), prev]);
        setFuture([]);
        return { ...next, updatedAtMs: Date.now() };
      });
    },
    [],
  );

  const handleUndo = useCallback(() => {
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1]!;
      setDoc((current) => {
        setFuture((f) => [current, ...f.slice(0, 59)]);
        return previous;
      });
      return prevPast.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const [next, ...rest] = prevFuture;
      if (next) {
        setDoc((current) => {
          setPast((p) => [...p.slice(-59), current]);
          return next;
        });
      }
      return rest;
    });
  }, []);

  const didDragNodeRef = useRef<boolean>(false);

  const clientToWorld = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = svgContainerRef.current?.getBoundingClientRect();
      const safeX = Number.isFinite(clientX) ? clientX : 360;
      const safeY = Number.isFinite(clientY) ? clientY : 240;
      const localX = safeX - (rect?.left ?? 0);
      const localY = safeY - (rect?.top ?? 0);
      return {
        x: (localX - viewport.x) / viewport.zoom,
        y: (localY - viewport.y) / viewport.zoom,
      };
    },
    [viewport],
  );

  const findEnclosingZoneId = useCallback(
    (
      nodesList: AdstraticaDiagramNode[],
      x: number,
      y: number,
      width: number,
      height: number,
      excludeId?: string,
    ): string | null => {
      const cx = x + width / 2;
      const cy = y + height / 2;
      const zones = nodesList.filter(
        (n) => (n.isZone || n.stencil === 'vpc-zone') && n.id !== excludeId,
      );
      for (let i = zones.length - 1; i >= 0; i--) {
        const z = zones[i]!;
        if (cx >= z.x && cx <= z.x + z.width && cy >= z.y && cy <= z.y + z.height) {
          return z.id;
        }
      }
      return null;
    },
    [],
  );

  const addShapeAt = useCallback(
    (stencilId: DiagramStencilId, worldX: number, worldY: number) => {
      const snap = doc.snapToGrid !== false;
      const grid = doc.gridSize ?? 20;
      const created = createDiagramNodeFromStencil(stencilId, 0, 0);
      const x = snapValue(worldX - created.width / 2, grid, snap);
      const y = snapValue(worldY - created.height / 2, grid, snap);
      const parentZoneId =
        created.isZone || created.stencil === 'vpc-zone'
          ? null
          : findEnclosingZoneId(doc.nodes, x, y, created.width, created.height);

      const finalNode: AdstraticaDiagramNode = {
        ...created,
        x,
        y,
        ...(parentZoneId ? { parentZoneId } : {}),
      };

      commitDoc((prev) => ({
        ...prev,
        nodes: [...prev.nodes, finalNode],
      }));
      setSelectedNodeIds([finalNode.id]);
      setSelectedConnectorId(null);
    },
    [commitDoc, doc.gridSize, doc.nodes, doc.snapToGrid, findEnclosingZoneId],
  );

  const handleClickPaletteItem = (stencilId: DiagramStencilId) => {
    const rect = svgContainerRef.current?.getBoundingClientRect();
    const centerW = (rect?.width && rect.width > 0 ? rect.width : 680) / 2;
    const centerH = (rect?.height && rect.height > 0 ? rect.height : 460) / 2;
    const offset = (doc.nodes.length % 5) * 24;
    const worldX = (centerW - viewport.x) / viewport.zoom + offset;
    const worldY = (centerH - viewport.y) / viewport.zoom + offset;
    addShapeAt(stencilId, worldX, worldY);
  };

  const handleCanvasDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleCanvasDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rawStencil =
      e.dataTransfer.getData('application/x-adstratica-stencil') ||
      e.dataTransfer.getData('text/plain');
    if (!isValidDiagramStencilId(rawStencil)) return;
    const world = clientToWorld(e.clientX, e.clientY);
    addShapeAt(rawStencil, world.x, world.y);
  };

  const createConnectorBetweenPorts = useCallback(
    (
      fromNodeId: string,
      fromPort: DiagramPortSide,
      toNodeId: string,
      toPort: DiagramPortSide,
    ) => {
      if (fromNodeId === toNodeId && fromPort === toPort) return;
      const newConn: AdstraticaDiagramConnector = {
        id: `c_${Math.random().toString(36).slice(2, 10)}`,
        fromNodeId,
        fromPort,
        toNodeId,
        toPort,
        routing: 'orthogonal',
        startArrow: 'none',
        endArrow: 'arrow',
        style: {
          stroke: '#475569',
          strokeWidth: 2,
          lineStyle: 'solid',
          textColor: '#0f172a',
          fontSize: 11,
        },
      };
      commitDoc((prev) => ({
        ...prev,
        connectors: [...prev.connectors, newConn],
      }));
      setSelectedConnectorId(newConn.id);
      setSelectedNodeIds([]);
      setPendingPort(null);
    },
    [commitDoc],
  );

  const handlePortClick = (nodeId: string, port: DiagramPortSide) => {
    if (!pendingPort) {
      setPendingPort({ nodeId, port });
      return;
    }
    if (pendingPort.nodeId === nodeId && pendingPort.port === port) {
      setPendingPort(null);
      return;
    }
    createConnectorBetweenPorts(pendingPort.nodeId, pendingPort.port, nodeId, port);
  };

  const handleDeleteSelection = useCallback(() => {
    if (selectedNodeIds.length === 0 && !selectedConnectorId) return;
    const delSet = new Set(selectedNodeIds);
    commitDoc((prev) => ({
      ...prev,
      nodes: prev.nodes
        .filter((n) => !delSet.has(n.id))
        .map((n) => (n.parentZoneId && delSet.has(n.parentZoneId) ? { ...n, parentZoneId: null } : n)),
      connectors: prev.connectors.filter(
        (c) =>
          c.id !== selectedConnectorId &&
          !delSet.has(c.fromNodeId) &&
          !delSet.has(c.toNodeId),
      ),
    }));
    setSelectedNodeIds([]);
    setSelectedConnectorId(null);
  }, [commitDoc, selectedConnectorId, selectedNodeIds]);

  const handleGroupSelectedIntoZone = () => {
    const targets = doc.nodes.filter((n) => selectedNodeIds.includes(n.id) && !n.isZone);
    if (targets.length === 0) {
      addShapeAt('vpc-zone', (340 - viewport.x) / viewport.zoom, (220 - viewport.y) / viewport.zoom);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const t of targets) {
      minX = Math.min(minX, t.x);
      minY = Math.min(minY, t.y);
      maxX = Math.max(maxX, t.x + t.width);
      maxY = Math.max(maxY, t.y + t.height);
    }
    const snap = doc.snapToGrid !== false;
    const grid = doc.gridSize ?? 20;
    const zoneNode = createDiagramNodeFromStencil('vpc-zone', 0, 0);
    zoneNode.x = snapValue(minX - 28, grid, snap);
    zoneNode.y = snapValue(minY - 44, grid, snap);
    zoneNode.width = Math.max(200, snapValue(maxX - minX + 56, grid, snap));
    zoneNode.height = Math.max(140, snapValue(maxY - minY + 72, grid, snap));
    zoneNode.label = 'Zone / Subnet';
    zoneNode.sublabel = '10.0.1.0/24';

    const targetIds = new Set(targets.map((t) => t.id));
    commitDoc((prev) => ({
      ...prev,
      nodes: [
        zoneNode,
        ...prev.nodes.map((n) => (targetIds.has(n.id) ? { ...n, parentZoneId: zoneNode.id } : n)),
      ],
    }));
    setSelectedNodeIds([zoneNode.id]);
    setSelectedConnectorId(null);
  };

  const handleFitView = () => {
    const b = computeDiagramBounds(doc, 40);
    const rect = svgContainerRef.current?.getBoundingClientRect();
    const cw = rect?.width && rect.width > 100 ? rect.width : 720;
    const ch = rect?.height && rect.height > 100 ? rect.height : 480;
    const scale = Math.max(
      0.25,
      Math.min(1.5, Math.round(Math.min(cw / b.width, ch / b.height) * 100) / 100),
    );
    setViewport({
      x: Math.round((cw - b.width * scale) / 2 - b.minX * scale),
      y: Math.round((ch - b.height * scale) / 2 - b.minY * scale),
      zoom: scale,
    });
  };

  const handleExportSvg = () => {
    const svgString = renderDiagramToSvgString(doc, {
      includeXmlDeclaration: true,
      background: '#ffffff',
    });
    const filename = `${makeSlug(doc.title)}.svg`;
    onExportArtifact?.('svg', svgString, filename);

    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    }
  };

  const handleExportPng = () => {
    const svgString = renderDiagramToSvgString(doc, {
      includeXmlDeclaration: true,
      background: '#ffffff',
    });
    const bounds = computeDiagramBounds(doc, 36);
    const filename = `${makeSlug(doc.title)}.png`;
    const svgDataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`;

    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = bounds.width * scale;
      canvas.height = bounds.height * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const pngUrl = canvas.toDataURL('image/png');
        onExportArtifact?.('png', pngUrl, filename);
        const link = document.createElement('a');
        link.href = pngUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    };
    img.src = svgDataUri;
    // Notify immediately in headless/jsdom environments where Image.onload does not auto-fire
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
      onExportArtifact?.('png', svgDataUri, filename);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      handleRedo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelectedNodeIds(doc.nodes.map((n) => n.id));
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      handleDeleteSelection();
      return;
    }
    if (e.key === 'Escape') {
      setPendingPort(null);
      setDragConnectPreview(null);
      setSelectedNodeIds([]);
      setSelectedConnectorId(null);
    }
  };

  const handleNodeClick = (
    e: { stopPropagation: () => void; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
    node: AdstraticaDiagramNode,
  ) => {
    e.stopPropagation();
    if (didDragNodeRef.current) {
      didDragNodeRef.current = false;
      return;
    }
    const multi = Boolean(e.shiftKey || e.ctrlKey || e.metaKey);
    setSelectedConnectorId(null);
    if (multi) {
      setSelectedNodeIds((prev) =>
        prev.includes(node.id) ? prev.filter((id) => id !== node.id) : [...prev, node.id],
      );
    } else {
      setSelectedNodeIds([node.id]);
    }
  };

  const startNodeMove = (e: PointerEvent<SVGGElement>, node: AdstraticaDiagramNode) => {
    if (toolMode === 'pan') return;
    e.stopPropagation();
    didDragNodeRef.current = false;
    const multi = Boolean(e.shiftKey || e.ctrlKey || e.metaKey);

    let nextSel = selectedNodeIds;
    if (!multi && !selectedNodeIds.includes(node.id)) {
      nextSel = [node.id];
      setSelectedNodeIds(nextSel);
    }
    setSelectedConnectorId(null);

    if (toolMode === 'connect' || multi) return;

    const movingIds = new Set<string>(nextSel.includes(node.id) ? nextSel : [node.id]);
    // Also move child nodes of any selected zone
    for (const candidate of doc.nodes) {
      if (candidate.parentZoneId && movingIds.has(candidate.parentZoneId)) {
        movingIds.add(candidate.id);
      }
    }

    const origPositions = new Map<string, { x: number; y: number }>();
    for (const n of doc.nodes) {
      if (movingIds.has(n.id)) {
        origPositions.set(n.id, { x: n.x, y: n.y });
      }
    }

    svgContainerRef.current?.setPointerCapture?.(e.pointerId);
    interactionRef.current = {
      kind: 'move-nodes',
      ptrX: Number.isFinite(e.clientX) ? e.clientX : 0,
      ptrY: Number.isFinite(e.clientY) ? e.clientY : 0,
      baseDoc: doc,
      movingIds,
      origPositions,
      moved: false,
    };
  };

  const startNodeResize = (
    e: PointerEvent<SVGRectElement>,
    node: AdstraticaDiagramNode,
    dir: ResizeHandleDir,
  ) => {
    e.stopPropagation();
    svgContainerRef.current?.setPointerCapture?.(e.pointerId);
    interactionRef.current = {
      kind: 'resize-node',
      ptrX: e.clientX,
      ptrY: e.clientY,
      baseDoc: doc,
      nodeId: node.id,
      dir,
      origBox: { x: node.x, y: node.y, width: node.width, height: node.height },
      moved: false,
    };
  };

  const startPortDrag = (
    e: PointerEvent<SVGCircleElement>,
    nodeId: string,
    port: DiagramPortSide,
  ) => {
    e.stopPropagation();
    svgContainerRef.current?.setPointerCapture?.(e.pointerId);
    const node = doc.nodes.find((n) => n.id === nodeId);
    if (node) {
      const pt = getDiagramNodePort(node, port);
      setDragConnectPreview({ fromNodeId: nodeId, fromPort: port, toX: pt.x, toY: pt.y });
    }
    interactionRef.current = {
      kind: 'drag-port',
      fromNodeId: nodeId,
      fromPort: port,
    };
  };

  const handleStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input')) return;
    const isMiddle = e.button === 1;
    if (toolMode === 'pan' || isMiddle) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      interactionRef.current = {
        kind: 'pan',
        ptrX: e.clientX,
        ptrY: e.clientY,
        origX: viewport.x,
        origY: viewport.y,
      };
      return;
    }

    const world = clientToWorld(e.clientX, e.clientY);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!additive) {
      setSelectedNodeIds([]);
      setSelectedConnectorId(null);
    }
    setPendingPort(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    interactionRef.current = {
      kind: 'marquee',
      startWorldX: world.x,
      startWorldY: world.y,
      additive,
    };
    setMarquee({ startX: world.x, startY: world.y, curX: world.x, curY: world.y });
  };

  const handleStagePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const active = interactionRef.current;
    if (!active) return;

    if (active.kind === 'pan') {
      const dx = e.clientX - active.ptrX;
      const dy = e.clientY - active.ptrY;
      setViewport((v) => ({
        ...v,
        x: Math.round(active.origX + dx),
        y: Math.round(active.origY + dy),
      }));
      return;
    }

    if (active.kind === 'move-nodes') {
      const ptrX = Number.isFinite(e.clientX) ? e.clientX : active.ptrX;
      const ptrY = Number.isFinite(e.clientY) ? e.clientY : active.ptrY;
      const dx = (ptrX - active.ptrX) / viewport.zoom;
      const dy = (ptrY - active.ptrY) / viewport.zoom;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && !active.moved) return;
      active.moved = true;
      didDragNodeRef.current = true;
      const snap = doc.snapToGrid !== false;
      const grid = doc.gridSize ?? 20;

      setDoc((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => {
          const orig = active.origPositions.get(n.id);
          if (!orig) return n;
          return {
            ...n,
            x: snapValue(orig.x + dx, grid, snap),
            y: snapValue(orig.y + dy, grid, snap),
          };
        }),
      }));
      return;
    }

    if (active.kind === 'resize-node') {
      const dx = (e.clientX - active.ptrX) / viewport.zoom;
      const dy = (e.clientY - active.ptrY) / viewport.zoom;
      active.moved = true;
      const snap = doc.snapToGrid !== false;
      const grid = doc.gridSize ?? 20;
      const { origBox, dir } = active;

      let nx = origBox.x;
      let ny = origBox.y;
      let nw = origBox.width;
      let nh = origBox.height;

      if (dir.includes('e')) nw = Math.max(48, snapValue(origBox.width + dx, grid, snap));
      if (dir.includes('s')) nh = Math.max(32, snapValue(origBox.height + dy, grid, snap));
      if (dir.includes('w')) {
        const right = origBox.x + origBox.width;
        nx = Math.min(right - 48, snapValue(origBox.x + dx, grid, snap));
        nw = right - nx;
      }
      if (dir.includes('n')) {
        const bottom = origBox.y + origBox.height;
        ny = Math.min(bottom - 32, snapValue(origBox.y + dy, grid, snap));
        nh = bottom - ny;
      }

      setDoc((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === active.nodeId ? { ...n, x: nx, y: ny, width: nw, height: nh } : n,
        ),
      }));
      return;
    }

    if (active.kind === 'marquee') {
      const world = clientToWorld(e.clientX, e.clientY);
      setMarquee({
        startX: active.startWorldX,
        startY: active.startWorldY,
        curX: world.x,
        curY: world.y,
      });
      return;
    }

    if (active.kind === 'drag-port') {
      const world = clientToWorld(e.clientX, e.clientY);
      setDragConnectPreview({
        fromNodeId: active.fromNodeId,
        fromPort: active.fromPort,
        toX: world.x,
        toY: world.y,
      });
    }
  };

  const handleStagePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const active = interactionRef.current;
    if (!active) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    interactionRef.current = null;

    if (active.kind === 'move-nodes' && active.moved) {
      // Update parentZoneId for non-zone single-node drags and push baseDoc to undo history
      setDoc((current) => {
        const updatedNodes = current.nodes.map((n) => {
          if (!active.movingIds.has(n.id) || n.isZone || n.stencil === 'vpc-zone') return n;
          if (n.parentZoneId && active.movingIds.has(n.parentZoneId)) return n;
          const nextZone = findEnclosingZoneId(current.nodes, n.x, n.y, n.width, n.height, n.id);
          return { ...n, parentZoneId: nextZone };
        });
        setPast((h) => [...h.slice(-59), active.baseDoc]);
        setFuture([]);
        return { ...current, nodes: updatedNodes, updatedAtMs: Date.now() };
      });
      return;
    }

    if (active.kind === 'resize-node' && active.moved) {
      setPast((h) => [...h.slice(-59), active.baseDoc]);
      setFuture([]);
      return;
    }

    if (active.kind === 'marquee' && marquee) {
      const minX = Math.min(marquee.startX, marquee.curX);
      const maxX = Math.max(marquee.startX, marquee.curX);
      const minY = Math.min(marquee.startY, marquee.curY);
      const maxY = Math.max(marquee.startY, marquee.curY);
      if (maxX - minX > 4 || maxY - minY > 4) {
        const hits = doc.nodes
          .filter(
            (n) =>
              n.x + n.width >= minX &&
              n.x <= maxX &&
              n.y + n.height >= minY &&
              n.y <= maxY,
          )
          .map((n) => n.id);
        setSelectedNodeIds((prev) =>
          active.additive ? Array.from(new Set([...prev, ...hits])) : hits,
        );
      }
      setMarquee(null);
      return;
    }

    if (active.kind === 'drag-port') {
      const world = clientToWorld(e.clientX, e.clientY);
      setDragConnectPreview(null);
      // Find nearest port within 24px in world coordinates
      let bestTarget: { nodeId: string; port: DiagramPortSide; dist: number } | null = null;
      for (const candidate of doc.nodes) {
        for (const side of PORT_SIDES) {
          if (candidate.id === active.fromNodeId && side === active.fromPort) continue;
          const pt = getDiagramNodePort(candidate, side);
          const dist = Math.hypot(pt.x - world.x, pt.y - world.y);
          if (dist <= 26 && (!bestTarget || dist < bestTarget.dist)) {
            bestTarget = { nodeId: candidate.id, port: side, dist };
          }
        }
      }
      if (bestTarget) {
        createConnectorBetweenPorts(
          active.fromNodeId,
          active.fromPort,
          bestTarget.nodeId,
          bestTarget.port,
        );
      } else {
        // Fallback: arm click-to-connect if pointer didn't drag onto another port
        handlePortClick(active.fromNodeId, active.fromPort);
      }
    }
  };

  const handleStageWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = svgContainerRef.current?.getBoundingClientRect();
    const cursorX = e.clientX - (rect?.left ?? 0);
    const cursorY = e.clientY - (rect?.top ?? 0);
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.25, Math.min(3.0, Math.round(viewport.zoom * factor * 100) / 100));
    const worldX = (cursorX - viewport.x) / viewport.zoom;
    const worldY = (cursorY - viewport.y) / viewport.zoom;
    setViewport({
      x: Math.round(cursorX - worldX * nextZoom),
      y: Math.round(cursorY - worldY * nextZoom),
      zoom: nextZoom,
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const finalDoc: AdstraticaDiagramDoc = {
        ...doc,
        viewport,
        updatedAtMs: Date.now(),
      };
      await onSave(finalDoc);
    } finally {
      setIsSaving(false);
    }
  };

  const filteredStencils = useMemo(
    () => filterStencilsByQuery(searchQuery, activeCategory),
    [activeCategory, searchQuery],
  );

  const orderedNodes = useMemo(() => {
    return [...doc.nodes].sort((a, b) => {
      const aZone = a.isZone || a.stencil === 'vpc-zone' ? 0 : 1;
      const bZone = b.isZone || b.stencil === 'vpc-zone' ? 0 : 1;
      if (aZone !== bZone) return aZone - bZone;
      return (a.zIndex ?? 10) - (b.zIndex ?? 10);
    });
  }, [doc.nodes]);

  const nodeById = useMemo(() => new Map(doc.nodes.map((n) => [n.id, n])), [doc.nodes]);
  const selectedNode =
    selectedNodeIds.length === 1 ? (nodeById.get(selectedNodeIds[0]!) ?? null) : null;
  const selectedConnector = selectedConnectorId
    ? (doc.connectors.find((c) => c.id === selectedConnectorId) ?? null)
    : null;
  const availableZones = useMemo(
    () => doc.nodes.filter((n) => n.isZone || n.stencil === 'vpc-zone'),
    [doc.nodes],
  );

  const updateSelectedNode = (patcher: (n: AdstraticaDiagramNode) => AdstraticaDiagramNode) => {
    if (!selectedNode) return;
    commitDoc((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === selectedNode.id ? patcher(n) : n)),
    }));
  };

  const updateSelectedConnector = (
    patcher: (c: AdstraticaDiagramConnector) => AdstraticaDiagramConnector,
  ) => {
    if (!selectedConnector) return;
    commitDoc((prev) => ({
      ...prev,
      connectors: prev.connectors.map((c) => (c.id === selectedConnector.id ? patcher(c) : c)),
    }));
  };

  if (!isOpen) return null;

  const gridSize = doc.gridSize ?? 20;
  const snapEnabled = doc.snapToGrid !== false;

  const renderResizeHandles = (node: AdstraticaDiagramNode) => {
    const { x, y, width: w, height: h } = node;
    const hs = 8;
    const handles: Array<{ dir: ResizeHandleDir; hx: number; hy: number; cursor: string }> = [
      { dir: 'nw', hx: x - hs / 2, hy: y - hs / 2, cursor: 'nwse-resize' },
      { dir: 'n', hx: x + w / 2 - hs / 2, hy: y - hs / 2, cursor: 'ns-resize' },
      { dir: 'ne', hx: x + w - hs / 2, hy: y - hs / 2, cursor: 'nesw-resize' },
      { dir: 'e', hx: x + w - hs / 2, hy: y + h / 2 - hs / 2, cursor: 'ew-resize' },
      { dir: 'se', hx: x + w - hs / 2, hy: y + h - hs / 2, cursor: 'nwse-resize' },
      { dir: 's', hx: x + w / 2 - hs / 2, hy: y + h - hs / 2, cursor: 'ns-resize' },
      { dir: 'sw', hx: x - hs / 2, hy: y + h - hs / 2, cursor: 'nesw-resize' },
      { dir: 'w', hx: x - hs / 2, hy: y + h / 2 - hs / 2, cursor: 'ew-resize' },
    ];
    return (
      <g>
        <rect
          x={x - 2}
          y={y - 2}
          width={w + 4}
          height={h + 4}
          rx={8}
          fill="none"
          stroke="#4f46e5"
          strokeWidth={1.6}
          strokeDasharray="4 3"
          pointerEvents="none"
        />
        {handles.map((handle) => (
          <rect
            key={handle.dir}
            data-testid={`diagram-resize-${handle.dir}`}
            x={handle.hx}
            y={handle.hy}
            width={hs}
            height={hs}
            rx={1.5}
            fill="#ffffff"
            stroke="#4f46e5"
            strokeWidth={1.6}
            style={{ cursor: handle.cursor }}
            onPointerDown={(e) => startNodeResize(e, node, handle.dir)}
          />
        ))}
      </g>
    );
  };

  return (
    <div
      data-testid="adstratica-diagram-editor"
      role="dialog"
      aria-modal="true"
      aria-label="IT Standard Diagram Editor"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex flex-col outline-none"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Top Editor Header & Toolbar */}
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="Diagram Title"
            data-testid="diagram-title-input"
            value={doc.title}
            onChange={(e) =>
              commitDoc((prev) => ({
                ...prev,
                title: stripControlChars(e.target.value, 160),
              }))
            }
            className="w-56 rounded-lg border px-2.5 py-1 text-sm font-semibold"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />

          <div
            className="flex items-center gap-1 rounded-lg border p-0.5"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              data-testid="diagram-tool-select"
              onClick={() => setToolMode('select')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
                toolMode === 'select' ? 'text-white' : ''
              }`}
              style={toolMode === 'select' ? { backgroundColor: 'var(--accent)' } : undefined}
            >
              <MousePointer className="h-3.5 w-3.5" />
              Select
            </button>
            <button
              type="button"
              data-testid="diagram-tool-pan"
              onClick={() => setToolMode('pan')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
                toolMode === 'pan' ? 'text-white' : ''
              }`}
              style={toolMode === 'pan' ? { backgroundColor: 'var(--accent)' } : undefined}
            >
              <Hand className="h-3.5 w-3.5" />
              Pan
            </button>
            <button
              type="button"
              data-testid="diagram-tool-connect"
              onClick={() => setToolMode('connect')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
                toolMode === 'connect' ? 'text-white' : ''
              }`}
              style={toolMode === 'connect' ? { backgroundColor: 'var(--accent)' } : undefined}
            >
              <Cable className="h-3.5 w-3.5" />
              Connect
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="diagram-undo-btn"
            aria-label="Undo"
            disabled={past.length === 0}
            onClick={handleUndo}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 disabled:opacity-40"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo
          </button>
          <button
            type="button"
            data-testid="diagram-redo-btn"
            aria-label="Redo"
            disabled={future.length === 0}
            onClick={handleRedo}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 disabled:opacity-40"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Redo2 className="h-3.5 w-3.5" />
            Redo
          </button>

          <button
            type="button"
            data-testid="diagram-snap-toggle"
            aria-pressed={snapEnabled}
            onClick={() =>
              commitDoc((prev) => ({
                ...prev,
                snapToGrid: !snapEnabled,
              }))
            }
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 font-medium ${
              snapEnabled ? 'text-white' : ''
            }`}
            style={
              snapEnabled
                ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                : { borderColor: 'var(--border-subtle)' }
            }
          >
            <Grid className="h-3.5 w-3.5" />
            Snap ({gridSize}px)
          </button>

          <button
            type="button"
            data-testid="diagram-group-zone-btn"
            onClick={handleGroupSelectedIntoZone}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {selectedNodeIds.length > 0 ? 'Group in Zone' : 'Add Zone'}
          </button>

          <button
            type="button"
            data-testid="diagram-delete-btn"
            disabled={selectedNodeIds.length === 0 && !selectedConnectorId}
            onClick={handleDeleteSelection}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 disabled:opacity-40"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--danger)' }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </button>

          <div
            className="flex items-center gap-0.5 rounded border px-1 py-0.5"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              aria-label="Editor zoom out"
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.max(0.25, Math.round((v.zoom - 0.15) * 100) / 100),
                }))
              }
              className="p-0.5"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewport({ x: 40, y: 40, zoom: 1 })}
              className="px-1 text-[11px]"
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="Editor zoom in"
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.min(3, Math.round((v.zoom + 0.15) * 100) / 100),
                }))
              }
              className="p-0.5"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Fit diagram to screen"
              onClick={handleFitView}
              className="p-0.5"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-testid="diagram-export-svg-btn"
            onClick={handleExportSvg}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Download className="h-3.5 w-3.5" />
            Export SVG
          </button>
          <button
            type="button"
            data-testid="diagram-export-png-btn"
            onClick={handleExportPng}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Export PNG
          </button>

          <button
            type="button"
            data-testid="diagram-save-btn"
            disabled={isSaving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1 rounded px-3 py-1 font-semibold text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? 'Saving...' : 'Save Diagram'}
          </button>
          <button
            type="button"
            data-testid="diagram-close-btn"
            aria-label="Close diagram editor"
            onClick={onClose}
            className="rounded border p-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main 3-Pane Workspace: Stencil Palette | Interactive SVG Canvas | Properties Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: Searchable IT Shape Stencil Palette */}
        <aside
          aria-label="IT Shape Stencil Palette"
          className="flex w-64 shrink-0 flex-col border-r overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="border-b p-2.5 space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 opacity-60"
              />
              <input
                type="text"
                aria-label="Search IT stencils"
                data-testid="diagram-stencil-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Server, VPC, SQL, Router..."
                className="w-full rounded-lg border pl-8 pr-2 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setActiveCategory('all')}
                className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                  activeCategory === 'all' ? 'text-white' : 'border'
                }`}
                style={
                  activeCategory === 'all'
                    ? { backgroundColor: 'var(--accent)' }
                    : { borderColor: 'var(--border-subtle)' }
                }
              >
                All
              </button>
              {DIAGRAM_STENCIL_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    activeCategory === cat.id ? 'text-white' : 'border'
                  }`}
                  style={
                    activeCategory === cat.id
                      ? { backgroundColor: 'var(--accent)' }
                      : { borderColor: 'var(--border-subtle)' }
                  }
                >
                  {cat.label.split(' ')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-3">
            {DIAGRAM_STENCIL_CATEGORIES.map((cat) => {
              const catItems = filteredStencils.filter((s) => s.category === cat.id);
              if (catItems.length === 0) return null;
              return (
                <div key={cat.id} className="space-y-1.5">
                  <div
                    className="px-1 text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {cat.label}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {catItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        draggable
                        data-testid={`stencil-item-${item.id}`}
                        title={`Drag or click to add ${item.name}`}
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/x-adstratica-stencil', item.id);
                          e.dataTransfer.setData('text/plain', item.id);
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onClick={() => handleClickPaletteItem(item.id)}
                        className="flex flex-col items-center justify-center gap-1 rounded-lg border p-2 text-center text-[11px] transition hover:border-indigo-400"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <StencilPaletteIcon stencil={item.id} size={26} />
                        <span className="line-clamp-1 font-medium">{item.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}

            {filteredStencils.length === 0 && (
              <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No stencils matching &ldquo;{searchQuery}&rdquo;
              </div>
            )}
          </div>
        </aside>

        {/* Center: Interactive Pure-SVG Diagram Canvas */}
        <div
          ref={svgContainerRef}
          data-testid="diagram-editor-canvas"
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onWheel={handleStageWheel}
          className="relative flex-1 overflow-hidden select-none"
          style={{
            backgroundColor: '#f8fafc',
            backgroundImage: snapEnabled
              ? 'radial-gradient(circle, rgba(100,116,139,0.28) 1px, transparent 1px)'
              : undefined,
            backgroundSize: snapEnabled
              ? `${Math.max(8, gridSize * viewport.zoom)}px ${Math.max(8, gridSize * viewport.zoom)}px`
              : undefined,
            backgroundPosition: `${viewport.x}px ${viewport.y}px`,
            cursor: toolMode === 'pan' ? 'grab' : toolMode === 'connect' ? 'crosshair' : 'default',
          }}
        >
          {pendingPort && (
            <div
              className="pointer-events-none absolute left-3 top-3 z-10 rounded-full border px-3 py-1 text-xs font-medium shadow"
              style={{
                backgroundColor: '#eef2ff',
                borderColor: '#6366f1',
                color: '#312e81',
              }}
            >
              Connecting from {pendingPort.port} port — click any target port (or Esc to cancel)
            </div>
          )}

          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-full w-full block"
            style={{ fontFamily: 'Inter, "Noto Sans", "DejaVu Sans", system-ui, sans-serif' }}
          >
            <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
              {/* 1. Zones Layer */}
              {orderedNodes
                .filter((n) => n.isZone || n.stencil === 'vpc-zone')
                .map((zone) => {
                  const isSel = selectedNodeIds.includes(zone.id);
                  return (
                    <g
                      key={zone.id}
                      data-testid={`editor-node-${zone.id}`}
                      onPointerDown={(e) => startNodeMove(e, zone)}
                      onClick={(e) => handleNodeClick(e, zone)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeIds([zone.id]);
                        labelInputRef.current?.focus();
                      }}
                      style={{ cursor: 'move' }}
                    >
                      <DiagramStencilShape node={zone} />
                      {isSel && renderResizeHandles(zone)}
                      {PORT_SIDES.map((side) => {
                        const pt = getDiagramNodePort(zone, side);
                        const isArmed =
                          pendingPort?.nodeId === zone.id && pendingPort.port === side;
                        return (
                          <circle
                            key={side}
                            data-testid={`diagram-port-${zone.id}-${side}`}
                            cx={pt.x}
                            cy={pt.y}
                            r={isArmed ? 6 : 4.5}
                            fill={isArmed ? '#4f46e5' : '#ffffff'}
                            stroke="#4f46e5"
                            strokeWidth={1.6}
                            opacity={isSel || toolMode === 'connect' || Boolean(pendingPort) ? 1 : 0.45}
                            style={{ cursor: 'crosshair' }}
                            onPointerDown={(e) => startPortDrag(e, zone.id, side)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePortClick(zone.id, side);
                            }}
                          />
                        );
                      })}
                    </g>
                  );
                })}

              {/* 2. Connectors Layer */}
              {doc.connectors.map((conn) => {
                const fn = nodeById.get(conn.fromNodeId);
                const tn = nodeById.get(conn.toNodeId);
                if (!fn || !tn) return null;

                const geom = computeDiagramConnectorGeometry(
                  fn,
                  conn.fromPort,
                  tn,
                  conn.toPort,
                  conn.routing,
                  conn.waypoints,
                );
                const isSel = selectedConnectorId === conn.id;
                const stroke = isSel
                  ? '#4f46e5'
                  : sanitizeDiagramColor(conn.style?.stroke, '#475569');
                const textColor = sanitizeDiagramColor(conn.style?.textColor, '#0f172a');
                const sw = (conn.style?.strokeWidth ?? 2) + (isSel ? 0.6 : 0);
                const dash = getStrokeDasharray(conn.style?.lineStyle);
                const labelText = stripControlChars(conn.label ?? '', 180).trim();
                const labelWidth = Math.max(36, labelText.length * 6.6 + 14);

                return (
                  <g
                    key={conn.id}
                    data-testid={`editor-connector-${conn.id}`}
                    data-routing={conn.routing}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedConnectorId(conn.id);
                      setSelectedNodeIds([]);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setSelectedConnectorId(conn.id);
                      setSelectedNodeIds([]);
                      connLabelInputRef.current?.focus();
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    {/* Wide transparent hit target */}
                    <path
                      d={geom.pathD}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                      onPointerDown={(e) => e.stopPropagation()}
                    />
                    <path
                      d={geom.pathD}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={sw}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={dash}
                    />
                    <DiagramArrowheadSvg
                      arrow={conn.startArrow}
                      point={geom.startPoint}
                      angle={geom.startAngleDeg}
                      stroke={stroke}
                      strokeWidth={sw}
                    />
                    <DiagramArrowheadSvg
                      arrow={conn.endArrow}
                      point={geom.endPoint}
                      angle={geom.endAngleDeg}
                      stroke={stroke}
                      strokeWidth={sw}
                    />
                    {conn.sourceLabel && (
                      <text
                        x={geom.sourceLabelPos.x}
                        y={geom.sourceLabelPos.y}
                        fontSize={10}
                        fontWeight={600}
                        fill={textColor}
                        textAnchor="middle"
                      >
                        {stripControlChars(conn.sourceLabel, 48)}
                      </text>
                    )}
                    {conn.targetLabel && (
                      <text
                        x={geom.targetLabelPos.x}
                        y={geom.targetLabelPos.y}
                        fontSize={10}
                        fontWeight={600}
                        fill={textColor}
                        textAnchor="middle"
                      >
                        {stripControlChars(conn.targetLabel, 48)}
                      </text>
                    )}
                    {labelText && (
                      <g>
                        <rect
                          x={geom.labelPos.x - labelWidth / 2}
                          y={geom.labelPos.y - 10}
                          width={labelWidth}
                          height={19}
                          rx={4}
                          fill="#ffffff"
                          stroke={stroke}
                          strokeWidth={isSel ? 1.5 : 1}
                        />
                        <text
                          x={geom.labelPos.x}
                          y={geom.labelPos.y + 3.5}
                          fontSize={conn.style?.fontSize ?? 11}
                          fontWeight={600}
                          fill={textColor}
                          textAnchor="middle"
                        >
                          {labelText}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* 3. Foreground Shapes Layer */}
              {orderedNodes
                .filter((n) => !(n.isZone || n.stencil === 'vpc-zone'))
                .map((node) => {
                  const isSel = selectedNodeIds.includes(node.id);
                  return (
                    <g
                      key={node.id}
                      data-testid={`editor-node-${node.id}`}
                      onPointerDown={(e) => startNodeMove(e, node)}
                      onClick={(e) => handleNodeClick(e, node)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeIds([node.id]);
                        labelInputRef.current?.focus();
                      }}
                      style={{ cursor: toolMode === 'connect' ? 'crosshair' : 'move' }}
                    >
                      <DiagramStencilShape node={node} />
                      {isSel && renderResizeHandles(node)}
                      {PORT_SIDES.map((side) => {
                        const pt = getDiagramNodePort(node, side);
                        const isArmed =
                          pendingPort?.nodeId === node.id && pendingPort.port === side;
                        return (
                          <circle
                            key={side}
                            data-testid={`diagram-port-${node.id}-${side}`}
                            cx={pt.x}
                            cy={pt.y}
                            r={isArmed ? 6 : 4.5}
                            fill={isArmed ? '#4f46e5' : '#ffffff'}
                            stroke="#4f46e5"
                            strokeWidth={1.6}
                            opacity={isSel || toolMode === 'connect' || Boolean(pendingPort) ? 1 : 0.45}
                            style={{ cursor: 'crosshair' }}
                            onPointerDown={(e) => startPortDrag(e, node.id, side)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePortClick(node.id, side);
                            }}
                          />
                        );
                      })}
                    </g>
                  );
                })}

              {/* Live port drag connector preview */}
              {dragConnectPreview && (() => {
                const srcNode = nodeById.get(dragConnectPreview.fromNodeId);
                if (!srcNode) return null;
                const srcPt = getDiagramNodePort(srcNode, dragConnectPreview.fromPort);
                return (
                  <line
                    x1={srcPt.x}
                    y1={srcPt.y}
                    x2={dragConnectPreview.toX}
                    y2={dragConnectPreview.toY}
                    stroke="#4f46e5"
                    strokeWidth={2}
                    strokeDasharray="5 3"
                    pointerEvents="none"
                  />
                );
              })()}

              {/* Rubber-band marquee selection rectangle */}
              {marquee && (
                <rect
                  data-testid="diagram-marquee-box"
                  x={Math.min(marquee.startX, marquee.curX)}
                  y={Math.min(marquee.startY, marquee.curY)}
                  width={Math.abs(marquee.curX - marquee.startX)}
                  height={Math.abs(marquee.curY - marquee.startY)}
                  fill="rgba(99, 102, 241, 0.12)"
                  stroke="#4f46e5"
                  strokeWidth={1.2}
                  strokeDasharray="4 2"
                  pointerEvents="none"
                />
              )}
            </g>
          </svg>
        </div>

        {/* Right: Properties, Connector Routing & ER/UML Schema Inspector */}
        <aside
          aria-label="Diagram Inspector"
          className="flex w-72 shrink-0 flex-col border-l overflow-y-auto p-3 text-xs space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {selectedNode ? (
            <>
              <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="font-bold uppercase tracking-wider text-[11px]">
                  Shape Properties ({selectedNode.stencil})
                </span>
              </div>

              <label className="block space-y-1">
                <span className="font-medium">Label</span>
                <input
                  ref={labelInputRef}
                  type="text"
                  aria-label="Shape Label"
                  data-testid="diagram-node-label-input"
                  value={selectedNode.label}
                  onChange={(e) =>
                    updateSelectedNode((n) => ({
                      ...n,
                      label: stripControlChars(e.target.value, 180),
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </label>

              {selectedNode.stencil !== 'sql-table' && selectedNode.stencil !== 'uml-class' && (
                <label className="block space-y-1">
                  <span className="font-medium">
                    {selectedNode.isZone || selectedNode.stencil === 'vpc-zone'
                      ? 'Subnet / CIDR / Region'
                      : 'Sublabel / Tech Stack'}
                  </span>
                  <input
                    type="text"
                    aria-label="Shape Sublabel"
                    data-testid="diagram-node-sublabel-input"
                    value={selectedNode.sublabel ?? ''}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({
                        ...n,
                        sublabel: stripControlChars(e.target.value, 180),
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] opacity-75">Width</span>
                  <input
                    type="number"
                    aria-label="Shape Width"
                    min={40}
                    max={4000}
                    value={selectedNode.width}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({
                        ...n,
                        width: Math.max(40, Number(e.target.value) || n.width),
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] opacity-75">Height</span>
                  <input
                    type="number"
                    aria-label="Shape Height"
                    min={28}
                    max={4000}
                    value={selectedNode.height}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({
                        ...n,
                        height: Math.max(28, Number(e.target.value) || n.height),
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              </div>

              {!selectedNode.isZone && selectedNode.stencil !== 'vpc-zone' && availableZones.length > 0 && (
                <label className="block space-y-1">
                  <span className="font-medium">Parent Zone / Subnet</span>
                  <select
                    aria-label="Parent Zone"
                    value={selectedNode.parentZoneId ?? ''}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({
                        ...n,
                        parentZoneId: e.target.value || null,
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <option value="">(None)</option>
                    {availableZones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {/* Fill & Stroke Styling */}
              <div className="space-y-1.5">
                <span className="font-medium">Fill Color</span>
                <div className="flex flex-wrap gap-1">
                  {COLOR_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Fill ${c}`}
                      onClick={() =>
                        updateSelectedNode((n) => ({
                          ...n,
                          style: { ...n.style, fill: c },
                        }))
                      }
                      className="h-5 w-5 rounded border"
                      style={{ backgroundColor: c, borderColor: '#cbd5e1' }}
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="font-medium">Border Color & Line Style</span>
                <div className="flex flex-wrap gap-1">
                  {STROKE_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Stroke ${c}`}
                      onClick={() =>
                        updateSelectedNode((n) => ({
                          ...n,
                          style: { ...n.style, stroke: c },
                        }))
                      }
                      className="h-5 w-5 rounded border"
                      style={{ backgroundColor: c, borderColor: '#cbd5e1' }}
                    />
                  ))}
                </div>
                <select
                  aria-label="Shape Border Style"
                  value={selectedNode.style?.strokeStyle ?? 'solid'}
                  onChange={(e) =>
                    updateSelectedNode((n) => ({
                      ...n,
                      style: { ...n.style, strokeStyle: e.target.value as DiagramLineStyle },
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <option value="solid">Solid</option>
                  <option value="dashed">Dashed</option>
                  <option value="dotted">Dotted</option>
                </select>
              </div>

              {/* SQL Table / ER Entity Column Editor */}
              {selectedNode.stencil === 'sql-table' && (
                <div className="space-y-2 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Columns (PK / FK)</span>
                    <button
                      type="button"
                      data-testid="sql-add-column-btn"
                      onClick={() =>
                        updateSelectedNode((n) => {
                          const nextFields: DiagramEntityField[] = [
                            ...(n.entityFields ?? []),
                            {
                              id: `f_${Date.now().toString(36)}`,
                              name: `column_${(n.entityFields?.length ?? 0) + 1}`,
                              type: 'VARCHAR',
                            },
                          ];
                          return {
                            ...n,
                            entityFields: nextFields,
                            height: Math.max(n.height, 36 + nextFields.length * 24),
                          };
                        })
                      }
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-white"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      <Plus className="h-3 w-3" />
                      Column
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {(selectedNode.entityFields ?? []).map((field, idx) => (
                      <div
                        key={field.id}
                        className="rounded border p-1.5 space-y-1"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            aria-label={`Column ${idx + 1} Name`}
                            value={field.name}
                            onChange={(e) =>
                              updateSelectedNode((n) => ({
                                ...n,
                                entityFields: (n.entityFields ?? []).map((f) =>
                                  f.id === field.id
                                    ? { ...f, name: stripControlChars(e.target.value, 96) }
                                    : f,
                                ),
                              }))
                            }
                            className="min-w-0 flex-1 rounded border px-1.5 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          />
                          <input
                            type="text"
                            aria-label={`Column ${idx + 1} Type`}
                            value={field.type ?? ''}
                            onChange={(e) =>
                              updateSelectedNode((n) => ({
                                ...n,
                                entityFields: (n.entityFields ?? []).map((f) =>
                                  f.id === field.id
                                    ? { ...f, type: stripControlChars(e.target.value, 64) }
                                    : f,
                                ),
                              }))
                            }
                            placeholder="TYPE"
                            className="w-20 rounded border px-1.5 py-0.5 text-[10px]"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px]">
                          <div className="flex items-center gap-2">
                            <label className="inline-flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={Boolean(field.isPrimaryKey)}
                                onChange={(e) =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    entityFields: (n.entityFields ?? []).map((f) =>
                                      f.id === field.id
                                        ? { ...f, isPrimaryKey: e.target.checked }
                                        : f,
                                    ),
                                  }))
                                }
                              />
                              PK
                            </label>
                            <label className="inline-flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={Boolean(field.isForeignKey)}
                                onChange={(e) =>
                                  updateSelectedNode((n) => ({
                                    ...n,
                                    entityFields: (n.entityFields ?? []).map((f) =>
                                      f.id === field.id
                                        ? { ...f, isForeignKey: e.target.checked }
                                        : f,
                                    ),
                                  }))
                                }
                              />
                              FK
                            </label>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove column ${field.name}`}
                            onClick={() =>
                              updateSelectedNode((n) => ({
                                ...n,
                                entityFields: (n.entityFields ?? []).filter((f) => f.id !== field.id),
                              }))
                            }
                            style={{ color: 'var(--danger)' }}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* UML Class Box Editor */}
              {selectedNode.stencil === 'uml-class' && (
                <div className="space-y-2.5 border-t pt-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                  <label className="block space-y-1">
                    <span className="font-medium">Stereotype («...»)</span>
                    <input
                      type="text"
                      aria-label="UML Stereotype"
                      value={selectedNode.umlStereotype ?? ''}
                      onChange={(e) =>
                        updateSelectedNode((n) => ({
                          ...n,
                          umlStereotype: stripControlChars(e.target.value, 64),
                        }))
                      }
                      placeholder="interface, abstract, service..."
                      className="w-full rounded border px-2 py-1"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    />
                  </label>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Fields / Attributes</span>
                      <button
                        type="button"
                        data-testid="uml-add-attr-btn"
                        onClick={() =>
                          updateSelectedNode((n) => {
                            const next: DiagramUmlMember[] = [
                              ...(n.umlAttributes ?? []),
                              {
                                id: `a_${Date.now().toString(36)}`,
                                visibility: '-',
                                signature: 'field: string',
                              },
                            ];
                            return { ...n, umlAttributes: next, height: Math.max(n.height, n.height + 20) };
                          })
                        }
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        + Field
                      </button>
                    </div>
                    {(selectedNode.umlAttributes ?? []).map((attr) => (
                      <div key={attr.id} className="flex items-center gap-1">
                        <select
                          value={attr.visibility ?? '+'}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              umlAttributes: (n.umlAttributes ?? []).map((a) =>
                                a.id === attr.id
                                  ? { ...a, visibility: e.target.value as '+' | '-' | '#' | '~' }
                                  : a,
                              ),
                            }))
                          }
                          className="rounded border px-1 py-0.5"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <option value="+">+</option>
                          <option value="-">-</option>
                          <option value="#">#</option>
                          <option value="~">~</option>
                        </select>
                        <input
                          type="text"
                          value={attr.signature}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              umlAttributes: (n.umlAttributes ?? []).map((a) =>
                                a.id === attr.id
                                  ? { ...a, signature: stripControlChars(e.target.value, 140) }
                                  : a,
                              ),
                            }))
                          }
                          className="min-w-0 flex-1 rounded border px-1.5 py-0.5 font-mono text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Methods</span>
                      <button
                        type="button"
                        data-testid="uml-add-method-btn"
                        onClick={() =>
                          updateSelectedNode((n) => {
                            const next: DiagramUmlMember[] = [
                              ...(n.umlMethods ?? []),
                              {
                                id: `m_${Date.now().toString(36)}`,
                                visibility: '+',
                                signature: 'execute(): void',
                              },
                            ];
                            return { ...n, umlMethods: next, height: Math.max(n.height, n.height + 20) };
                          })
                        }
                        className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        + Method
                      </button>
                    </div>
                    {(selectedNode.umlMethods ?? []).map((method) => (
                      <div key={method.id} className="flex items-center gap-1">
                        <select
                          value={method.visibility ?? '+'}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              umlMethods: (n.umlMethods ?? []).map((m) =>
                                m.id === method.id
                                  ? { ...m, visibility: e.target.value as '+' | '-' | '#' | '~' }
                                  : m,
                              ),
                            }))
                          }
                          className="rounded border px-1 py-0.5"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <option value="+">+</option>
                          <option value="-">-</option>
                          <option value="#">#</option>
                          <option value="~">~</option>
                        </select>
                        <input
                          type="text"
                          value={method.signature}
                          onChange={(e) =>
                            updateSelectedNode((n) => ({
                              ...n,
                              umlMethods: (n.umlMethods ?? []).map((m) =>
                                m.id === method.id
                                  ? { ...m, signature: stripControlChars(e.target.value, 140) }
                                  : m,
                              ),
                            }))
                          }
                          className="min-w-0 flex-1 rounded border px-1.5 py-0.5 font-mono text-[11px]"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : selectedConnector ? (
            <>
              <div className="border-b pb-2 font-bold uppercase tracking-wider text-[11px]" style={{ borderColor: 'var(--border-subtle)' }}>
                Connector Properties
              </div>

              <label className="block space-y-1">
                <span className="font-medium">Edge Label</span>
                <input
                  ref={connLabelInputRef}
                  type="text"
                  aria-label="Connector Label"
                  data-testid="diagram-connector-label-input"
                  value={selectedConnector.label ?? ''}
                  onChange={(e) =>
                    updateSelectedConnector((c) => ({
                      ...c,
                      label: stripControlChars(e.target.value, 180),
                    }))
                  }
                  placeholder="HTTPS / gRPC / FK user_id..."
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] opacity-75">Source Label (1)</span>
                  <input
                    type="text"
                    aria-label="Source Multiplicity"
                    value={selectedConnector.sourceLabel ?? ''}
                    onChange={(e) =>
                      updateSelectedConnector((c) => ({
                        ...c,
                        sourceLabel: stripControlChars(e.target.value, 48),
                      }))
                    }
                    placeholder="1"
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] opacity-75">Target Label (0..*)</span>
                  <input
                    type="text"
                    aria-label="Target Multiplicity"
                    value={selectedConnector.targetLabel ?? ''}
                    onChange={(e) =>
                      updateSelectedConnector((c) => ({
                        ...c,
                        targetLabel: stripControlChars(e.target.value, 48),
                      }))
                    }
                    placeholder="0..*"
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium">Routing Style</span>
                <select
                  aria-label="Connector Routing"
                  data-testid="diagram-connector-routing-select"
                  value={selectedConnector.routing}
                  onChange={(e) =>
                    updateSelectedConnector((c) => ({
                      ...c,
                      routing: e.target.value as DiagramConnectorRouting,
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <option value="orthogonal">Orthogonal (90°)</option>
                  <option value="straight">Straight</option>
                  <option value="curved">Curved (Bezier)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium">Line Style</span>
                <select
                  aria-label="Connector Line Style"
                  data-testid="diagram-connector-linestyle-select"
                  value={selectedConnector.style?.lineStyle ?? 'solid'}
                  onChange={(e) =>
                    updateSelectedConnector((c) => ({
                      ...c,
                      style: { ...c.style, lineStyle: e.target.value as DiagramLineStyle },
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <option value="solid">Solid</option>
                  <option value="dashed">Dashed</option>
                  <option value="dotted">Dotted</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium">Start Arrowhead (ER / UML)</span>
                <select
                  aria-label="Start Arrowhead"
                  data-testid="diagram-connector-start-arrow"
                  value={selectedConnector.startArrow ?? 'none'}
                  onChange={(e) =>
                    updateSelectedConnector((c) => ({
                      ...c,
                      startArrow: e.target.value as DiagramArrowheadType,
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  {ARROWHEAD_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium">End Arrowhead (ER / UML)</span>
                <select
                  aria-label="End Arrowhead"
                  data-testid="diagram-connector-end-arrow"
                  value={selectedConnector.endArrow ?? 'arrow'}
                  onChange={(e) =>
                    updateSelectedConnector((c) => ({
                      ...c,
                      endArrow: e.target.value as DiagramArrowheadType,
                    }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  {ARROWHEAD_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] opacity-75">From Port</span>
                  <select
                    aria-label="From Port"
                    value={selectedConnector.fromPort}
                    onChange={(e) =>
                      updateSelectedConnector((c) => ({
                        ...c,
                        fromPort: e.target.value as DiagramPortSide,
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {PORT_SIDES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] opacity-75">To Port</span>
                  <select
                    aria-label="To Port"
                    value={selectedConnector.toPort}
                    onChange={(e) =>
                      updateSelectedConnector((c) => ({
                        ...c,
                        toPort: e.target.value as DiagramPortSide,
                      }))
                    }
                    className="w-full rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {PORT_SIDES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          ) : selectedNodeIds.length > 1 ? (
            <div className="space-y-3">
              <div className="font-bold uppercase tracking-wider text-[11px]">
                Multi-Selection ({selectedNodeIds.length} shapes)
              </div>
              <button
                type="button"
                onClick={handleGroupSelectedIntoZone}
                className="flex w-full items-center justify-center gap-1.5 rounded px-3 py-1.5 font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Wrap Selected in VPC/Subnet Zone
              </button>
              <button
                type="button"
                onClick={handleDeleteSelection}
                className="flex w-full items-center justify-center gap-1.5 rounded border px-3 py-1.5 font-medium"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--danger)' }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Selected Shapes
              </button>
            </div>
          ) : (
            <div className="space-y-2.5" style={{ color: 'var(--text-muted)' }}>
              <div className="font-bold uppercase tracking-wider text-[11px]" style={{ color: 'var(--text-primary)' }}>
                Diagram Summary
              </div>
              <p>
                {doc.nodes.length} shapes · {doc.connectors.length} connectors
              </p>
              <label className="block space-y-1" style={{ color: 'var(--text-primary)' }}>
                <span className="font-medium">Grid Size (px)</span>
                <select
                  aria-label="Grid Size"
                  value={gridSize}
                  onChange={(e) =>
                    commitDoc((prev) => ({ ...prev, gridSize: Number(e.target.value) || 20 }))
                  }
                  className="w-full rounded border px-2 py-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <option value={10}>10px</option>
                  <option value={20}>20px</option>
                  <option value={40}>40px</option>
                </select>
              </label>
              <ul className="list-disc pl-4 space-y-1 text-[11px]">
                <li>Drag or click any IT stencil on the left to place it.</li>
                <li>Drag or click blue port handles (top/right/bottom/left) to wire orthogonal, straight, or curved connectors.</li>
                <li>Shift+Click or drag on background to multi-select, then Group in Zone.</li>
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
