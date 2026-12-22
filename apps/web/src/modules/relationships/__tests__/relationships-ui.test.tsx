import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { RelGraphSnapshot } from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { relationshipsModule } from '../index';
import { RelationshipsWorkspace } from '../RelationshipsWorkspace';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeFixtureGraph(): RelGraphSnapshot {
  const now = 1700000000000;
  return {
    entities: [
      {
        id: 'ent_self',
        kind: 'system',
        name: 'Self System',
        affinityLevel: 0,
        pronouns: 'we/us',
        description: 'Owner system',
        notes: null,
        color: '#6366f1',
        avatarUrl: null,
        isSelf: true,
        didSyncEnabled: true,
        enclosedLayerId: 'layer_self_ms',
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'ent_orion',
        kind: 'system',
        name: 'Orion System',
        affinityLevel: 1,
        pronouns: 'they/them',
        description: 'Close partner system',
        notes: null,
        color: '#10b981',
        avatarUrl: null,
        isSelf: false,
        didSyncEnabled: false,
        enclosedLayerId: 'layer_orion_ms',
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'ent_rival',
        kind: 'person',
        name: 'Vex',
        affinityLevel: -1,
        pronouns: 'he/him',
        description: 'Strong conflict',
        notes: null,
        color: '#f43f5e',
        avatarUrl: null,
        isSelf: false,
        didSyncEnabled: false,
        enclosedLayerId: null,
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'ent_indiff',
        kind: 'person',
        name: 'Robin',
        affinityLevel: null,
        pronouns: 'she/her',
        description: 'Metamour (indifferent to Self)',
        notes: null,
        color: '#94a3b8',
        avatarUrl: null,
        isSelf: false,
        didSyncEnabled: false,
        enclosedLayerId: null,
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
    ],
    members: [
      {
        id: 'mem_astra',
        systemEntityId: 'ent_self',
        name: 'Astra',
        affinityLevel: 0,
        pronouns: 'they/them',
        role: 'Host',
        description: null,
        notes: null,
        color: '#38bdf8',
        avatarUrl: null,
        didMemberId: 'did_astra',
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'mem_lyra',
        systemEntityId: 'ent_orion',
        name: 'Lyra',
        affinityLevel: 1,
        pronouns: 'she/they',
        role: null,
        description: null,
        notes: null,
        color: '#f472b6',
        avatarUrl: null,
        didMemberId: null,
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
    ],
    edges: [
      {
        id: 'edge_astra_lyra',
        sourceEntityId: 'ent_self',
        sourceMemberId: 'mem_astra',
        targetEntityId: 'ent_orion',
        targetMemberId: 'mem_lyra',
        relationshipType: 'partner',
        label: 'Partner',
        status: 'active',
        tags: ['polycule'],
        notes: null,
        directed: false,
        sourceToTargetAffinity: 1,
        targetToSourceAffinity: 1,
        color: null,
        weight: 1,
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'edge_lyra_robin',
        sourceEntityId: 'ent_orion',
        sourceMemberId: 'mem_lyra',
        targetEntityId: 'ent_indiff',
        targetMemberId: null,
        relationshipType: 'nesting',
        label: 'Nesting',
        status: 'active',
        tags: [],
        notes: null,
        directed: false,
        sourceToTargetAffinity: 1,
        targetToSourceAffinity: 1,
        color: null,
        weight: 1,
        metadata: {},
        createdAtMs: now,
        updatedAtMs: now,
      },
    ],
    groups: [
      {
        id: 'grp_poly',
        label: 'Polycule',
        color: '#10b981',
        description: null,
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'grp_unlabeled',
        label: null,
        color: '#f59e0b',
        description: null,
        createdAtMs: now,
        updatedAtMs: now,
      },
    ],
    memberships: [
      { id: 'gm_1', groupId: 'grp_poly', entityId: 'ent_self', memberId: null, createdAtMs: now },
      { id: 'gm_2', groupId: 'grp_poly', entityId: 'ent_orion', memberId: null, createdAtMs: now },
      { id: 'gm_3', groupId: 'grp_unlabeled', entityId: 'ent_rival', memberId: null, createdAtMs: now },
    ],
  };
}

function installFetchMock(state: RelGraphSnapshot) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.includes('/api/v1/relationships/graph') && method === 'GET') {
      return jsonResponse(state);
    }
    if (url.includes('/api/v1/relationships/groups') && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { label?: string | null; color?: string };
      const created = {
        id: `grp_${state.groups.length + 1}`,
        label: body.label ?? null,
        color: body.color ?? '#10b981',
        description: null,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
      state.groups.push(created);
      return jsonResponse(created, 201);
    }
    if (url.includes('/api/v1/relationships/self/sync-did') && method === 'POST') {
      return jsonResponse({
        selfEntity: state.entities[0],
        members: state.members.filter((m) => m.systemEntityId === 'ent_self'),
        createdCount: 0,
        updatedCount: 1,
        totalSynced: 1,
      });
    }
    return jsonResponse({ ok: true });
  });
}

