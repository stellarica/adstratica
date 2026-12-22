import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
  createDiagramNodeFromStencil,
  createEmptyDiagramDoc,
  DIAGRAM_STENCIL_CATALOG,
  DIAGRAM_STENCIL_CATEGORIES,
  extractDiagramFencedBlocks,
  renderDiagramToSvgString,
  type AdstraticaDiagramDoc,
  type FloatingZNote,
  type MindspaceLayer,
  type MindspaceNode,
} from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { MarkdownLatexRenderer } from '../../mindspace/components/MarkdownLatexRenderer';
import { MindspaceWorkspace } from '../../mindspace/components/MindspaceWorkspace';
import { DiagramEditor } from '../DiagramEditor';
import { DiagramRenderer } from '../DiagramRenderer';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 4: IT Standard Diagrams Stencils, Renderer, Editor, Markdown & Mind Space', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_phase4_diagrams_ui_token');
    window.location.hash = '#/mindspace';
  });

  it('renders all 4 IT stencil categories (32 shapes), SQL PK/FK columns, UML Class compartments, and straight/orthogonal/curved ER & UML connectors in pure SVG', () => {
    expect(DIAGRAM_STENCIL_CATEGORIES.map((c) => c.label)).toEqual([
      'Infra & Cloud',
      'Networking & Security',
      'Architecture & Flowchart',
      'Data / UML',
    ]);

    const nodes = DIAGRAM_STENCIL_CATALOG.map((meta, idx) =>
      createDiagramNodeFromStencil(
        meta.id,
        (idx % 6) * 220,
        Math.floor(idx / 6) * 180,
        `node_${meta.id}`,
      ),
    );

    const doc: AdstraticaDiagramDoc = {
      schemaVersion: ADSTRATICA_DIAGRAM_SCHEMA_VERSION,
      kind: 'adstratica-diagram',
      id: 'diag_all_stencils',
      title: 'Enterprise Reference Architecture',
      gridSize: 20,
      snapToGrid: true,
      nodes,
      connectors: [
        {
          id: 'conn_ortho_er',
          fromNodeId: 'node_sql-table',
          fromPort: 'right',
          toNodeId: 'node_database',
          toPort: 'left',
          routing: 'orthogonal',
          startArrow: 'er-one-only',
          endArrow: 'er-zero-or-many',
          label: 'stored_in',
          sourceLabel: '1',
          targetLabel: '0..*',
          style: { stroke: '#16a34a', strokeWidth: 2, lineStyle: 'dashed' },
        },
        {
          id: 'conn_straight_uml',
          fromNodeId: 'node_uml-class',
          fromPort: 'top',
          toNodeId: 'node_uml-component',
          toPort: 'bottom',
          routing: 'straight',
          startArrow: 'uml-composition',
          endArrow: 'uml-inheritance',
          label: 'realizes',
          style: { stroke: '#4f46e5', strokeWidth: 2, lineStyle: 'solid' },
        },
        {
          id: 'conn_curved_net',
          fromNodeId: 'node_router',
          fromPort: 'right',
          toNodeId: 'node_firewall',
          toPort: 'left',
          routing: 'curved',
          startArrow: 'none',
          endArrow: 'open-arrow',
          label: 'BGP Peer',
        },
      ],
    };

    const { container } = render(<DiagramRenderer doc={doc} zoomable showHeader />);

    // Every stencil ID in the catalog renders its pure-SVG group
    for (const meta of DIAGRAM_STENCIL_CATALOG) {
      expect(container.querySelector(`[data-stencil="${meta.id}"]`)).not.toBeNull();
    }

    // Verify SQL PK / FK badges & UML class compartments
    expect(screen.getByText('PK')).toBeInTheDocument();
    expect(screen.getByText('FK')).toBeInTheDocument();
    expect(screen.getByText('OrderAggregate')).toBeInTheDocument();
    expect(screen.getByText('«entity»')).toBeInTheDocument();
    expect(screen.getByText('+ confirm(): void')).toBeInTheDocument();

    // Verify connector routing & ER crow's foot + UML arrowheads
    expect(container.querySelector('[data-connector-id="conn_ortho_er"]')).toHaveAttribute(
      'data-routing',
      'orthogonal',
    );
    expect(container.querySelector('[data-arrowhead="er-one-only"]')).not.toBeNull();
    expect(container.querySelector('[data-arrowhead="er-zero-or-many"]')).not.toBeNull();
    expect(container.querySelector('[data-arrowhead="uml-composition"]')).not.toBeNull();
    expect(container.querySelector('[data-arrowhead="uml-inheritance"]')).not.toBeNull();
    expect(screen.getByText('stored_in')).toBeInTheDocument();

    // Verify zoom controls on zoomable DiagramRenderer
    expect(screen.getByText('100%')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Diagram zoom in'));
    expect(screen.getByText('120%')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Reset diagram view'));
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('sanitizes XSS payloads and CSS url() injections in diagram labels, fields, and styles', () => {
    const xssDoc: AdstraticaDiagramDoc = {
      schemaVersion: 1,
      kind: 'adstratica-diagram',
      id: 'diag_xss',
      title: '<script>window.__pwned=1</script>SafeTitle',
      nodes: [
        {
          ...createDiagramNodeFromStencil('sql-table', 60, 60, 'tbl_xss'),
          label: '"><img src=x onerror="alert(1)">users_tbl',
          style: {
            fill: 'red; background-image: url(https://evil.example/ssrf)',
            stroke: 'javascript:alert(1)',
            textColor: 'expression(alert(1))',
          },
          entityFields: [
            {
              id: 'f1',
              name: '<svg onload="alert(2)">id_col',
              type: '<iframe src="evil">UUID',
              isPrimaryKey: true,
            },
          ],
        },
        {
          ...createDiagramNodeFromStencil('server', 360, 60, 'srv_xss'),
          label: 'AppHost',
        },
      ],
      connectors: [
        {
          id: 'c_xss',
          fromNodeId: 'tbl_xss',
          fromPort: 'right',
          toNodeId: 'srv_xss',
          toPort: 'left',
          routing: 'orthogonal',
          label: '<script>alert("edge")</script>QueryLink',
          style: {
            stroke: 'url(https://evil.example/stroke)',
          },
        },
      ],
    };

    const { container } = render(<DiagramRenderer doc={xssDoc} showHeader />);

    // Zero injected HTML/SVG script, img, or iframe tags in DOM
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.innerHTML).not.toContain('evil.example');

    // Pure-SVG string serializer also escapes every XML special character and blocks url(...)
    const rawSvg = renderDiagramToSvgString(xssDoc);
    expect(rawSvg).not.toContain('<script>');
    expect(rawSvg).not.toContain('<img');
    expect(rawSvg).not.toContain('<iframe');
    expect(rawSvg).not.toContain('evil.example');
    expect(rawSvg).toContain('&lt;script&gt;');
  });

  it('DiagramEditor supports stencil search, drag-and-drop & click placement, snap-to-grid, multi-select zone grouping, port-to-port connectors, edge label editing, undo/redo, and SVG/PNG export', async () => {
    const initial = createEmptyDiagramDoc({
      id: 'diag_editor_test',
      title: 'Initial Draft',
      gridSize: 20,
      snapToGrid: true,
    });
    const onSave = vi.fn();
    const exportedArtifacts: Array<{ format: 'svg' | 'png'; data: string; filename: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(
      <DiagramEditor
        initialDoc={initial}
        onSave={onSave}
        onClose={() => undefined}
        onExportArtifact={(format, data, filename) =>
          exportedArtifacts.push({ format, data, filename })
        }
      />,
    );

    // 1. Searchable stencil palette filters stencils accurately
    const searchInput = screen.getByTestId('diagram-stencil-search');
    fireEvent.change(searchInput, { target: { value: 'firewall' } });
    expect(screen.getByTestId('stencil-item-firewall')).toBeInTheDocument();
    expect(screen.queryByTestId('stencil-item-database')).toBeNull();

    // Click to place Firewall
    fireEvent.click(screen.getByTestId('stencil-item-firewall'));

    // Clear search and Drag-and-Drop a SQL Table onto the canvas (testing 20px snap-to-grid)
    fireEvent.change(searchInput, { target: { value: '' } });
    const canvas = screen.getByTestId('diagram-editor-canvas');
    fireEvent.drop(canvas, {
      clientX: 473,
      clientY: 291,
      dataTransfer: {
        getData: (type: string) =>
          type === 'application/x-adstratica-stencil' ? 'sql-table' : '',
      },
    });

    // Both nodes exist on the canvas; edit SQL Table label & add a column
    const labelInput = screen.getByTestId('diagram-node-label-input');
    fireEvent.change(labelInput, { target: { value: 'audit_logs' } });
    fireEvent.click(screen.getByTestId('sql-add-column-btn'));
    expect(screen.getByText('audit_logs')).toBeInTheDocument();

    // Resize width via inspector
    fireEvent.change(screen.getByLabelText('Shape Width'), { target: { value: '260' } });

    // 2. Undo & Redo
    const undoBtn = screen.getByTestId('diagram-undo-btn');
    const redoBtn = screen.getByTestId('diagram-redo-btn');
    fireEvent.click(undoBtn);
    expect(redoBtn).not.toBeDisabled();
    fireEvent.click(redoBtn);

    // 3. Multi-select both nodes and wrap them in a VPC/Subnet Zone
    const editorSvgNodes = canvas.querySelectorAll('[data-testid^="editor-node-"]');
    expect(editorSvgNodes.length).toBe(2);
    const firstNodeId = editorSvgNodes[0]!.getAttribute('data-testid')!.replace('editor-node-', '');
    const secondNodeId = editorSvgNodes[1]!.getAttribute('data-testid')!.replace('editor-node-', '');

    fireEvent.click(editorSvgNodes[0]!);
    fireEvent.click(editorSvgNodes[1]!, { shiftKey: true });
    expect(screen.getByText(/Multi-Selection \(2 shapes\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('diagram-group-zone-btn'));
    // Now 3 nodes exist (1 VPC/Subnet Zone + 2 child shapes)
    expect(canvas.querySelectorAll('[data-testid^="editor-node-"]').length).toBe(3);

    // 4. Port-to-port connector creation (right port of first shape -> left port of second shape)
    fireEvent.click(screen.getByTestId(`diagram-port-${firstNodeId}-right`));
    fireEvent.click(screen.getByTestId(`diagram-port-${secondNodeId}-left`));

    // Connector is created & selected; edit Edge Label & switch end arrowhead to ER Crow's Foot
    const connLabelInput = screen.getByTestId('diagram-connector-label-input');
    fireEvent.change(connLabelInput, { target: { value: 'TCP 5432' } });
    fireEvent.change(screen.getByTestId('diagram-connector-end-arrow'), {
      target: { value: 'er-one-or-many' },
    });
    expect(screen.getByText('TCP 5432')).toBeInTheDocument();

    // 5. Update Diagram Title, Export SVG & Export PNG, and Save
    fireEvent.change(screen.getByTestId('diagram-title-input'), {
      target: { value: 'Audit Security Mesh' },
    });

    fireEvent.click(screen.getByTestId('diagram-export-svg-btn'));
    fireEvent.click(screen.getByTestId('diagram-export-png-btn'));
    expect(exportedArtifacts.some((a) => a.format === 'svg' && a.data.includes('<svg'))).toBe(true);
    expect(exportedArtifacts.some((a) => a.format === 'png')).toBe(true);

    fireEvent.click(screen.getByTestId('diagram-save-btn'));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    const savedDoc = onSave.mock.calls[0]![0] as AdstraticaDiagramDoc;
    expect(savedDoc.title).toBe('Audit Security Mesh');
    expect(savedDoc.nodes.length).toBe(3);
    expect(savedDoc.connectors.length).toBe(1);
    expect(savedDoc.connectors[0]?.label).toBe('TCP 5432');
    expect(savedDoc.connectors[0]?.endArrow).toBe('er-one-or-many');
    expect(savedDoc.connectors[0]?.routing).toBe('orthogonal');
    // Verify both child nodes have parentZoneId pointing to the created zone
    const createdZone = savedDoc.nodes.find((n) => n.isZone);
    expect(createdZone).toBeDefined();
    expect(
      savedDoc.nodes.filter((n) => !n.isZone).every((n) => n.parentZoneId === createdZone?.id),
    ).toBe(true);
  });

  it('Note Viewer automatically renders ```adstratica-diagram blocks as zoomable SVGs and round-trips edits back into the note safely', async () => {
    const embeddedDoc: AdstraticaDiagramDoc = {
      ...createEmptyDiagramDoc({ id: 'note_diag_1', title: 'Auth Flow v1' }),
      nodes: [
        {
          ...createDiagramNodeFromStencil('desktop-client', 40, 80, 'client_1'),
          label: 'WebClient',
        },
        {
          ...createDiagramNodeFromStencil('auth-iam', 280, 80, 'iam_1'),
          label: 'KeycloakIAM',
        },
      ],
      connectors: [
        {
          id: 'c_oidc',
          fromNodeId: 'client_1',
          fromPort: 'right',
          toNodeId: 'iam_1',
          toPort: 'left',
          routing: 'orthogonal',
          endArrow: 'arrow',
          label: 'OIDC PKCE',
        },
      ],
    };

    const initialMarkdown = [
      '# Authentication Specification',
      '',
      'Before diagram text.',
      '',
      '```adstratica-diagram',
      JSON.stringify(embeddedDoc, null, 2),
      '```',
      '',
      '```python',
      'print("keep me intact")',
      '```',
      '',
      'After diagram text.',
    ].join('\n');

    let latestMarkdown = initialMarkdown;
    const handleUpdateMarkdown = vi.fn((nextMd: string) => {
      latestMarkdown = nextMd;
    });

    const { rerender } = render(
      <MarkdownLatexRenderer
        markdown={latestMarkdown}
        scopeId="note-1"
        onUpdateMarkdown={handleUpdateMarkdown}
      />,
    );

    // 1. Zoomable SVG renders automatically inside the note viewer
    const diagramBlock = screen.getByTestId('markdown-diagram-0');
    expect(within(diagramBlock).getByText('Auth Flow v1')).toBeInTheDocument();
    expect(within(diagramBlock).getByText('WebClient')).toBeInTheDocument();
    expect(within(diagramBlock).getByText('KeycloakIAM')).toBeInTheDocument();
    expect(within(diagramBlock).getByText('OIDC PKCE')).toBeInTheDocument();

    // 2. Click "Edit Diagram" button on the code block
    fireEvent.click(screen.getByTestId('markdown-edit-diagram-0'));
    const editor = await screen.findByTestId('adstratica-diagram-editor');

    // Add a Database stencil and update title
    fireEvent.click(within(editor).getByTestId('stencil-item-database'));
    fireEvent.change(within(editor).getByTestId('diagram-title-input'), {
      target: { value: 'Auth Flow v2 + Session DB' },
    });
    fireEvent.click(within(editor).getByTestId('diagram-save-btn'));

    await waitFor(() => {
      expect(handleUpdateMarkdown).toHaveBeenCalledTimes(1);
    });

    // Verify surrounding Markdown & Python code block are untouched and fenced JSON updated cleanly
    expect(latestMarkdown).toContain('# Authentication Specification');
    expect(latestMarkdown).toContain('Before diagram text.');
    expect(latestMarkdown).toContain('print("keep me intact")');
    expect(latestMarkdown).toContain('After diagram text.');

    const extracted = extractDiagramFencedBlocks(latestMarkdown);
    expect(extracted.length).toBe(1);
    expect(extracted[0]?.parsed.ok).toBe(true);
    if (extracted[0]?.parsed.ok) {
      expect(extracted[0].parsed.doc.title).toBe('Auth Flow v2 + Session DB');
      expect(extracted[0].parsed.doc.nodes.length).toBe(3);
    }

    rerender(
      <MarkdownLatexRenderer
        markdown={latestMarkdown}
        scopeId="note-1"
        onUpdateMarkdown={handleUpdateMarkdown}
      />,
    );
    expect(screen.getByText('Auth Flow v2 + Session DB')).toBeInTheDocument();
  });

  it('Mind Space "New Diagram" toolbar creates diagram node, supports sticky/inline/full-file modes + floating Z-notes, and opens editor on click or double-click', async () => {
    const now = Date.now();
    const layer: MindspaceLayer = {
      id: 'layer-infra',
      parentLayerId: null,
      parentId: null,
      name: 'Cloud Architecture Layer',
      folderPath: 'Infra',
      folder: 'Infra',
      canvasRelPath: 'mindspace/Infra/cloud.canvas',
      sortOrder: 0,
      globalNotesVisible: true,
      createdAtMs: now,
      updatedAtMs: now,
    };

    let nodesState: MindspaceNode[] = [];
    let zNotesState: FloatingZNote[] = [];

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
          notes: zNotesState,
        });
      }
      if (url.endsWith(`/api/v1/mindspace/layers/${layer.id}/diagrams`) && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { title?: string };
        const doc = createEmptyDiagramDoc({
          id: 'diag_ms_1',
          title: body.title ?? 'Architecture Diagram 1',
        });
        const newNode: MindspaceNode = {
          id: 'diag-node-1',
          layerId: layer.id,
          type: 'file',
          x: 140,
          y: 140,
          width: 440,
          height: 300,
          color: null,
          text: `# ${doc.title}`,
          file: 'mindspace/Infra/diagrams/arch-1.diagram.json',
          displayMode: 'inline',
          childLayerId: null,
          targetLayerId: null,
          noteRelPath: 'mindspace/Infra/diagrams/arch-1.diagram.json',
          linkedNoteId: null,
          linkedFromNodeId: null,
          zIndex: 1,
          showGhostPreview: false,
          ghostPreview: false,
          extra: {
            adstraticaKind: 'diagram',
            diagramPath: 'mindspace/Infra/diagrams/arch-1.diagram.json',
          },
          diagramDoc: doc,
          createdAtMs: now,
          updatedAtMs: now,
        };
        nodesState = [...nodesState, newNode];
        return jsonResponse(
          {
            id: newNode.id,
            node: newNode,
            diagram: doc,
            relPath: newNode.file,
          },
          201,
        );
      }
      if (url.includes('/api/v1/mindspace/nodes/diag-node-1') && method === 'PATCH') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as Partial<MindspaceNode>;
        nodesState = nodesState.map((n) => (n.id === 'diag-node-1' ? { ...n, ...patch } : n));
        return jsonResponse({ node: nodesState[0], id: 'diag-node-1' });
      }
      if (url.includes('/api/v1/mindspace/diagrams/diag-node-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { doc: AdstraticaDiagramDoc };
        nodesState = nodesState.map((n) =>
          n.id === 'diag-node-1'
            ? { ...n, label: body.doc.title, diagramDoc: body.doc }
            : n,
        );
        return jsonResponse({
          id: 'diag-node-1',
          node: nodesState[0],
          diagram: body.doc,
          relPath: nodesState[0]?.file,
        });
      }
      if (url.includes('/api/v1/mindspace/znotes') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          targetType?: FloatingZNote['targetType'];
          targetId?: string;
          text?: string;
        };
        const zn: FloatingZNote = {
          id: `zn-${zNotesState.length + 1}`,
          layerId: layer.id,
          targetType: body.targetType ?? 'node',
          targetId: body.targetId ?? 'diag-node-1',
          x: 180,
          y: 180,
          width: 220,
          height: 120,
          zIndex: 15,
          content: body.text ?? 'New addendum note',
          text: body.text ?? 'New addendum note',
          color: '#FEF08A',
          isVisible: true,
          visible: true,
          createdAtMs: now,
          updatedAtMs: now,
        };
        zNotesState = [...zNotesState, zn];
        return jsonResponse({ note: zn, id: zn.id }, 201);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MindspaceWorkspace />);

    // 1. Click "New Diagram" toolbar action
    const newDiagBtn = await screen.findByTestId('mindspace-new-diagram-btn');
    fireEvent.click(newDiagBtn);

    const cardEl = await screen.findByTestId('mindspace-node-diag-node-1');
    expect(cardEl).toHaveAttribute('data-display-mode', 'inline');
    expect(within(cardEl).getByText(/IT Diagram · 0 shapes/)).toBeInTheDocument();

    // 2. Switch display modes: Sticky -> Full File -> Inline
    fireEvent.click(within(cardEl).getByRole('button', { name: 'Sticky' }));
    await waitFor(() => {
      expect(screen.getByTestId('mindspace-node-diag-node-1')).toHaveAttribute(
        'data-display-mode',
        'sticky',
      );
    });

    fireEvent.click(within(cardEl).getByRole('button', { name: 'Full File' }));
    const fullFilePane = await screen.findByTestId('mindspace-fullfile-pane');
    expect(within(fullFilePane).getByTestId('fullfile-diagram-diag-node-1')).toBeInTheDocument();

    // 3. Attach a Floating Z-Note addendum on top of the diagram card
    fireEvent.click(within(cardEl).getByLabelText('Add Z-Note'));
    expect(await screen.findByText('New addendum note')).toBeInTheDocument();

    // 4. Double-click diagram card to open DiagramEditor, add a Router shape, and save
    fireEvent.doubleClick(cardEl);
    const editor = await screen.findByTestId('adstratica-diagram-editor');
    fireEvent.click(within(editor).getByTestId('stencil-item-router'));
    fireEvent.change(within(editor).getByTestId('diagram-title-input'), {
      target: { value: 'Core Edge Routing' },
    });
    fireEvent.click(within(editor).getByTestId('diagram-save-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('adstratica-diagram-editor')).toBeNull();
    });
    expect(
      within(screen.getByTestId('mindspace-node-diag-node-1')).getByText(/IT Diagram · 1 shapes/),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('mindspace-node-diag-node-1')).getByText('Core Edge Routing'),
    ).toBeInTheDocument();
  });
});
