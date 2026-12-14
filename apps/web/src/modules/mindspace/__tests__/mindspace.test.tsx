import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type {
  FloatingZNote,
  MindspaceCrossLayerLink,
  MindspaceLayer,
  MindspaceLayerBundle,
  MindspaceNode,
  VectorStroke,
} from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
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
    x: 100,
    y: 100,
    width: 300,
    height: 180,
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

function makeZNote(overrides: Partial<FloatingZNote> & { id: string; layerId: string; targetId: string }): FloatingZNote {
  const now = Date.now();
  return {
    targetType: 'node',
    parentId: overrides.targetId,
    x: 120,
    y: 120,
    width: 220,
    height: 140,
    zIndex: 10,
    content: 'Z-note text',
    text: 'Z-note text',
    color: '#FEF08A',
    isVisible: true,
    visible: true,
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  };
}

describe('Mind Space UI (M5: F9-F12)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_mindspace_test_token_0000000000000000000000');
    window.location.hash = '#/mindspace';
    if (!globalThis.URL.createObjectURL) {
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-pdf');
      globalThis.URL.revokeObjectURL = vi.fn();
    }
  });

  it('renders nested layers, breadcrumb, ghost previews, invisible cross-layer link navigation, and display modes', async () => {
    const l0 = makeLayer({ id: 'layer-0', name: 'Root Layer' });
    const l1 = makeLayer({ id: 'layer-1', name: 'Deep Layer', parentLayerId: 'layer-0' });
    const n0 = makeNode({
      id: 'node-0',
      layerId: 'layer-0',
      text: '# Root Card\n\nBody details for inline.',
      displayMode: 'sticky',
      childLayerId: 'layer-1',
      showGhostPreview: true,
      ghostPreview: true,
    });
    const n1 = makeNode({
      id: 'node-1',
      layerId: 'layer-1',
      text: 'Deep Target Content',
      displayMode: 'inline',
    });
    const invLink: MindspaceCrossLayerLink = {
      id: 'link-inv-1',
      sourceLayerId: 'layer-0',
      sourceNodeId: 'node-0',
      targetLayerId: 'layer-1',
      targetNodeId: 'node-1',
      isInvisible: true,
      isShared: true,
      visibility: 'invisible',
      sharedEntity: 'Concept-X',
      label: 'Concept-X',
      targetNodeText: 'Deep Target Content',
      sourceNodeText: '# Root Card',
      createdAtMs: Date.now(),
    };

    const bundles: Record<string, MindspaceLayerBundle> = {
      'layer-0': {
        layer: l0,
        breadcrumbs: [l0],
        nodes: [n0],
        edges: [],
        links: [invLink],
        ghostPreviews: [
          {
            id: 'ghost_node-0',
            sourceNodeId: 'node-0',
            targetLayerId: 'layer-1',
            targetNodeId: 'node-1',
            title: 'Deep Layer',
            previewText: 'Deep Target Content',
            opacity: 0.38,
          },
        ],
        drawings: [],
        notes: [],
      },
      'layer-1': {
        layer: l1,
        breadcrumbs: [l0, l1],
        nodes: [n1],
        edges: [],
        links: [invLink],
        ghostPreviews: [],
        drawings: [],
        notes: [],
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-0')) return jsonResponse(bundles['layer-0']);
      if (url.includes('/api/v1/mindspace/layers/layer-1')) return jsonResponse(bundles['layer-1']);
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0, l1] });
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/nodes/node-0') && init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body ?? '{}')) as Partial<MindspaceNode>;
        Object.assign(n0, patch);
        return jsonResponse({ node: { ...n0 }, id: n0.id });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);

    await screen.findByTestId('mindspace-node-node-0');
    expect(screen.getByTestId('mindspace-canvas')).toHaveAttribute('data-layer-id', 'layer-0');
    expect(screen.getByTestId('mindspace-layer-breadcrumb')).toHaveTextContent('Root Layer');

    // Ghost preview renders behind foreground node
    const ghost = screen.getByTestId('mindspace-ghost-node-0');
    expect(ghost).toHaveTextContent('Deep Target Content');
    expect(Number(ghost.style.opacity)).toBeLessThan(1);

    // Invisible cross-layer wire is hidden until node is selected
    const wire = screen.getByTestId('mindspace-crosslink-link-inv-1');
    expect(wire).toHaveClass('hidden');

    // Display mode toggling: sticky -> inline -> full-file
    const card = screen.getByTestId('mindspace-node-node-0');
    expect(card).toHaveAttribute('data-display-mode', 'sticky');
    fireEvent.click(screen.getByRole('button', { name: 'Inline' }));
    await waitFor(() => {
      expect(card).toHaveAttribute('data-display-mode', 'inline');
      expect(card).toHaveTextContent('Body details for inline.');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Full File' }));
    await waitFor(() => {
      expect(card).toHaveAttribute('data-display-mode', 'full-file');
      expect(screen.getByTestId('mindspace-fullfile-pane')).toHaveTextContent('Body details for inline.');
    });

    // Clicking node reveals linked target and navigates to layer-1
    fireEvent.click(card);
    const linkTargetBtn = await within(card).findByRole('button', { name: /Deep Target Content/i });
    fireEvent.click(linkTargetBtn);
    await screen.findByTestId('mindspace-node-node-1');
    expect(screen.getByTestId('mindspace-layer-breadcrumb')).toHaveTextContent('Deep Layer');

    // Breadcrumb jumps back to Root Layer
    fireEvent.click(screen.getByTestId('mindspace-layer-breadcrumb').querySelector('button')!);
    await screen.findByTestId('mindspace-node-node-0');
  });

  it('persists freehand vector drawing strokes and enforces z-note stacking & visibility precedence', async () => {
    const l0 = makeLayer({ id: 'layer-z', name: 'Z-Notes Layer' });
    const n0 = makeNode({ id: 'node-z', layerId: 'layer-z', text: 'Host Card', displayMode: 'full-file' });
    const za = makeZNote({ id: 'zn-a', layerId: 'layer-z', targetId: 'node-z', zIndex: 10, content: 'Note A', isVisible: false, visible: false });
    const zb = makeZNote({ id: 'zn-b', layerId: 'layer-z', targetId: 'node-z', zIndex: 10, content: 'Note B', isVisible: true, visible: true });
    const zc = makeZNote({ id: 'zn-c', layerId: 'layer-z', targetId: 'node-z', targetType: 'full-file', zIndex: 15, content: 'Full File ZNote', isVisible: true, visible: true });

    const strokes: VectorStroke[] = [];
    const bundle: MindspaceLayerBundle = {
      layer: l0,
      breadcrumbs: [l0],
      nodes: [n0],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: strokes,
      notes: [za, zb, zc],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-z')) return jsonResponse(bundle);
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0] });
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/drawings') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { points: Array<{ x: number; y: number }>; color: string; width: number };
        const created: VectorStroke = {
          id: 'stroke-1',
          layerId: 'layer-z',
          color: body.color,
          width: body.width,
          points: body.points,
          zIndex: 10,
          createdAtMs: Date.now(),
        };
        strokes.push(created);
        return jsonResponse({ drawing: created, id: created.id }, 201);
      }
      if (url.includes('/api/v1/mindspace/znotes/zn-b') && init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body ?? '{}')) as { bringToFront?: boolean; visible?: boolean };
        if (patch.bringToFront) zb.zIndex = 25;
        if (patch.visible !== undefined) {
          zb.isVisible = patch.visible;
          zb.visible = patch.visible;
        }
        return jsonResponse({ note: { ...zb }, id: zb.id });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);
    await screen.findByTestId('mindspace-znote-zn-b');
    await screen.findByTestId('mindspace-znote-zn-c');

    // Note A is individually hidden; Note B is visible
    expect(screen.getByTestId('mindspace-znote-zn-a')).toHaveAttribute('data-notes-visible', 'false');
    expect(screen.getByTestId('mindspace-znote-zn-a')).toHaveClass('hidden');
    expect(screen.getByTestId('mindspace-znote-zn-b')).toHaveAttribute('data-notes-visible', 'true');

    // Global toggle OFF hides all; Global toggle ON keeps Note A hidden while restoring Note B
    const toggleAll = screen.getByTestId('mindspace-toggle-all-notes');
    fireEvent.click(toggleAll);
    expect(screen.getByTestId('mindspace-canvas')).toHaveAttribute('data-notes-visible', 'false');
    expect(screen.getByTestId('mindspace-znote-zn-b')).toHaveClass('hidden');

    fireEvent.click(toggleAll);
    expect(screen.getByTestId('mindspace-canvas')).toHaveAttribute('data-notes-visible', 'true');
    expect(screen.getByTestId('mindspace-znote-zn-a')).toHaveClass('hidden');
    expect(screen.getByTestId('mindspace-znote-zn-b')).not.toHaveClass('hidden');

    // Bring to front updates z-index
    fireEvent.click(screen.getByTestId('mindspace-znote-zn-b').querySelector('[aria-label="Bring to Front"]')!);
    await waitFor(() => {
      expect(screen.getByTestId('mindspace-znote-zn-b')).toHaveAttribute('data-z-index', '25');
    });

    // Freehand drawing in Pen mode creates stroke path
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    const svg = screen.getByTestId('mindspace-drawing-layer');
    expect(svg).toHaveAttribute('data-drawing-active', 'true');
    fireEvent.pointerDown(svg, { button: 0, clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 120, clientY: 90, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 150, clientY: 110, pointerId: 1 });

    await waitFor(() => {
      expect(svg.querySelectorAll('path').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders Markdown + KaTeX + wikilinks and enforces explicit approval before code/execute', async () => {
    const l0 = makeLayer({ id: 'layer-md', name: 'Markdown Layer' });
    const mdNode = makeNode({
      id: 'node-md',
      layerId: 'layer-md',
      displayMode: 'inline',
      text: [
        '# Physics Note',
        '',
        'Inline $E = mc^2$ and broken $\\frac{1}{$.',
        '',
        '$$\\int_0^1 x^2 dx = \\frac{1}{3}$$',
        '',
        '- [x] Checked item',
        '',
        'See [[TargetVaultNote]].',
        '',
        '```python',
        'print(6 * 7)',
        '```',
      ].join('\n'),
    });

    const bundle: MindspaceLayerBundle = {
      layer: l0,
      breadcrumbs: [l0],
      nodes: [mdNode],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: [],
      notes: [],
    };

    const codeExecuteCalls: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-md')) return jsonResponse(bundle);
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0] });
      if (url.includes('/api/v1/vault/notes/notes/TargetVaultNote.md')) {
        return jsonResponse({
          id: 1,
          relPath: 'notes/TargetVaultNote.md',
          title: 'TargetVaultNote',
          frontmatter: {},
          body: 'Arrived at target note.',
          rawMarkdown: '# TargetVaultNote\n\nArrived at target note.',
          tags: [],
          aliases: [],
          contentHash: 'abc',
          diskMtimeMs: 1,
          sourceOrigin: 'vault',
          sourceExternalPath: null,
          updatedAtMs: 1,
        });
      }
      if (url.includes('/api/v1/vault/notes')) {
        return jsonResponse({
          notes: [
            {
              id: 1,
              relPath: 'notes/TargetVaultNote.md',
              title: 'TargetVaultNote',
              tags: [],
              aliases: [],
              sourceOrigin: 'vault',
              updatedAtMs: 1,
            },
          ],
        });
      }
      if (url.includes('/api/v1/mindspace/code/execute')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        codeExecuteCalls.push(body);
        return jsonResponse({
          exitCode: 0,
          stdout: '42\n',
          stderr: '',
          timedOut: false,
          durationMs: 12,
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);
    const card = await screen.findByTestId('mindspace-node-node-md');

    // KaTeX rendered & malformed math did not break surviving Markdown
    expect(card.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(card.querySelectorAll('.katex-display').length).toBeGreaterThanOrEqual(1);
    expect(card.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThanOrEqual(1);

    // Zero auto-execution on initial render!
    expect(codeExecuteCalls.length).toBe(0);

    // Click wikilink opens target note in FullFilePane
    fireEvent.click(within(card).getByRole('button', { name: 'TargetVaultNote' }));
    await screen.findByText('Arrived at target note.');

    // Click Run opens explicit approval dialog with SHA-256 codeHash
    const runButtons = screen.getAllByRole('button', { name: 'Run' });
    fireEvent.click(runButtons[0]!);
    const dialog = await screen.findByTestId('mindspace-code-approve-dialog');
    await waitFor(() => {
      expect(dialog.getAttribute('data-code-hash')).toMatch(/^[0-9a-f]{64}$/);
    });
    expect(codeExecuteCalls.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: /Approve/i }));
    await waitFor(() => {
      expect(codeExecuteCalls.length).toBe(1);
      expect(codeExecuteCalls[0]?.approved).toBe(true);
      expect(codeExecuteCalls[0]?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    });
    await screen.findByText('42');
  });

  it('opens PDF export dialog, blocks empty selection export, and triggers binary PDF export', async () => {
    const l0 = makeLayer({ id: 'layer-pdf', name: 'PDF Layer' });
    const n0 = makeNode({ id: 'node-pdf', layerId: 'layer-pdf', text: 'Exportable Content' });
    const bundle: MindspaceLayerBundle = {
      layer: l0,
      breadcrumbs: [l0],
      nodes: [n0],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: [],
      notes: [],
    };

    let exportedPayload: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-pdf')) return jsonResponse(bundle);
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0] });
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/export/pdf')) {
        exportedPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(new Blob(['%PDF-1.4\n'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);
    await screen.findByTestId('mindspace-node-node-pdf');

    fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
    const dialog = await screen.findByTestId('mindspace-pdf-export-dialog');

    // Selection with 0 selected objects disables Export button
    fireEvent.click(dialog.querySelector('input[type="radio"]')!);
    const exportBtn = screen.getByRole('button', { name: 'Export' });
    expect(exportBtn).toBeDisabled();

    // Switch back to Current Layer and export
    const radios = dialog.querySelectorAll('input[type="radio"]');
    fireEvent.click(radios[1]!);
    expect(exportBtn).not.toBeDisabled();
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(exportedPayload).not.toBeNull();
      expect(exportedPayload?.mode).toBe('layer');
      expect(exportedPayload?.layerId).toBe('layer-pdf');
    });
  });

  it('preserves multiple CLP currency amounts on one line without KaTeX misparse and compiles TeX Live in FullFilePane', async () => {
    const l0 = makeLayer({ id: 'layer-clp', name: 'CLP & TeX Layer' });
    const n0 = makeNode({
      id: 'node-clp',
      layerId: 'layer-clp',
      displayMode: 'full-file',
      text: 'Arriendo $450.000 CLP y gastos $50.000 CLP con fórmula $E=mc^2$.',
    });
    const bundle: MindspaceLayerBundle = {
      layer: l0,
      breadcrumbs: [l0],
      nodes: [n0],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: [],
      notes: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-clp')) return jsonResponse(bundle);
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0] });
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/latex/compile')) {
        return jsonResponse({
          ok: true,
          svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>TEX_OK</text></svg>',
          dataBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>TEX_OK</text></svg>'),
          outputBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>TEX_OK</text></svg>'),
          mimeType: 'image/svg+xml',
          log: 'ok',
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);
    const pane = await screen.findByTestId('mindspace-fullfile-pane');

    // Only $E=mc^2$ should render via KaTeX; currency $450.000 / $50.000 stay plain text
    expect(pane.querySelectorAll('.katex').length).toBe(1);
    expect(pane).toHaveTextContent('$450.000 CLP y gastos $50.000 CLP');

    fireEvent.click(within(pane).getByRole('button', { name: 'TeX Live' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Compile with TeX Live' }));

    await waitFor(() => {
      expect(within(pane).getByAltText('TeX Live Preview')).toBeInTheDocument();
    });
  });

  it('deduplicates layer navigation fetches, resets texPreview on node switch, and surfaces async errors cleanly', async () => {
    const l0 = makeLayer({ id: 'layer-nav-0', name: 'Nav Layer 0' });
    const l1 = makeLayer({ id: 'layer-nav-1', name: 'Nav Layer 1', parentLayerId: 'layer-nav-0' });
    const n0 = makeNode({ id: 'node-nav-0', layerId: 'layer-nav-0', displayMode: 'full-file', text: 'Node Zero' });
    const n1 = makeNode({ id: 'node-nav-1', layerId: 'layer-nav-0', displayMode: 'sticky', text: 'Node One' });
    const n2 = makeNode({ id: 'node-nav-2', layerId: 'layer-nav-1', displayMode: 'sticky', text: 'Node Two' });

    const bundle0: MindspaceLayerBundle = {
      layer: l0,
      breadcrumbs: [l0],
      nodes: [n0, n1],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: [],
      notes: [],
    };
    const bundle1: MindspaceLayerBundle = {
      layer: l1,
      breadcrumbs: [l0, l1],
      nodes: [n2],
      edges: [],
      links: [],
      ghostPreviews: [],
      drawings: [],
      notes: [],
    };

    let l1BundleFetches = 0;
    let texCallCount = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/mindspace/layers/layer-nav-0')) return jsonResponse(bundle0);
      if (url.includes('/api/v1/mindspace/layers/layer-nav-1')) {
        l1BundleFetches++;
        return jsonResponse(bundle1);
      }
      if (url.includes('/api/v1/mindspace/layers')) return jsonResponse({ layers: [l0, l1] });
      if (url.includes('/api/v1/vault/notes')) return jsonResponse({ notes: [] });
      if (url.includes('/api/v1/mindspace/latex/compile')) {
        texCallCount++;
        if (texCallCount === 1) {
          return jsonResponse({
            ok: true,
            svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>PREVIEW_0</text></svg>',
            dataBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>PREVIEW_0</text></svg>'),
            outputBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg"><text>PREVIEW_0</text></svg>'),
            mimeType: 'image/svg+xml',
            log: 'ok',
          });
        }
        throw new Error('TeX network failure');
      }
      if (url.includes('/api/v1/mindspace/nodes/node-nav-1') && init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body ?? '{}')) as Partial<MindspaceNode>;
        Object.assign(n1, patch);
        return jsonResponse({ node: { ...n1 }, id: n1.id });
      }
      if (url.includes('/api/v1/mindspace/nodes') && init?.method === 'POST') {
        return jsonResponse({ error: 'Node quota exceeded' }, 500);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);
    const pane = await screen.findByTestId('mindspace-fullfile-pane');

    // Compile TeX on node-nav-0
    fireEvent.click(within(pane).getByRole('button', { name: 'TeX Live' }));
    fireEvent.click(within(pane).getByRole('button', { name: 'Compile with TeX Live' }));
    await waitFor(() => {
      expect(within(pane).getByAltText('TeX Live Preview')).toBeInTheDocument();
    });

    // Switch active full-file node to node-nav-1 -> stale texPreview must be cleared
    const card1 = screen.getByTestId('mindspace-node-node-nav-1');
    fireEvent.click(within(card1).getByRole('button', { name: 'Full File' }));
    await waitFor(() => {
      expect(within(pane).queryByAltText('TeX Live Preview')).not.toBeInTheDocument();
    });

    // Rejected compileLatex surfaces alert without unhandled rejection
    fireEvent.click(within(pane).getByRole('button', { name: 'Compile with TeX Live' }));
    await waitFor(() => {
      expect(within(pane).getByRole('alert')).toHaveTextContent('TeX network failure');
    });

    // Rejected async mutation surfaces error in status banner
    fireEvent.click(screen.getByRole('button', { name: 'Node' }));
    await waitFor(() => {
      expect(screen.getByText(/Node quota exceeded|500/)).toBeInTheDocument();
    });

    // Navigating to layer-nav-1 fires hashchange + loadLayerBundle -> only 1 fetch
    const layer1Btns = screen.getAllByRole('button', { name: /Nav Layer 1/i });
    fireEvent.click(layer1Btns[0]!);
    await screen.findByTestId('mindspace-node-node-nav-2');
    expect(l1BundleFetches).toBe(1);
  });
});
