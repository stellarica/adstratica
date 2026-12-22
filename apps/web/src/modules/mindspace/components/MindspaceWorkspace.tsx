import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Download,
  Eye,
  EyeOff,
  Film,
  GitCommitHorizontal,
  Hand,
  Layers,
  MousePointer,
  Network,
  Pen,
  Plus,
  RefreshCw,
  Share2,
  StickyNote,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  createEmptyDiagramDoc,
  type AdstraticaDiagramDoc,
  type CalendarMindspaceSourceKind,
  type CodeExecResult,
  type FloatingZNote,
  type HydratedCalendarEventCard,
  type MindspaceCalendarEventCreateInput,
  type MindspaceCalendarNodeUpdateRequest,
  type MindspaceCrossLayerLink,
  type MindspaceEdge,
  type MindspaceGhostPreview,
  type MindspaceLayer,
  type MindspaceNode,
  type ObjectDisplayMode,
  type PdfExportRequest,
  type UnifiedCalendarEventDto,
  type VaultNoteSummary,
  type VectorPointObj,
  type VectorStroke,
} from '@adstratica/shared';
import { vaultApi } from '../../../api/client';
import { DiagramEditor } from '../../diagrams/DiagramEditor';
import { mindspaceApi } from '../api';
import { CalendarEventModal } from './CalendarEventModal';
import { CodeApproveDialog, type PendingCodeExecution } from './CodeApproveDialog';
import { CrossLayerLinkModal } from './CrossLayerLinkModal';
import { FullFilePane } from './FullFilePane';
import { InfiniteCanvas, type MindspaceToolMode } from './InfiniteCanvas';
import { LayerBreadcrumb } from './LayerBreadcrumb';
import { LayerTreeSidebar } from './LayerTreeSidebar';
import { DEFAULT_MANIM_TEMPLATE } from './ManimBlockPlayer';
import { PdfExportDialog } from './PdfExportDialog';
import { ShareLayerModal } from '../../publishing/ShareLayerModal';

function parseHashQuery(): { layerId: string | null; nodeId: string | null; zoom: number | null } {
  if (typeof window === 'undefined') return { layerId: null, nodeId: null, zoom: null };
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return { layerId: null, nodeId: null, zoom: null };
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const layerId = params.get('layerId');
  const nodeId = params.get('nodeId');
  const rawZoom = params.get('zoom');
  const parsedZoom = rawZoom ? Number(rawZoom) : NaN;
  const zoom =
    Number.isFinite(parsedZoom) && parsedZoom >= 0.1 && parsedZoom <= 4.0 ? parsedZoom : null;
  return { layerId, nodeId, zoom };
}

