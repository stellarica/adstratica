import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type {
  HydratedCalendarEventCard,
  LinkedMindspaceRefDto,
  MindspaceLayer,
  MindspaceNode,
  UnifiedCalendarEventDto,
} from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { CalendarView } from '../../calendar/CalendarView';
import { MindspaceWorkspace } from '../components/MindspaceWorkspace';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeLayer(overrides: Partial<MindspaceLayer> & { id: string; name: string }): MindspaceLayer {
  const now = Date.now();
  return {
    parentLayerId: null,
    parentId: null,
    folderPath: '',
    folder: '',
    canvasRelPath: `mindspace/${overrides.id}.canvas`,
    sortOrder: 0,
    globalNotesVisible: true,
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  };
}

function makeNode(overrides: Partial<MindspaceNode> & { id: string; layerId: string }): MindspaceNode {
  const now = Date.now();
  return {
    type: 'text',
    x: 240,
    y: 180,
    width: 320,
    height: 190,
    color: null,
    text: 'Sample node',
    file: null,
    subpath: null,
    url: null,
    label: null,
    background: null,
    backgroundStyle: null,
    displayMode: 'sticky',
    childLayerId: null,
    targetLayerId: null,
    noteRelPath: null,
    linkedNoteId: null,
    linkedFromNodeId: null,
    zIndex: 1,
    showGhostPreview: false,
    ghostPreview: false,
    extra: {},
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  };
}

function makeCalendarCard(
  overrides: Partial<HydratedCalendarEventCard> & {
    sourceKind: HydratedCalendarEventCard['sourceKind'];
    sourceId: string;
    title: string;
  },
): HydratedCalendarEventCard {
  return {
    homeId: 'depto_principal',
    startDateIso: '2026-12-20',
    endDateIso: null,
    startTimeText: '18:00',
    endTimeText: null,
    isAllDay: false,
    location: null,
    notes: 'Review eigenvalues chapter',
    status: 'active',
    isArchived: false,
    canComplete: true,
    completed: false,
    syncState: 'PENDING_UPLOAD',
    badgeLabel: 'MiHogar Task',
    colorHex: '#6366f1',
    amountClp: null,
    currency: null,
    accountId: null,
    priority: 'HIGH',
    scheduleMode: null,
    ...overrides,
  };
}