describe('Relationships Module UI (Phase 8)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAuthToken('test-token');
    window.location.hash = '#/relationships';
  });

  it('registers manifest and renders Dual-Polarity Ring View with +1 and -1 on same concentric ring, null on outer ring, and NO perspective switcher', async () => {
    expect(relationshipsModule.id).toBe('relationships');
    expect(relationshipsModule.route).toBe('/relationships');

    const state = makeFixtureGraph();
    installFetchMock(state);

    render(<RelationshipsWorkspace />);
    await waitFor(() => expect(screen.getByTestId('ring-graph-view')).toBeInTheDocument());

    // Perspective selector MUST NOT be enabled/present in Ring mode
    expect(screen.queryByTestId('perspective-selector')).not.toBeInTheDocument();

    // Center = 0 (Self)
    const selfNode = screen.getByTestId('ring-node-ent_self');
    expect(selfNode.getAttribute('data-ring-index')).toBe('0');
    expect(selfNode.getAttribute('data-ring-radius')).toBe('0');
    expect(selfNode.getAttribute('data-polarity')).toBe('self');

    // +1 (Orion System) and -1 (Vex) MUST be on the EXACT SAME concentric ring radius,
    // with distinct node frames and wire styles!
    const plusNode = screen.getByTestId('ring-node-ent_orion');
    const minusNode = screen.getByTestId('ring-node-ent_rival');
    expect(plusNode.getAttribute('data-ring-index')).toBe('1');
    expect(minusNode.getAttribute('data-ring-index')).toBe('1');
    expect(plusNode.getAttribute('data-ring-radius')).toBe(minusNode.getAttribute('data-ring-radius'));
    expect(plusNode.getAttribute('data-frame-shape')).toBe('circle');
    expect(minusNode.getAttribute('data-frame-shape')).toBe('octagon');

    const plusWire = screen.getByTestId('ring-wire-ent_orion');
    const minusWire = screen.getByTestId('ring-wire-ent_rival');
    expect(plusWire.getAttribute('data-wire-style')).toBe('smooth-curve');
    expect(minusWire.getAttribute('data-wire-style')).toBe('jagged-angular');

    // Unlabeled (null) indifference object is on the outermost ring (index 2) with NO wire to center
    const indiffNode = screen.getByTestId('ring-node-ent_indiff');
    expect(indiffNode.getAttribute('data-ring-index')).toBe('2');
    expect(indiffNode.getAttribute('data-polarity')).toBe('indifferent');
    expect(screen.queryByTestId('ring-wire-ent_indiff')).not.toBeInTheDocument();

    // "View Only Selected Group" isolates Ring view to only group members
    const onlyGroupSelect = screen.getByTestId('only-group-select');
    fireEvent.change(onlyGroupSelect, { target: { value: 'grp_poly' } });
    expect(screen.getByTestId('ring-node-ent_orion')).toBeInTheDocument();
    expect(screen.queryByTestId('ring-node-ent_rival')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ring-node-ent_indiff')).not.toBeInTheDocument();
  });

  it('switches to Social Network view with Perspective Selector, Indifference hiding, Expandable Plural Systems, Per-Member Polycule Edges, and Centrality Inspector', async () => {
    const state = makeFixtureGraph();
    installFetchMock(state);

    render(<RelationshipsWorkspace />);
    await waitFor(() => expect(screen.getByTestId('ring-graph-view')).toBeInTheDocument());

    // Switch to Social Network mode
    fireEvent.click(screen.getByTestId('mode-network-btn'));
    await waitFor(() => expect(screen.getByTestId('network-graph-view')).toBeInTheDocument());

    // Perspective Selector IS enabled in Social Network mode
    const perspectiveSelect = screen.getByTestId('perspective-selector') as HTMLSelectElement;
    expect(perspectiveSelect).toBeInTheDocument();
    expect(perspectiveSelect.value).toBe('ent_self');

    // Expanded plural system containers & per-member polycule edges are rendered
    expect(screen.getByTestId('network-system-container-ent_self')).toBeInTheDocument();
    expect(screen.getByTestId('network-system-container-ent_orion')).toBeInTheDocument();
    expect(screen.getByTestId('network-member-node-mem_astra')).toBeInTheDocument();
    expect(screen.getByTestId('network-member-node-mem_lyra')).toBeInTheDocument();

    const polyEdge = screen.getByTestId('network-edge-edge_astra_lyra');
    expect(polyEdge.getAttribute('data-source-member')).toBe('mem_astra');
    expect(polyEdge.getAttribute('data-target-member')).toBe('mem_lyra');

    // Robin (ent_indiff) has null affinity to Self => marked indifferent and NO edge between Self and Robin
    const robinNode = screen.getByTestId('network-node-ent_indiff');
    expect(robinNode.getAttribute('data-indifferent')).toBe('true');
    expect(screen.queryByTestId('network-edge-affinity:ent_self:ent_indiff')).not.toBeInTheDocument();

    // Centrality Inspector renders exact scores and updates metric selection
    expect(screen.getByTestId('centrality-inspector-panel')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('centrality-metric-select'), {
      target: { value: 'betweenness' },
    });
    expect(screen.getByTestId('centrality-rank-mem_lyra')).toBeInTheDocument();

    // Toggle "Hide indifferent objects" => Robin disappears completely!
    fireEvent.click(screen.getByTestId('hide-indifferent-toggle'));
    expect(screen.queryByTestId('network-node-ent_indiff')).not.toBeInTheDocument();

    // Switch Perspective to Orion System => Robin (+1 to Orion) reappears while Vex (indifferent to Orion) hides!
    fireEvent.change(perspectiveSelect, { target: { value: 'ent_orion' } });
    expect(screen.getByTestId('network-node-ent_indiff')).toBeInTheDocument();
    expect(screen.queryByTestId('network-node-ent_rival')).not.toBeInTheDocument();
  });

  it('opens Entity Inspector drawer and launches a system enclosed Mind Space layer', async () => {
    const state = makeFixtureGraph();
    installFetchMock(state);

    render(<RelationshipsWorkspace />);
    await waitFor(() => expect(screen.getByTestId('ring-node-ent_orion')).toBeInTheDocument());

    // Click Orion System node to open Inspector drawer
    fireEvent.click(screen.getByTestId('ring-node-ent_orion'));
    await waitFor(() => expect(screen.getByTestId('entity-inspector-drawer')).toBeInTheDocument());

    // System has "Open Enclosed Mind Space" button
    const openMsBtn = screen.getByTestId('open-enclosed-mindspace-btn');
    expect(openMsBtn).toBeInTheDocument();
    fireEvent.click(openMsBtn);

    await waitFor(() => {
      expect(window.location.hash).toBe('#/mindspace?layerId=layer_orion_ms');
    });
  });
});