export function MindspaceWorkspace() {
  const [layers, setLayers] = useState<MindspaceLayer[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<string>('');
  const [breadcrumbs, setBreadcrumbs] = useState<MindspaceLayer[]>([]);
  const [nodes, setNodes] = useState<MindspaceNode[]>([]);
  const [edges, setEdges] = useState<MindspaceEdge[]>([]);
  const [links, setLinks] = useState<MindspaceCrossLayerLink[]>([]);
  const [ghosts, setGhosts] = useState<MindspaceGhostPreview[]>([]);
  const [drawings, setDrawings] = useState<VectorStroke[]>([]);
  const [zNotes, setZNotes] = useState<FloatingZNote[]>([]);
  const [vaultNotes, setVaultNotes] = useState<VaultNoteSummary[]>([]);

  const [viewport, setViewport] = useState<{ x: number; y: number; zoom: number }>(() => {
    const { zoom } = parseHashQuery();
    return { x: 0, y: 0, zoom: zoom ?? 1 };
  });
  const [toolMode, setToolMode] = useState<MindspaceToolMode>('select');
  const [strokeColor, setStrokeColor] = useState<string>('#38BDF8');
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [globalNotesVisible, setGlobalNotesVisible] = useState<boolean>(true);
  const [fullFileNodeId, setFullFileNodeId] = useState<string | null>(null);
  const [wikilinkNote, setWikilinkNote] = useState<{
    title: string;
    relPath: string;
    content: string;
  } | null>(null);

  const [pendingCode, setPendingCode] = useState<PendingCodeExecution | null>(null);
  const [runningBlockId, setRunningBlockId] = useState<string | null>(null);
  const [codeResults, setCodeResults] = useState<Record<string, CodeExecResult>>({});
  const [codeErrors, setCodeErrors] = useState<Record<string, string>>({});

  const [linkModalNode, setLinkModalNode] = useState<MindspaceNode | null>(null);
  const [calendarModalOpen, setCalendarModalOpen] = useState<boolean>(false);
  const [calendarLinkTargetNode, setCalendarLinkTargetNode] = useState<MindspaceNode | null>(null);
  const [editingDiagramNode, setEditingDiagramNode] = useState<MindspaceNode | null>(null);
  const [pdfDialogOpen, setPdfDialogOpen] = useState<boolean>(false);
  const [shareModalOpen, setShareModalOpen] = useState<boolean>(false);
  const [mobileLayersOpen, setMobileLayersOpen] = useState<boolean>(false);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const activeLayerIdRef = useRef<string>('');

  const reportError = useCallback((err: unknown, fallback: string) => {
    setStatusMessage(err instanceof Error ? err.message : fallback);
  }, []);

  const loadLayerBundle = useCallback(
    async (layerId: string, focusNodeId?: string | null): Promise<boolean> => {
      try {
        const bundle = await mindspaceApi.getLayerBundle(layerId);
        activeLayerIdRef.current = bundle.layer.id;
        setActiveLayerId(bundle.layer.id);
        setBreadcrumbs(bundle.breadcrumbs);
        setNodes(bundle.nodes);
        setEdges(bundle.edges);
        setLinks(bundle.links);
        setGhosts(bundle.ghostPreviews);
        setDrawings(bundle.drawings);
        setZNotes(bundle.notes);
        setGlobalNotesVisible(bundle.layer.globalNotesVisible !== false);
        setWikilinkNote(null);

        const targetFocus = focusNodeId
          ? bundle.nodes.find((n) => n.id === focusNodeId)
          : undefined;
        if (targetFocus) {
          setSelectedNodeIds([targetFocus.id]);
          setViewport((prev) => {
            const z = prev.zoom || 1;
            return {
              x: Math.round(420 - (targetFocus.x + targetFocus.width / 2) * z),
              y: Math.round(260 - (targetFocus.y + targetFocus.height / 2) * z),
              zoom: z,
            };
          });
        } else {
          setSelectedNodeIds([]);
        }

        const autoFullFile = bundle.nodes.find((n) => n.displayMode === 'full-file');
        setFullFileNodeId(autoFullFile?.id ?? null);
        return true;
      } catch (err) {
        reportError(err, 'Failed to load layer');
        return false;
      }
    },
    [reportError],
  );

  const refreshAll = useCallback(
    async (preferredLayerId?: string | null, preferredNodeId?: string | null) => {
      try {
        const [{ layers: layerList }, vaultRes] = await Promise.all([
          mindspaceApi.listLayers(true),
          vaultApi.listNotes().catch(() => ({ notes: [] as VaultNoteSummary[] })),
        ]);
        setLayers(layerList);
        setVaultNotes(vaultRes.notes);
        const targetId =
          (preferredLayerId && layerList.some((l) => l.id === preferredLayerId)
            ? preferredLayerId
            : null) ??
          layerList[0]?.id ??
          '';
        if (targetId) {
          await loadLayerBundle(targetId, preferredNodeId);
        }
      } catch (err) {
        reportError(err, 'Failed to load Mind Space');
      }
    },
    [loadLayerBundle, reportError],
  );

  useEffect(() => {
    const { layerId, nodeId, zoom } = parseHashQuery();
    if (zoom !== null) {
      setViewport((v) => ({ ...v, zoom }));
    }
    void refreshAll(layerId, nodeId);
  }, [refreshAll]);

  useEffect(() => {
    const onHashChange = () => {
      const { layerId, nodeId, zoom } = parseHashQuery();
      if (zoom !== null) {
        setViewport((v) => ({ ...v, zoom }));
      }
      if (layerId && layerId !== activeLayerIdRef.current) {
        activeLayerIdRef.current = layerId;
        void loadLayerBundle(layerId, nodeId);
      } else if (nodeId) {
        void loadLayerBundle(activeLayerIdRef.current, nodeId);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [loadLayerBundle]);

  const navigateToLayer = useCallback(
    async (layerId: string) => {
      const prev = activeLayerIdRef.current;
      activeLayerIdRef.current = layerId;
      if (typeof window !== 'undefined' && window.location.hash.includes('mindspace')) {
        window.location.hash = `#/mindspace?layerId=${encodeURIComponent(layerId)}`;
      }
      const ok = await loadLayerBundle(layerId);
      if (!ok) {
        activeLayerIdRef.current = prev;
      }
    },
    [loadLayerBundle],
  );

  const handleCreateLayer = async (
    name: string,
    parentLayerId: string | null,
    folderPath: string,
  ) => {
    try {
      const res = await mindspaceApi.createLayer({ name, parentLayerId, folderPath });
      const listRes = await mindspaceApi.listLayers(false);
      setLayers(listRes.layers);
      await navigateToLayer(res.layer.id);
    } catch (err) {
      reportError(err, 'Failed to create layer');
    }
  };

  const handleDeleteLayer = async (layerId: string) => {
    try {
      await mindspaceApi.deleteLayer(layerId);
      const listRes = await mindspaceApi.listLayers(true);
      setLayers(listRes.layers);
      if (layerId === activeLayerId && listRes.layers[0]) {
        await navigateToLayer(listRes.layers[0].id);
      }
    } catch (err) {
      reportError(err, 'Failed to delete layer');
    }
  };

  const handleAddVaultNoteToLayer = async (note: VaultNoteSummary) => {
    if (!activeLayerId) return;
    try {
      const offset = nodes.length;
      const res = await mindspaceApi.createNode({
        layerId: activeLayerId,
        type: 'file',
        file: note.relPath,
        label: note.title || note.relPath,
        x: 120 + (offset % 3) * 320,
        y: 120 + Math.floor(offset / 3) * 200,
        width: 340,
        height: 220,
        displayMode: 'inline',
      });
      setNodes((prev) => [...prev, res.node]);
      setSelectedNodeIds([res.node.id]);
    } catch (err) {
      reportError(err, 'Failed to add vault note to layer');
    }
  };

  const handleAddNode = async () => {
    if (!activeLayerId) return;
    try {
      const offset = nodes.length;
      const res = await mindspaceApi.createNode({
        layerId: activeLayerId,
        type: 'text',
        text: `# New Note ${offset + 1}\n\nDouble-click edit or switch to Inline / Full File.`,
        x: 100 + (offset % 3) * 320,
        y: 100 + Math.floor(offset / 3) * 200,
        width: 300,
        height: 170,
        displayMode: 'sticky',
      });
      setNodes((prev) => [...prev, res.node]);
      setSelectedNodeIds([res.node.id]);
    } catch (err) {
      reportError(err, 'Failed to add node');
    }
  };

  const handleCreateDiagramNode = async () => {
    if (!activeLayerId) return;
    try {
      const diagramCount = nodes.filter(
        (n) =>
          n.extra?.adstraticaKind === 'diagram' ||
          Boolean(n.diagramDoc) ||
          Boolean(n.file && n.file.toLowerCase().endsWith('.diagram.json')),
      ).length;
      const res = await mindspaceApi.createDiagramNode(activeLayerId, {
        title: `Architecture Diagram ${diagramCount + 1}`,
        displayMode: 'inline',
      });
      setNodes((prev) => [...prev, res.node]);
      setSelectedNodeIds([res.node.id]);
    } catch (err) {
      reportError(err, 'Failed to create diagram node');
    }
  };

  const handleCreateManimNode = async () => {
    if (!activeLayerId) return;
    try {
      const manimCount = nodes.filter((n) => n.extra?.adstraticaKind === 'manim').length;
      const offset = nodes.length;
      const res = await mindspaceApi.createNode({
        layerId: activeLayerId,
        type: 'text',
        label: `Manim Scene ${manimCount + 1}`,
        text: DEFAULT_MANIM_TEMPLATE,
        x: 120 + (offset % 3) * 340,
        y: 120 + Math.floor(offset / 3) * 240,
        width: 440,
        height: 320,
        color: '#7c3aed',
        displayMode: 'inline',
        extra: {
          adstraticaKind: 'manim',
          manimQuality: 'ql',
          manimFormat: 'mp4',
          manimSceneName: 'CircleToSquare',
        },
      });
      setNodes((prev) => [...prev, res.node]);
      setSelectedNodeIds([res.node.id]);
    } catch (err) {
      reportError(err, 'Failed to create Manim node');
    }
  };

  const handleUpdateNodeExtra = async (
    nodeId: string,
    extraPatch: Record<string, unknown>,
  ) => {
    const existing = nodes.find((n) => n.id === nodeId);
    const mergedExtra = { ...(existing?.extra ?? {}), ...extraPatch };
    try {
      const res = await mindspaceApi.updateNode(nodeId, { extra: mergedExtra });
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
    } catch (err) {
      reportError(err, 'Failed to save Manim node metadata');
    }
  };

  const handleSaveDiagramNode = async (nodeId: string, updatedDoc: AdstraticaDiagramDoc) => {
    try {
      const res = await mindspaceApi.updateDiagramNode(nodeId, {
        doc: updatedDoc,
        title: updatedDoc.title,
      });
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
      setEditingDiagramNode(null);
    } catch (err) {
      reportError(err, 'Failed to save diagram');
    }
  };

  const handleSaveVaultNoteDirectly = async (relPath: string, content: string) => {
    try {
      const updated = await vaultApi.putNote(relPath, content);
      setWikilinkNote((prev) =>
        prev && prev.relPath === relPath ? { ...prev, content: updated.rawMarkdown } : prev,
      );
      setNodes((prev) =>
        prev.map((n) => (n.file === relPath ? { ...n, text: updated.rawMarkdown } : n)),
      );
    } catch (err) {
      reportError(err, 'Failed to save vault note');
    }
  };

  const handleSelectNode = (nodeId: string, multi: boolean) => {
    setSelectedNodeIds((prev) => {
      if (!multi) return [nodeId];
      return prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId];
    });
  };

  const handleChangeDisplayMode = async (nodeId: string, mode: ObjectDisplayMode) => {
    setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, displayMode: mode } : n)));
    if (mode === 'full-file') {
      setFullFileNodeId(nodeId);
      setWikilinkNote(null);
    } else if (fullFileNodeId === nodeId) {
      setFullFileNodeId(null);
    }
    try {
      const res = await mindspaceApi.updateNode(nodeId, { displayMode: mode });
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
    } catch (err) {
      reportError(err, 'Failed to update display mode');
    }
  };

  const handleUpdateNodePosition = async (nodeId: string, x: number, y: number) => {
    setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, x, y } : n)));
    try {
      await mindspaceApi.updateNode(nodeId, { x, y });
    } catch (err) {
      reportError(err, 'Failed to update node position');
    }
  };

  const handleUpdateNodeText = async (nodeId: string, text: string) => {
    try {
      const res = await mindspaceApi.updateNode(nodeId, { text });
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
    } catch (err) {
      reportError(err, 'Failed to update node text');
    }
  };

  const handleSaveFullFileMarkdown = async (
    nodeId: string,
    relPath: string | null,
    content: string,
  ) => {
    try {
      if (relPath) {
        await vaultApi.putNote(relPath, content);
      }
      const res = await mindspaceApi.updateNode(nodeId, { text: content });
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
    } catch (err) {
      reportError(err, 'Failed to save note');
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    try {
      await mindspaceApi.deleteNode(nodeId);
      setNodes((prev) => prev.filter((n) => n.id !== nodeId));
      setEdges((prev) => prev.filter((e) => e.fromNode !== nodeId && e.toNode !== nodeId));
      setZNotes((prev) => prev.filter((zn) => zn.targetId !== nodeId));
      setLinks((prev) => prev.filter((l) => l.sourceNodeId !== nodeId && l.targetNodeId !== nodeId));
      setSelectedNodeIds((prev) => prev.filter((id) => id !== nodeId));
      if (fullFileNodeId === nodeId) setFullFileNodeId(null);
    } catch (err) {
      reportError(err, 'Failed to delete node');
    }
  };

  const handleStrokeComplete = async (points: VectorPointObj[]) => {
    if (!activeLayerId || points.length === 0) return;
    try {
      const res = await mindspaceApi.createDrawing({
        layerId: activeLayerId,
        color: strokeColor,
        width: strokeWidth,
        opacity: 1,
        points,
      });
      setDrawings((prev) => [...prev, res.drawing]);
    } catch (err) {
      reportError(err, 'Failed to save drawing');
    }
  };

  const handleDeleteStroke = async (strokeId: string) => {
    try {
      await mindspaceApi.deleteDrawing(strokeId);
      setDrawings((prev) => prev.filter((d) => d.id !== strokeId));
    } catch (err) {
      reportError(err, 'Failed to delete drawing');
    }
  };

  const handleAddZNote = async (
    targetType: 'node' | 'full-file' | 'note',
    targetId: string,
    x: number,
    y: number,
    zIndex = 10,
  ) => {
    if (!activeLayerId) return;
    try {
      const res = await mindspaceApi.createZNote({
        layerId: activeLayerId,
        targetType,
        targetId,
        x,
        y,
        zIndex,
        text: 'New addendum note',
        visible: true,
      });
      setZNotes((prev) => [...prev, res.note]);
    } catch (err) {
      reportError(err, 'Failed to add floating note');
    }
  };

  const handleBringZNoteToFront = async (noteId: string) => {
    try {
      const res = await mindspaceApi.updateZNote(noteId, { bringToFront: true });
      setZNotes((prev) =>
        prev.map((zn) => (zn.id === noteId ? res.note : zn)).sort((a, b) => a.zIndex - b.zIndex),
      );
    } catch (err) {
      reportError(err, 'Failed to bring note to front');
    }
  };

  const handleSendZNoteToBack = async (noteId: string) => {
    try {
      const res = await mindspaceApi.updateZNote(noteId, { sendToBack: true });
      setZNotes((prev) =>
        prev.map((zn) => (zn.id === noteId ? res.note : zn)).sort((a, b) => a.zIndex - b.zIndex),
      );
    } catch (err) {
      reportError(err, 'Failed to send note to back');
    }
  };

  const handleToggleZNoteVisible = async (noteId: string, nextVisible: boolean) => {
    setZNotes((prev) =>
      prev.map((zn) =>
        zn.id === noteId ? { ...zn, isVisible: nextVisible, visible: nextVisible } : zn,
      ),
    );
    try {
      const res = await mindspaceApi.updateZNote(noteId, { visible: nextVisible });
      setZNotes((prev) => prev.map((zn) => (zn.id === noteId ? res.note : zn)));
    } catch (err) {
      reportError(err, 'Failed to toggle note visibility');
    }
  };

  const handleUpdateZNotePosition = async (noteId: string, x: number, y: number) => {
    setZNotes((prev) => prev.map((zn) => (zn.id === noteId ? { ...zn, x, y } : zn)));
    try {
      await mindspaceApi.updateZNote(noteId, { x, y });
    } catch (err) {
      reportError(err, 'Failed to update note position');
    }
  };

  const handleUpdateZNoteContent = async (noteId: string, content: string) => {
    try {
      const res = await mindspaceApi.updateZNote(noteId, { text: content });
      setZNotes((prev) => prev.map((zn) => (zn.id === noteId ? res.note : zn)));
    } catch (err) {
      reportError(err, 'Failed to update note content');
    }
  };

  const handleDeleteZNote = async (noteId: string) => {
    try {
      await mindspaceApi.deleteZNote(noteId);
      setZNotes((prev) => prev.filter((zn) => zn.id !== noteId && zn.targetId !== noteId));
    } catch (err) {
      reportError(err, 'Failed to delete note');
    }
  };

  const handleToggleAllNotes = async () => {
    const next = !globalNotesVisible;
    setGlobalNotesVisible(next);
    if (activeLayerId) {
      await mindspaceApi.updateLayer(activeLayerId, { globalNotesVisible: next }).catch((err) => {
        reportError(err, 'Failed to update notes visibility');
      });
    }
  };

  const handleCreateCrossLink = async (payload: {
    fromLayerId: string;
    fromNodeId: string;
    toLayerId: string;
    toNodeId: string;
    visibility: 'visible' | 'invisible';
    isShared: boolean;
    sharedEntity?: string;
  }) => {
    try {
      const res = await mindspaceApi.createLink(payload);
      setLinks((prev) => [...prev, res.link]);
      await loadLayerBundle(activeLayerId);
    } catch (err) {
      reportError(err, 'Failed to create cross-layer link');
    }
  };

  const handleConnectSelectedNodes = async () => {
    if (!activeLayerId || selectedNodeIds.length !== 2) return;
    try {
      const [fromNode, toNode] = selectedNodeIds;
      const res = await mindspaceApi.createEdge({
        layerId: activeLayerId,
        fromNode: fromNode!,
        toNode: toNode!,
        toEnd: 'arrow',
      });
      setEdges((prev) => [...prev, res.edge]);
    } catch (err) {
      reportError(err, 'Failed to connect objects');
    }
  };

  const handlePlaceExistingCalendarEvent = async (
    ev: UnifiedCalendarEventDto,
    connectSelected: boolean,
  ) => {
    if (!activeLayerId) return;
    const sourceKind = (ev.sourceKind ??
      (ev.source === 'mihogar_dayoff'
        ? 'mihogar_day_off'
        : ev.source)) as CalendarMindspaceSourceKind;
    const sourceId = ev.sourceId ?? ev.id.split(':').slice(1).join(':');
    const res = await mindspaceApi.placeCalendarNode(activeLayerId, {
      sourceKind,
      sourceId,
      homeId: ev.homeId ?? null,
      linkedNodeIds: connectSelected ? selectedNodeIds : undefined,
    });
    await loadLayerBundle(activeLayerId, res.node.id);
  };

  const handleCreateAndPlaceCalendarEvent = async (
    input: MindspaceCalendarEventCreateInput,
    connectSelected: boolean,
  ) => {
    if (!activeLayerId) return;
    const res = await mindspaceApi.placeCalendarNode(activeLayerId, {
      createEvent: input,
      linkedNodeIds: connectSelected ? selectedNodeIds : undefined,
    });
    await loadLayerBundle(activeLayerId, res.node.id);
  };

  const handleLinkExistingCalendarToNode = async (
    ev: UnifiedCalendarEventDto,
    targetNode: MindspaceNode,
  ) => {
    const sourceKind = (ev.sourceKind ??
      (ev.source === 'mihogar_dayoff'
        ? 'mihogar_day_off'
        : ev.source)) as CalendarMindspaceSourceKind;
    const sourceId = ev.sourceId ?? ev.id.split(':').slice(1).join(':');
    await mindspaceApi.createCalendarLink({
      sourceKind,
      sourceId,
      homeId: ev.homeId ?? null,
      layerId: targetNode.layerId,
      nodeId: targetNode.id,
      linkRole: 'reference',
      label: ev.title,
    });
    await loadLayerBundle(activeLayerId);
  };

  const handleUpdateCalendarNode = async (
    nodeId: string,
    patch: MindspaceCalendarNodeUpdateRequest,
  ) => {
    try {
      const res = await mindspaceApi.updateCalendarNode(nodeId, patch);
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? res.node : n)));
    } catch (err) {
      reportError(err, 'Failed to update calendar event');
    }
  };

  const handleUnlinkCalendarEvent = async (
    nodeId: string,
    sourceKind: CalendarMindspaceSourceKind,
    sourceId: string,
  ) => {
    try {
      await mindspaceApi.unlinkCalendarEvent({ sourceKind, sourceId, nodeId });
      await loadLayerBundle(activeLayerId);
    } catch (err) {
      reportError(err, 'Failed to unlink calendar event');
    }
  };

  const handleJumpToCalendar = (ev: HydratedCalendarEventCard) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    if (ev.startDateIso) params.set('date', ev.startDateIso);
    params.set('sourceKind', ev.sourceKind);
    params.set('sourceId', ev.sourceId);
    window.location.hash = `#/calendar?${params.toString()}`;
  };

  const handleOpenWikilink = async (target: string) => {
    const norm = target.trim().toLowerCase();
    const matchNote = (list: VaultNoteSummary[]) =>
      list.find((vn) => {
        const base = vn.relPath.replace(/\.md$/i, '').split('/').pop()?.toLowerCase() ?? '';
        return (
          vn.relPath.toLowerCase() === norm ||
          vn.relPath.toLowerCase() === `${norm}.md` ||
          vn.title.toLowerCase() === norm ||
          base === norm
        );
      });

    let matched = matchNote(vaultNotes);
    if (!matched) {
      try {
        const refreshed = await vaultApi.listNotes();
        setVaultNotes(refreshed.notes);
        matched = matchNote(refreshed.notes);
      } catch {
        // ignore refresh failure
      }
    }
    const relPath = matched?.relPath ?? (target.endsWith('.md') ? target : `notes/${target}.md`);
    try {
      const note = await vaultApi.getNote(relPath);
      setFullFileNodeId(null);
      setWikilinkNote({
        title: note.title || target,
        relPath: note.relPath,
        content: note.rawMarkdown,
      });
    } catch {
      setStatusMessage(`Vault note not found for [[${target}]]`);
    }
  };

  const handleOpenVaultNoteFromSidebar = async (note: VaultNoteSummary) => {
    try {
      const dto = await vaultApi.getNote(note.relPath);
      setFullFileNodeId(null);
      setWikilinkNote({
        title: dto.title,
        relPath: dto.relPath,
        content: dto.rawMarkdown,
      });
    } catch {
      setStatusMessage(`Could not open ${note.relPath}`);
    }
  };

  const handleConfirmExecuteCode = async (payload: {
    blockId: string;
    language: string;
    code: string;
    codeHash: string;
    stdin: string;
  }) => {
    setRunningBlockId(payload.blockId);
    setCodeErrors((prev) => {
      const next = { ...prev };
      delete next[payload.blockId];
      return next;
    });
    try {
      const result = await mindspaceApi.executeCode({
        language: payload.language,
        code: payload.code,
        stdin: payload.stdin || undefined,
        approved: true,
        blockId: payload.blockId,
        codeHash: payload.codeHash,
      });
      setCodeResults((prev) => ({ ...prev, [payload.blockId]: result }));
      setPendingCode(null);
    } catch (err) {
      setCodeErrors((prev) => ({
        ...prev,
        [payload.blockId]: err instanceof Error ? err.message : 'Execution failed',
      }));
      setPendingCode(null);
    } finally {
      setRunningBlockId(null);
    }
  };

  const handleExportPdf = async (req: PdfExportRequest) => {
    setIsExportingPdf(true);
    setPdfError(null);
    try {
      const blob = await mindspaceApi.exportPdf(req);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'mindspace-export.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setPdfDialogOpen(false);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'PDF export failed');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const activeFullFileNode = fullFileNodeId
    ? nodes.find((n) => n.id === fullFileNodeId) ?? null
    : null;

  return (
    <div className="mindspace-print-root -m-4 sm:-m-6 flex h-[calc(100%+2rem)] sm:h-[calc(100%+3rem)] flex-col overflow-hidden">
      <style>{`
        @media print {
          nav, aside, header, .mindspace-no-print {
            display: none !important;
          }
          main, .mindspace-print-root {
            overflow: visible !important;
            height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
          }
        }
      `}</style>

      {/* Top Mind Space Toolbar */}
      <div
        className="mindspace-no-print flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Open layers drawer"
            onClick={() => setMobileLayersOpen(true)}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs md:hidden"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Layers className="h-3.5 w-3.5" />
            Layers
          </button>
          <LayerBreadcrumb
            activeLayerId={activeLayerId}
            breadcrumbs={breadcrumbs}
            onSelectLayer={(id) => void navigateToLayer(id)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setToolMode('select')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
              toolMode === 'select' ? 'text-white' : 'border'
            }`}
            style={
              toolMode === 'select'
                ? { backgroundColor: 'var(--accent)' }
                : { borderColor: 'var(--border-subtle)' }
            }
          >
            <MousePointer className="h-3.5 w-3.5" />
            Select
          </button>
          <button
            type="button"
            onClick={() => setToolMode('pan')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
              toolMode === 'pan' ? 'text-white' : 'border'
            }`}
            style={
              toolMode === 'pan'
                ? { backgroundColor: 'var(--accent)' }
                : { borderColor: 'var(--border-subtle)' }
            }
          >
            <Hand className="h-3.5 w-3.5" />
            Pan
          </button>
          <button
            type="button"
            onClick={() => setToolMode(toolMode === 'draw' ? 'select' : 'draw')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium ${
              toolMode === 'draw' ? 'text-white' : 'border'
            }`}
            style={
              toolMode === 'draw'
                ? { backgroundColor: 'var(--accent)' }
                : { borderColor: 'var(--border-subtle)' }
            }
          >
            <Pen className="h-3.5 w-3.5" />
            Pen
          </button>

          {toolMode === 'draw' && (
            <div className="flex items-center gap-1 rounded border px-1.5 py-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <input
                type="color"
                aria-label="Pen color"
                value={strokeColor}
                onChange={(e) => setStrokeColor(e.target.value)}
                className="h-5 w-6 cursor-pointer bg-transparent"
              />
              <input
                type="range"
                aria-label="Pen width"
                min={1}
                max={14}
                value={strokeWidth}
                onChange={(e) => setStrokeWidth(Number(e.target.value))}
                className="w-16"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleAddNode()}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            Node
          </button>

          <button
            type="button"
            data-testid="mindspace-new-diagram-btn"
            onClick={() => void handleCreateDiagramNode()}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Network className="h-3.5 w-3.5" />
            New Diagram
          </button>

          <button
            type="button"
            data-testid="mindspace-new-manim-btn"
            onClick={() => void handleCreateManimNode()}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Film className="h-3.5 w-3.5 text-violet-400" />
            Manim
          </button>

          <button
            type="button"
            data-testid="mindspace-add-calendar-btn"
            onClick={() => {
              setCalendarLinkTargetNode(null);
              setCalendarModalOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Calendar className="h-3.5 w-3.5" />
            Calendar Event
          </button>

          {selectedNodeIds.length === 2 && (
            <button
              type="button"
              data-testid="mindspace-connect-edge-btn"
              onClick={() => void handleConnectSelectedNodes()}
              className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
              style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              Connect Edge
            </button>
          )}

          <button
            type="button"
            disabled={nodes.length === 0}
            onClick={() => {
              const target =
                nodes.find((n) => selectedNodeIds.includes(n.id)) ?? nodes[0];
              if (target) {
                void handleAddZNote('node', target.id, target.x + 24, target.y + 24, 10);
              }
            }}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <StickyNote className="h-3.5 w-3.5" />
            Z-Note
          </button>

          <button
            type="button"
            data-testid="mindspace-toggle-all-notes"
            data-notes-visible={String(globalNotesVisible)}
            aria-pressed={globalNotesVisible}
            aria-label="Toggle all floating notes"
            onClick={() => void handleToggleAllNotes()}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {globalNotesVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {globalNotesVisible ? 'Notes On' : 'Notes Off'}
          </button>

          <div className="flex items-center gap-0.5 rounded border px-1 py-0.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.max(0.1, Math.round((v.zoom - 0.15) * 100) / 100),
                }))
              }
              className="p-0.5"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
              className="px-1 text-[11px]"
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.min(4, Math.round((v.zoom + 0.15) * 100) / 100),
                }))
              }
              className="p-0.5"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-testid="mindspace-share-btn"
            disabled={!activeLayerId}
            onClick={() => setShareModalOpen(true)}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 font-medium disabled:opacity-50"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Share2 className="h-3.5 w-3.5" />
            Share
          </button>

          <button
            type="button"
            onClick={() => {
              setPdfError(null);
              setPdfDialogOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Download className="h-3.5 w-3.5" />
            Export PDF
          </button>

          <button
            type="button"
            title="Sync vault"
            aria-label="Sync vault"
            onClick={() => {
              void vaultApi
                .sync()
                .then(() => refreshAll(activeLayerId))
                .catch((err) => reportError(err, 'Failed to sync vault'));
            }}
            className="rounded border p-1"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          className="mindspace-no-print flex items-center justify-between border-b px-3 py-1 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--danger)',
          }}
        >
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Area: Layer Tree + Infinite Canvas + Full-File Pane */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LayerTreeSidebar
          layers={layers}
          activeLayerId={activeLayerId}
          vaultNotes={vaultNotes}
          mobileOpen={mobileLayersOpen}
          onCloseMobile={() => setMobileLayersOpen(false)}
          onSelectLayer={(id) => void navigateToLayer(id)}
          onCreateLayer={(name, parentId, folderPath) =>
            void handleCreateLayer(name, parentId, folderPath)
          }
          onDeleteLayer={(id) => void handleDeleteLayer(id)}
          onOpenVaultNote={(n) => void handleOpenVaultNoteFromSidebar(n)}
          onAddVaultNoteToLayer={(n) => void handleAddVaultNoteToLayer(n)}
        />

        <InfiniteCanvas
          activeLayerId={activeLayerId}
          nodes={nodes}
          edges={edges}
          links={links}
          ghosts={ghosts}
          drawings={drawings}
          zNotes={zNotes}
          viewport={viewport}
          toolMode={toolMode}
          strokeColor={strokeColor}
          strokeWidth={strokeWidth}
          selectedNodeIds={selectedNodeIds}
          globalNotesVisible={globalNotesVisible}
          codeResults={codeResults}
          codeErrors={codeErrors}
          runningBlockId={runningBlockId}
          onViewportChange={setViewport}
          onSelectNode={handleSelectNode}
          onClearSelection={() => setSelectedNodeIds([])}
          onChangeDisplayMode={(id, mode) => void handleChangeDisplayMode(id, mode)}
          onUpdateNodePosition={(id, x, y) => void handleUpdateNodePosition(id, x, y)}
          onUpdateNodeText={(id, text) => void handleUpdateNodeText(id, text)}
          onEnterLayer={(id) => void navigateToLayer(id)}
          onAddNodeZNote={(node) =>
            void handleAddZNote('node', node.id, node.x + 24, node.y + 24, 10)
          }
          onOpenLinkModal={(node) => setLinkModalNode(node)}
          onDeleteNode={(id) => void handleDeleteNode(id)}
          onStrokeComplete={(pts) => void handleStrokeComplete(pts)}
          onDeleteStroke={(id) => void handleDeleteStroke(id)}
          onBringZNoteToFront={(id) => void handleBringZNoteToFront(id)}
          onSendZNoteToBack={(id) => void handleSendZNoteToBack(id)}
          onToggleZNoteVisible={(id, v) => void handleToggleZNoteVisible(id, v)}
          onUpdateZNotePosition={(id, x, y) => void handleUpdateZNotePosition(id, x, y)}
          onUpdateZNoteContent={(id, content) => void handleUpdateZNoteContent(id, content)}
          onAddNestedZNote={(parent) =>
            void handleAddZNote(
              'note',
              parent.id,
              parent.x + 20,
              parent.y + 20,
              parent.zIndex + 5,
            )
          }
          onDeleteZNote={(id) => void handleDeleteZNote(id)}
          onRequestRunCode={(blockId, language, code) =>
            setPendingCode({ blockId, language, code })
          }
          onOpenWikilink={(target) => void handleOpenWikilink(target)}
          onUpdateCalendarNode={(nodeId, patch) => void handleUpdateCalendarNode(nodeId, patch)}
          onOpenCalendarLinkModal={(node) => {
            setCalendarLinkTargetNode(node);
            setCalendarModalOpen(true);
          }}
          onUnlinkCalendarEvent={(nodeId, sk, sid) =>
            void handleUnlinkCalendarEvent(nodeId, sk, sid)
          }
          onJumpToCalendar={handleJumpToCalendar}
          onOpenDiagramEditor={(node) => setEditingDiagramNode(node)}
          onUpdateNodeExtra={(nodeId, patch) => void handleUpdateNodeExtra(nodeId, patch)}
        />

        {(activeFullFileNode || wikilinkNote) && (
          <FullFilePane
            node={activeFullFileNode}
            wikilinkNote={wikilinkNote}
            links={links}
            zNotes={zNotes}
            globalNotesVisible={globalNotesVisible}
            codeResults={codeResults}
            codeErrors={codeErrors}
            runningBlockId={runningBlockId}
            onClose={() => {
              setFullFileNodeId(null);
              setWikilinkNote(null);
            }}
            onSaveMarkdown={(nodeId, relPath, content) =>
              void handleSaveFullFileMarkdown(nodeId, relPath, content)
            }
            onAddFullFileZNote={(nodeId) =>
              void handleAddZNote('full-file', nodeId, 40, 40, 15)
            }
            onBringToFront={(id) => void handleBringZNoteToFront(id)}
            onSendToBack={(id) => void handleSendZNoteToBack(id)}
            onToggleZNoteVisible={(id, v) => void handleToggleZNoteVisible(id, v)}
            onUpdateZNotePosition={(id, x, y) => void handleUpdateZNotePosition(id, x, y)}
            onUpdateZNoteContent={(id, content) => void handleUpdateZNoteContent(id, content)}
            onAddNestedZNote={(parent) =>
              void handleAddZNote(
                'note',
                parent.id,
                parent.x + 20,
                parent.y + 20,
                parent.zIndex + 5,
              )
            }
            onDeleteZNote={(id) => void handleDeleteZNote(id)}
            onNavigateLayer={(id) => void navigateToLayer(id)}
            onRequestRunCode={(blockId, language, code) =>
              setPendingCode({ blockId, language, code })
            }
            onOpenWikilink={(target) => void handleOpenWikilink(target)}
            onSaveVaultNote={(relPath, content) => handleSaveVaultNoteDirectly(relPath, content)}
            onOpenDiagramEditor={(node) => setEditingDiagramNode(node)}
            onUpdateNodeExtra={(nodeId, patch) => void handleUpdateNodeExtra(nodeId, patch)}
          />
        )}
      </div>

      {/* Modals */}
      <CodeApproveDialog
        pending={pendingCode}
        isSubmitting={Boolean(runningBlockId)}
        onConfirm={(payload) => void handleConfirmExecuteCode(payload)}
        onCancel={() => setPendingCode(null)}
      />

      <CrossLayerLinkModal
        isOpen={Boolean(linkModalNode)}
        sourceNode={linkModalNode}
        layers={layers}
        onCreateLink={(payload) => void handleCreateCrossLink(payload)}
        onClose={() => setLinkModalNode(null)}
      />

      <CalendarEventModal
        isOpen={calendarModalOpen}
        selectedNodeIds={selectedNodeIds}
        linkTargetNode={calendarLinkTargetNode}
        onPlaceExisting={(ev, connectSel) => handlePlaceExistingCalendarEvent(ev, connectSel)}
        onCreateAndPlace={(input, connectSel) => handleCreateAndPlaceCalendarEvent(input, connectSel)}
        onLinkExistingToNode={(ev, targetNode) => handleLinkExistingCalendarToNode(ev, targetNode)}
        onClose={() => {
          setCalendarModalOpen(false);
          setCalendarLinkTargetNode(null);
        }}
      />

      <PdfExportDialog
        isOpen={pdfDialogOpen}
        layers={layers}
        activeLayerId={activeLayerId}
        selectedObjectIds={selectedNodeIds}
        globalNotesVisible={globalNotesVisible}
        isExporting={isExportingPdf}
        error={pdfError}
        onExportPdf={(req) => void handleExportPdf(req)}
        onClose={() => setPdfDialogOpen(false)}
      />

      <ShareLayerModal
        isOpen={shareModalOpen}
        layerId={activeLayerId}
        layerName={layers.find((l) => l.id === activeLayerId)?.name ?? 'Layer'}
        onClose={() => setShareModalOpen(false)}
      />

      {editingDiagramNode && (
        <DiagramEditor
          isOpen
          initialDoc={
            editingDiagramNode.diagramDoc ??
            createEmptyDiagramDoc({
              title:
                editingDiagramNode.label ||
                editingDiagramNode.file ||
                'Architecture Diagram',
            })
          }
          onSave={(updatedDoc) => handleSaveDiagramNode(editingDiagramNode.id, updatedDoc)}
          onClose={() => setEditingDiagramNode(null)}
        />
      )}
    </div>
  );
}