describe('Phase 3: Calendar <-> Mind Space Bidirectional UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_phase3_cal_mindspace_ui_token');
    window.location.hash = '#/mindspace';
  });

  it('Mind Space renders Calendar Event Cards, Archived/Deleted fallback, live completion toggle, inline event creation, and View in Calendar jump', async () => {
    const layer = makeLayer({ id: 'layer-study', name: 'Study Plan' });
    let activeCard = makeCalendarCard({
      sourceKind: 'mihogar_task',
      sourceId: '77',
      title: 'Finish Problem Set 5',
    });
    const archivedCard = makeCalendarCard({
      sourceKind: 'mihogar_activity',
      sourceId: '999',
      title: 'Cancelled Lab Session',
      status: 'archived',
      isArchived: true,
      canComplete: false,
      badgeLabel: 'Archived/Deleted Event',
    });

    let nodesState: MindspaceNode[] = [
      makeNode({
        id: 'cal-node-1',
        layerId: layer.id,
        label: activeCard.title,
        text: `- [ ] **${activeCard.title}**`,
        extra: {
          adstraticaKind: 'calendar-event',
          calendarRef: { sourceKind: 'mihogar_task', sourceId: '77', homeId: 'depto_principal' },
        },
        calendarEvent: activeCard,
      }),
      makeNode({
        id: 'cal-node-archived',
        layerId: layer.id,
        x: 620,
        y: 180,
        label: archivedCard.title,
        text: `**${archivedCard.title}**`,
        extra: {
          adstraticaKind: 'calendar-event',
          calendarRef: { sourceKind: 'mihogar_activity', sourceId: '999', homeId: 'depto_principal' },
        },
        calendarEvent: archivedCard,
      }),
    ];

    const availableEvents: UnifiedCalendarEventDto[] = [
      {
        id: 'mihogar_activity:12',
        source: 'mihogar_activity',
        sourceKind: 'mihogar_activity',
        sourceId: '12',
        homeId: 'depto_principal',
        title: 'Calculus Lecture',
        startDateIso: '2026-12-21',
        startTimeText: '10:00',
        endTimeText: '11:30',
        isAllDay: false,
      },
    ];

    let createdPayloadCapture: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/v1/vault/notes')) {
        return jsonResponse({ notes: [] });
      }
      if (url.includes('/api/v1/mindspace/layers?ensureDefault=1')) {
        return jsonResponse({ layers: [layer] });
      }
      if (url.endsWith(`/api/v1/mindspace/layers/${layer.id}`) && method === 'GET') {
        return jsonResponse({
          layer,
          breadcrumbs: [layer],
          nodes: nodesState,
          edges: [],
          links: [],
          ghostPreviews: [],
          drawings: [],
          notes: [],
        });
      }
      if (url.includes('/api/v1/mindspace/calendar-nodes/cal-node-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { completed?: boolean };
        activeCard = {
          ...activeCard,
          completed: Boolean(body.completed),
          status: body.completed ? 'completed' : 'active',
        };
        const updatedNode = {
          ...nodesState[0]!,
          calendarEvent: activeCard,
        };
        nodesState = nodesState.map((n) => (n.id === 'cal-node-1' ? updatedNode : n));
        return jsonResponse({ node: updatedNode, calendarEvent: activeCard });
      }
      if (url.includes('/api/v1/calendar/events')) {
        return jsonResponse({ events: availableEvents });
      }
      if (url.includes(`/api/v1/mindspace/layers/${layer.id}/calendar-nodes`) && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createdPayloadCapture = body;
        const newCard = makeCalendarCard({
          sourceKind: 'mihogar_task',
          sourceId: '88',
          title: 'Oral Exam Prep',
          startDateIso: '2026-12-23',
        });
        const newNode = makeNode({
          id: 'cal-node-new',
          layerId: layer.id,
          x: 300,
          y: 420,
          label: newCard.title,
          extra: { adstraticaKind: 'calendar-event' },
          calendarEvent: newCard,
        });
        nodesState = [...nodesState, newNode];
        return jsonResponse(
          {
            id: newNode.id,
            node: newNode,
            calendarEvent: newCard,
            link: {
              id: 'link-new',
              sourceKind: 'mihogar_task',
              sourceId: '88',
              homeId: 'depto_principal',
              layerId: layer.id,
              nodeId: newNode.id,
              noteRelPath: null,
              linkRole: 'card',
              label: newCard.title,
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          },
          201,
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);

    // 1. Verify active Calendar Event Card and Archived/Deleted fallback badge render
    const cardEl = await screen.findByTestId('calendar-event-card-cal-node-1');
    expect(within(cardEl).getByText('MiHogar Task')).toBeInTheDocument();
    expect(within(cardEl).getByText('Pending Sync')).toBeInTheDocument();

    const archivedEl = await screen.findByTestId('calendar-event-card-cal-node-archived');
    expect(within(archivedEl).getByText('Archived/Deleted Event')).toBeInTheDocument();

    // 2. Toggle live completion directly from the Mind Space card
    const completeBtn = screen.getByTestId('calendar-card-complete-cal-node-1');
    expect(completeBtn).toHaveTextContent('Mark Done');
    fireEvent.click(completeBtn);

    await waitFor(() => {
      expect(screen.getByTestId('calendar-card-complete-cal-node-1')).toHaveTextContent(
        'Completed',
      );
    });

    // 3. Create & place a brand-new Calendar Event from the Mind Space modal
    fireEvent.click(screen.getByTestId('mindspace-add-calendar-btn'));
    const modal = await screen.findByTestId('mindspace-calendar-modal');
    expect(await within(modal).findByText('Calculus Lecture')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mindspace-calendar-create-tab'));
    fireEvent.change(screen.getByLabelText('New Event Title'), {
      target: { value: 'Oral Exam Prep' },
    });
    fireEvent.click(screen.getByTestId('mindspace-calendar-create-submit'));

    await waitFor(() => {
      expect(createdPayloadCapture).not.toBeNull();
      expect(
        (createdPayloadCapture as { createEvent?: { title?: string } })?.createEvent?.title,
      ).toBe('Oral Exam Prep');
    });
    expect(await screen.findByTestId('calendar-event-card-cal-node-new')).toBeInTheDocument();

    // 4. Click "View in Calendar" jump button
    fireEvent.click(screen.getByTestId('calendar-card-jump-cal-node-1'));
    expect(window.location.hash).toBe(
      '#/calendar?date=2026-12-20&sourceKind=mihogar_task&sourceId=77',
    );
  });

  it('CalendarView renders Linked in Mind Space drawer, places event onto a Mind Space layer, and jumps to target layer & node', async () => {
    const today = '2026-12-20';
    window.location.hash = `#/calendar?date=${today}&sourceKind=mihogar_task&sourceId=77`;

    const targetLayer = makeLayer({ id: 'layer-study', name: 'Study Plan', folderPath: 'Studies' });
    let taskRefs: LinkedMindspaceRefDto[] = [
      {
        linkId: 'link-1',
        layerId: 'layer-study',
        layerName: 'Study Plan',
        nodeId: 'cal-node-1',
        nodeLabel: 'Finish Problem Set 5',
        noteRelPath: null,
        linkRole: 'card',
        x: 240,
        y: 180,
      },
    ];

    let placedLayerCall: { layerId: string; body: Record<string, unknown> } | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/v1/calendar/activities')) {
        return jsonResponse({ activities: [] });
      }
      if (url.includes('/api/v1/calendar/days-off')) {
        return jsonResponse({ daysOff: [] });
      }
      if (url.includes('/api/v1/calendar/chores')) {
        return jsonResponse({ chores: [] });
      }
      if (url.includes('/api/v1/calendar/overlays')) {
        return jsonResponse({
          from: '2026-12-01',
          to: '2026-12-31',
          financeDeadlines: [],
          didFrontHistory: [],
          didSwitches: [],
        });
      }
      if (url.includes('/api/v1/mihogar/status')) {
        return jsonResponse({ configured: false, connected: false });
      }
      if (url.includes('/api/v1/calendar/tasks')) {
        return jsonResponse({
          tasks: [
            {
              taskId: 77,
              homeId: 'depto_principal',
              ownerUserId: 'u1',
              ownerName: 'Owner',
              title: 'Finish Problem Set 5',
              notes: '',
              dueDateIso: today,
              dueTimeText: '18:00',
              priority: 'HIGH',
              visibilityScope: 'EVERYONE',
              isCompleted: false,
              completedAtMillis: null,
              isDeleted: false,
              updatedAtMillis: 1000,
              linkedMindspaceRefs: taskRefs,
            },
          ],
        });
      }
      if (url.includes('/api/v1/mindspace/layers')) {
        if (url.includes('/calendar-nodes') && method === 'POST') {
          placedLayerCall = {
            layerId: targetLayer.id,
            body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          };
          taskRefs = [
            ...taskRefs,
            {
              linkId: 'link-2',
              layerId: 'layer-study',
              layerName: 'Study Plan',
              nodeId: 'cal-node-2',
              nodeLabel: 'Finish Problem Set 5',
              noteRelPath: null,
              linkRole: 'card',
              x: 420,
              y: 260,
            },
          ];
          return jsonResponse({ id: 'cal-node-2' }, 201);
        }
        return jsonResponse({ layers: [targetLayer] });
      }
      if (url.includes('/api/v1/mindspace/nodes')) {
        return jsonResponse({ nodes: [] });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CalendarView />);

    // Deep-link automatically opens the Event Detail & Mind Space Integration Drawer
    const drawer = await screen.findByTestId('calendar-mindspace-drawer');
    expect(within(drawer).getByText('Linked in Mind Space (1)')).toBeInTheDocument();
    expect(within(drawer).getByText(/Study Plan · Finish Problem Set 5/)).toBeInTheDocument();

    // Place another copy in the selected Mind Space layer from the drawer picker
    await waitFor(() => {
      expect(screen.getByTestId('calendar-place-card-btn')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('calendar-place-card-btn'));

    await waitFor(() => {
      expect(placedLayerCall).not.toBeNull();
      expect(placedLayerCall?.body.sourceKind).toBe('mihogar_task');
      expect(placedLayerCall?.body.sourceId).toBe('77');
    });
    expect(await within(drawer).findByText('Linked in Mind Space (2)')).toBeInTheDocument();

    // 1-click "Jump to Mind Space" sets deep-link hash with layerId, nodeId, and zoom
    fireEvent.click(screen.getByTestId('calendar-jump-mindspace-link-1'));
    expect(window.location.hash).toBe(
      '#/mindspace?layerId=layer-study&nodeId=cal-node-1&zoom=1.15',
    );
  });

  it('MindspaceWorkspace deep-link (#/mindspace?layerId=...&nodeId=...&zoom=...) opens target layer, selects node, and pans/zooms viewport', async () => {
    window.location.hash = '#/mindspace?layerId=layer-deep&nodeId=target-cal-node&zoom=1.25';

    const rootLayer = makeLayer({ id: 'layer-root', name: 'Root' });
    const deepLayer = makeLayer({ id: 'layer-deep', name: 'Deep Calendar Layer', parentLayerId: 'layer-root' });
    const targetNode = makeNode({
      id: 'target-cal-node',
      layerId: deepLayer.id,
      x: 1200,
      y: 900,
      width: 300,
      height: 200,
      label: 'Deep Exam Node',
      calendarEvent: makeCalendarCard({
        sourceKind: 'mihogar_activity',
        sourceId: '501',
        title: 'Deep Exam Node',
      }),
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/layers?ensureDefault=1')) {
        return jsonResponse({ layers: [rootLayer, deepLayer] });
      }
      if (url.endsWith(`/api/v1/mindspace/layers/${deepLayer.id}`)) {
        return jsonResponse({
          layer: deepLayer,
          breadcrumbs: [rootLayer, deepLayer],
          nodes: [targetNode],
          edges: [],
          links: [],
          ghostPreviews: [],
          drawings: [],
          notes: [],
        });
      }
      return jsonResponse({
        layer: rootLayer,
        breadcrumbs: [rootLayer],
        nodes: [],
        edges: [],
        links: [],
        ghostPreviews: [],
        drawings: [],
        notes: [],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);

    // Verify target layer & node loaded and node is selected (Deselect object button visible)
    expect(await screen.findByTestId('calendar-event-card-target-cal-node')).toBeInTheDocument();
    const nodeArticle = screen.getByTestId('mindspace-node-target-cal-node');
    expect(within(nodeArticle).getByLabelText('Deselect object')).toBeInTheDocument();
    expect(screen.getByText('125%')).toBeInTheDocument();
  });
});
