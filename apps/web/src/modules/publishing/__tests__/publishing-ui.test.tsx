import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  MindspaceLayer,
  PublicSharePayloadDto,
  PublishedShareRecord,
} from '@adstratica/shared';
import { App } from '../../../App';
import { setAuthToken } from '../../../api/tokenStorage';
import { MindspaceWorkspace } from '../../mindspace/components/MindspaceWorkspace';
import { PublicShareView } from '../PublicShareView';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeLayer(id: string, name: string): MindspaceLayer {
  const now = Date.now();
  return {
    id,
    name,
    parentLayerId: null,
    parentId: null,
    folderPath: '',
    folder: '',
    canvasRelPath: `mindspace/${id}.canvas`,
    sortOrder: 0,
    globalNotesVisible: true,
    createdAtMs: now,
    updatedAtMs: now,
  };
}

function makeShareRecord(overrides?: Partial<PublishedShareRecord>): PublishedShareRecord {
  const now = Date.now();
  return {
    id: 'share_1',
    slug: 'pub-slug-1234567890abcdef',
    layerId: 'layer_1',
    title: 'Shared Architecture',
    description: 'Read-only layer',
    isPublished: true,
    requirePassphrase: false,
    allowFloatingNotes: true,
    includeCalendarCards: true,
    includeDiagrams: true,
    includeManimSnapshots: true,
    expiresAtMs: null,
    viewCount: 3,
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  };
}

describe('Publishing & Sharing UI (Track 1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    window.location.hash = '#/mindspace';
  });

  it('opens ShareLayerModal from MindspaceWorkspace and creates/updates/revokes a share', async () => {
    setAuthToken('ads_owner_test_token');
    const layer = makeLayer('layer_1', 'Root Architecture');
    let shares: PublishedShareRecord[] = [];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.endsWith('/api/v1/mindspace/layers?ensureDefault=1')) {
        return jsonResponse({ layers: [layer] });
      }
      if (url.endsWith('/api/v1/vault/notes')) {
        return jsonResponse({ notes: [] });
      }
      if (url.endsWith('/api/v1/mindspace/layers/layer_1')) {
        return jsonResponse({
          layer,
          breadcrumbs: [layer],
          nodes: [],
          edges: [],
          links: [],
          ghostPreviews: [],
          drawings: [],
          notes: [],
          calendarLinks: [],
        });
      }
      if (url.includes('/api/v1/publishing/shares') && method === 'GET') {
        return jsonResponse({ shares });
      }
      if (url.endsWith('/api/v1/publishing/shares') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { title?: string; passphrase?: string };
        const created = makeShareRecord({
          title: body.title || layer.name,
          requirePassphrase: Boolean(body.passphrase),
        });
        shares = [created];
        return jsonResponse({ share: created, id: created.id }, 201);
      }
      if (url.endsWith('/api/v1/publishing/shares/share_1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Partial<PublishedShareRecord>;
        shares = shares.map((s) => ({ ...s, ...body }));
        return jsonResponse({ share: shares[0], id: 'share_1' });
      }
      if (url.endsWith('/api/v1/publishing/shares/share_1') && method === 'DELETE') {
        shares = [];
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });

    render(<MindspaceWorkspace />);

    const shareBtn = await screen.findByTestId('mindspace-share-btn');
    await waitFor(() => expect((shareBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(shareBtn);

    const modal = await screen.findByTestId('share-layer-modal');
    expect(modal).toBeTruthy();

    fireEvent.change(screen.getByTestId('share-title-input'), {
      target: { value: 'My Public Layer' },
    });
    fireEvent.click(screen.getByTestId('share-create-btn'));

    const urlInput = (await screen.findByTestId('share-public-url-input')) as HTMLInputElement;
    expect(urlInput.value).toContain('#/share/pub-slug-1234567890abcdef');

    fireEvent.click(screen.getByTestId('share-toggle-published-btn'));
    await waitFor(() =>
      expect(screen.getByText('Unpublished (Paused)')).toBeTruthy(),
    );

    fireEvent.click(screen.getByTestId('share-revoke-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('share-create-btn')).toBeTruthy(),
    );
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('routes #/share/:slug directly to PublicShareView outside AuthGate without owner auth', async () => {
    window.location.hash = '#/share/demo-public-slug';

    const payload: PublicSharePayloadDto = {
      slug: 'demo-public-slug',
      title: 'Anonymous Public Snapshot',
      description: 'Contains calendar, diagram, manim, and visible z-note',
      publishedAtMs: Date.now(),
      updatedAtMs: Date.now(),
      layerName: 'Public Layer',
      nodes: [
        {
          id: 'n_cal',
          type: 'text',
          x: 40,
          y: 40,
          width: 300,
          height: 180,
          color: '#6366f1',
          displayMode: 'sticky',
          label: 'Release Review',
          htmlContent: '',
          calendarCard: {
            title: 'Release Review',
            badgeLabel: 'Activity (EVENT)',
            startDateIso: '2026-12-22',
            endDateIso: null,
            startTimeText: '14:00',
            endTimeText: '15:00',
            isAllDay: false,
            location: 'War Room',
            status: 'active',
            completed: false,
            isArchived: false,
            colorHex: '#6366f1',
          },
          zIndex: 1,
        },
        {
          id: 'n_diag',
          type: 'file',
          x: 380,
          y: 40,
          width: 340,
          height: 220,
          color: '#0891b2',
          displayMode: 'inline',
          label: 'Infra Diagram',
          htmlContent: '',
          diagramSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect x="10" y="10" width="80" height="40" /></svg>',
          zIndex: 1,
        },
        {
          id: 'n_manim',
          type: 'text',
          x: 40,
          y: 260,
          width: 340,
          height: 220,
          color: '#7c3aed',
          displayMode: 'inline',
          label: 'Manim Scene',
          htmlContent: '',
          manimSnapshot: {
            sceneName: 'OrbitScene',
            quality: 'ql',
            format: 'mp4',
            posterDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          },
          zIndex: 1,
        },
      ],
      edges: [],
      drawings: [],
      zNotes: [
        {
          id: 'zn_1',
          targetType: 'node',
          targetId: 'n_cal',
          x: 60,
          y: 200,
          width: 200,
          height: 100,
          zIndex: 10,
          htmlContent: '<p>Visible Z-note</p>',
          color: '#FEF08A',
        },
      ],
      crossLayerLinks: [],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      // Must NOT send Authorization header and must NOT hit /api/v1/auth/*
      expect(url).not.toContain('/api/v1/auth/');
      const headers = new Headers(init?.headers);
      expect(headers.has('Authorization')).toBe(false);

      if (url.endsWith('/api/v1/public/shares/demo-public-slug')) {
        return jsonResponse(payload);
      }
      return jsonResponse({ error: 'Not found' }, 404);
    });

    render(<App />);

    expect(await screen.findByTestId('public-share-view')).toBeTruthy();
    expect(screen.getByText('Anonymous Public Snapshot')).toBeTruthy();
    expect(screen.getByTestId('public-share-calendar-n_cal')).toBeTruthy();
    expect(screen.getByTestId('public-share-diagram-n_diag')).toBeTruthy();
    expect(screen.getByTestId('public-share-manim-n_manim')).toBeTruthy();
    expect(screen.getByTestId('public-share-znote-zn_1')).toBeTruthy();
    expect(screen.queryByText('Owner Sign In')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('handles passphrase-protected PublicShareView unlock flow without owner auth', async () => {
    let unlocked = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/public/shares/locked-slug')) {
        return jsonResponse({ error: 'Passphrase required', code: 'PASSPHRASE_REQUIRED' }, 401);
      }
      if (url.endsWith('/api/v1/public/shares/locked-slug/unlock')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { passphrase?: string };
        if (body.passphrase !== 'open-sesame') {
          return jsonResponse({ error: 'Invalid share passphrase', code: 'INVALID_PASSPHRASE' }, 403);
        }
        unlocked = true;
        return jsonResponse({
          slug: 'locked-slug',
          title: 'Unlocked Layer',
          description: '',
          publishedAtMs: Date.now(),
          updatedAtMs: Date.now(),
          layerName: 'Secret Layer',
          nodes: [],
          edges: [],
          drawings: [],
          zNotes: [],
          crossLayerLinks: [],
        } satisfies PublicSharePayloadDto);
      }
      return jsonResponse({ error: 'Not found' }, 404);
    });

    render(<PublicShareView slug="locked-slug" />);

    const input = await screen.findByTestId('public-share-passphrase-input');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.submit(screen.getByTestId('public-share-passphrase-form'));

    expect(await screen.findByText('Invalid share passphrase')).toBeTruthy();

    fireEvent.change(screen.getByTestId('public-share-passphrase-input'), {
      target: { value: 'open-sesame' },
    });
    fireEvent.submit(screen.getByTestId('public-share-passphrase-form'));

    expect(await screen.findByTestId('public-share-view')).toBeTruthy();
    expect(screen.getByText('Unlocked Layer')).toBeTruthy();
    expect(unlocked).toBe(true);
  });
});
