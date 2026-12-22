import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import DOMPurify from 'dompurify';
import 'katex/dist/katex.min.css';
import {
  AlertTriangle,
  Calendar,
  ExternalLink,
  Film,
  Globe,
  Link2,
  Lock,
  MapPin,
  Maximize2,
  Network,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  PublicShareCalendarCardDto,
  PublicShareNodeDto,
  PublicSharePayloadDto,
} from '@adstratica/shared';
import { fetchPublicShare, PublicShareApiError } from './api';
import {
  ReadOnlyShareCanvas,
  rectExitPoint,
  type CanvasRect,
  type ReadOnlyShareCanvasHandle,
} from './ReadOnlyShareCanvas';

const DEFAULT_EDGE_COLOR = '#64748b';

/** Same markdown styling as the Mind Space MarkdownLatexRenderer, plus the publish-only classes. */
const SHARE_MARKDOWN_CLASS = [
  'space-y-2 text-sm leading-relaxed break-words',
  '[&_h1]:text-lg [&_h1]:font-bold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold',
  '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5',
  '[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:opacity-85',
  '[&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:px-2 [&_td]:py-1',
  '[&_a]:underline [&_a]:text-[var(--accent)] [&_hr]:my-2 [&_hr]:border-[var(--border-subtle)]',
  '[&_code]:rounded [&_code]:bg-[var(--bg-elevated)] [&_code]:px-1 [&_code]:text-[0.85em]',
  '[&_.wikilink]:font-medium [&_.wikilink]:text-[var(--accent)]',
  '[&_.code-card]:rounded-lg [&_.code-card]:border [&_.code-card]:border-[var(--border-subtle)] [&_.code-card]:p-2 [&_.code-card_pre]:overflow-x-auto [&_.code-card_pre]:text-[11px]',
  '[&_.code-lang]:mb-1 [&_.code-lang]:text-[10px] [&_.code-lang]:uppercase [&_.code-lang]:text-[var(--text-muted)]',
  '[&_.share-omitted]:rounded-lg [&_.share-omitted]:border [&_.share-omitted]:border-dashed [&_.share-omitted]:border-[var(--border-subtle)] [&_.share-omitted]:px-3 [&_.share-omitted]:py-2 [&_.share-omitted]:text-[11px] [&_.share-omitted]:text-[var(--text-muted)]',
].join(' ');

export interface PublicShareViewProps {
  slug: string;
}

function sanitizeClientHtml(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'style', 'foreignObject'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur'],
    ALLOW_DATA_ATTR: true,
    ALLOWED_URI_REGEXP:
      /^(?:(?:https?|mailto):|data:image\/(?:png|jpeg|jpg|gif|webp);base64,|#)/i,
  });
}

function sanitizeClientSvg(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'animate', 'set', 'image', 'use'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'href', 'xlink:href'],
    ALLOW_DATA_ATTR: true,
  });
}

function CalendarCardPreview({ card }: { card: PublicShareCalendarCardDto }) {
  return (
    <div
      className="space-y-1.5 rounded-lg border p-2.5 text-xs"
      style={{
        borderColor: card.colorHex ?? 'var(--border-subtle)',
        backgroundColor: 'var(--bg-elevated)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
          style={{
            backgroundColor: card.isArchived ? 'rgba(148,163,184,0.2)' : 'rgba(99,102,241,0.16)',
            color: card.isArchived ? 'var(--text-muted)' : 'var(--accent)',
          }}
        >
          <Calendar className="h-3 w-3" />
          {card.isArchived ? 'Archived/Deleted Event' : card.badgeLabel}
        </span>
        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {card.isArchived ? 'Archived' : card.completed ? 'Completed' : 'Scheduled'}
        </span>
      </div>
      <div className={`font-semibold ${card.completed ? 'line-through opacity-70' : ''}`}>
        {card.title}
      </div>
      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {card.startDateIso || 'Unscheduled'}
        {card.endDateIso && card.endDateIso !== card.startDateIso ? ` → ${card.endDateIso}` : ''}
        {card.isAllDay
          ? ' · All day'
          : card.startTimeText
            ? ` · ${card.startTimeText}${card.endTimeText ? `–${card.endTimeText}` : ''}`
            : ''}
      </div>
      {card.location && (
        <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{card.location}</span>
        </div>
      )}
      {card.notes && (
        <div className="whitespace-pre-wrap text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {card.notes}
        </div>
      )}
    </div>
  );
}

function PublicShareNodeCard({
  node,
  crossLinks,
}: {
  node: PublicShareNodeDto;
  crossLinks: PublicSharePayloadDto['crossLayerLinks'];
}) {
  const safeHtml = useMemo(
    () => (node.htmlContent ? sanitizeClientHtml(node.htmlContent) : ''),
    [node.htmlContent],
  );
  const safeSvg = useMemo(
    () => (node.diagramSvg ? sanitizeClientSvg(node.diagramSvg) : ''),
    [node.diagramSvg],
  );
  const attachedLinks = crossLinks.filter((l) => l.sourceNodeId === node.id);

  return (
    <article
      data-testid={`public-share-node-${node.id}`}
      style={{
        position: 'absolute',
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        zIndex: node.zIndex,
        backgroundColor: 'var(--bg-surface)',
        borderColor: node.color ?? 'var(--border-subtle)',
        borderWidth: node.color ? 2 : 1,
        color: 'var(--text-primary)',
      }}
      className="flex flex-col overflow-hidden rounded-xl border shadow-lg"
    >
      <div
        className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-elevated)',
          borderTopLeftRadius: '0.75rem',
          borderTopRightRadius: '0.75rem',
        }}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {node.color && (
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: node.color }}
            />
          )}
          <span className="truncate font-semibold">{node.label || node.id}</span>
        </span>
        {(node.calendarCard || node.diagramSvg || node.manimSnapshot) && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
            style={{ color: 'var(--text-muted)' }}
          >
            {node.calendarCard ? 'Calendar' : node.diagramSvg ? 'Diagram' : 'Manim'}
          </span>
        )}
      </div>

      <div
        data-share-scroll="1"
        className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3 text-xs"
      >
        {node.calendarCard ? (
          <div data-testid={`public-share-calendar-${node.id}`}>
            <CalendarCardPreview card={node.calendarCard} />
          </div>
        ) : node.diagramSvg ? (
          <div data-testid={`public-share-diagram-${node.id}`} className="space-y-1.5">
            <div className="inline-flex items-center gap-1 text-[10px] font-semibold" style={{ color: '#0891b2' }}>
              <Network className="h-3 w-3" />
              IT Architecture Diagram
            </div>
            <div
              className="overflow-hidden rounded-lg border bg-white p-1"
              style={{ borderColor: 'var(--border-subtle)' }}
              dangerouslySetInnerHTML={{ __html: safeSvg }}
            />
          </div>
        ) : node.manimSnapshot ? (
          <div data-testid={`public-share-manim-${node.id}`} className="space-y-1.5">
            <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-400">
              <Film className="h-3 w-3" />
              Manim Snapshot · {node.manimSnapshot.sceneName} ({node.manimSnapshot.quality}/{node.manimSnapshot.format})
            </div>
            {node.manimSnapshot.posterDataUrl ? (
              <img
                src={node.manimSnapshot.posterDataUrl}
                alt={`Manim snapshot: ${node.manimSnapshot.sceneName}`}
                className="max-h-64 w-full rounded-lg border object-contain bg-slate-950"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            ) : (
              <div
                className="rounded-lg border px-3 py-4 text-center text-[11px]"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-muted)',
                }}
              >
                Static snapshot unavailable (scene not yet rendered)
              </div>
            )}
          </div>
        ) : (
          <div
            className={SHARE_MARKDOWN_CLASS}
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        )}

        {node.linkedCalendarCards && node.linkedCalendarCards.length > 0 && (
          <div className="space-y-1 border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
              Linked Calendar Events
            </div>
            {node.linkedCalendarCards.map((c, idx) => (
              <CalendarCardPreview key={`${node.id}-cal-${idx}`} card={c} />
            ))}
          </div>
        )}

        {attachedLinks.length > 0 && (
          <div className="flex flex-wrap gap-1.5 border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
            {attachedLinks.map((link) => (
              <a
                key={link.id}
                href={`#/share/${encodeURIComponent(link.targetShareSlug)}`}
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium hover:underline"
                style={{
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                }}
              >
                <Link2 className="h-2.5 w-2.5" />
                {link.label || 'Linked Shared Layer'}
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

export function PublicShareView({ slug }: PublicShareViewProps) {
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<PublicSharePayloadDto | null>(null);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [passphraseInput, setPassphraseInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const canvasRef = useRef<ReadOnlyShareCanvasHandle | null>(null);

  const loadShare = useCallback(
    async (passphrase?: string) => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchPublicShare(slug, passphrase);
        setPayload(data);
        setNeedsPassphrase(false);
      } catch (err) {
        if (err instanceof PublicShareApiError) {
          if (err.code === 'PASSPHRASE_REQUIRED' || err.code === 'INVALID_PASSPHRASE') {
            setNeedsPassphrase(true);
            setPayload(null);
            if (err.code === 'INVALID_PASSPHRASE') {
              setError(err.message);
            }
          } else if (err.status === 429) {
            const wait = err.retryAfterSec ? ` Try again in ${err.retryAfterSec}s.` : '';
            setError(`${err.message}${wait}`);
          } else {
            setNeedsPassphrase(false);
            setPayload(null);
            setError(err.message);
          }
        } else {
          setError(err instanceof Error ? err.message : 'Unable to load shared layer');
        }
      } finally {
        setLoading(false);
      }
    },
    [slug],
  );

  useEffect(() => {
    setPassphraseInput('');
    void loadShare();
  }, [loadShare]);

  const handleUnlock = (e: FormEvent) => {
    e.preventDefault();
    void loadShare(passphraseInput);
  };

  if (loading && !payload && !needsPassphrase) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="text-sm" style={{ color: 'var(--text-muted)' }}>
          Loading shared Mind Space layer...
        </div>
      </div>
    );
  }

  if (needsPassphrase) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div
          className="w-full max-w-md rounded-2xl border p-6 shadow-xl"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="mb-4 flex items-center gap-2.5">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-xl text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold">Protected Shared Layer</h1>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Enter the share passphrase to view this read-only snapshot.
              </p>
            </div>
          </div>

          <form
            data-testid="public-share-passphrase-form"
            onSubmit={handleUnlock}
            className="space-y-3"
          >
            {error && (
              <div
                role="alert"
                className="rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
              >
                {error}
              </div>
            )}
            <input
              type="password"
              required
              autoFocus
              aria-label="Share passphrase"
              data-testid="public-share-passphrase-input"
              placeholder="Passphrase"
              value={passphraseInput}
              onChange={(e) => setPassphraseInput(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm outline-none"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            />
            <button
              type="submit"
              disabled={loading}
              data-testid="public-share-unlock-btn"
              className="w-full rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {loading ? 'Verifying...' : 'Unlock Shared Layer'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div
          data-testid="public-share-error"
          role="alert"
          className="w-full max-w-md rounded-2xl border p-6 text-center shadow-xl"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <AlertTriangle className="mx-auto mb-3 h-8 w-8" style={{ color: 'var(--danger)' }} />
          <h1 className="text-base font-semibold">Shared Layer Unavailable</h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            {error || 'This shared link may have expired or been revoked.'}
          </p>
        </div>
      </div>
    );
  }

  const nodeById = new Map(payload.nodes.map((n) => [n.id, n]));
  const edgeColors = [...new Set(payload.edges.map((e) => e.color ?? DEFAULT_EDGE_COLOR))];
  const contentRects: CanvasRect[] = [
    ...payload.nodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    ...payload.zNotes.map((z) => ({ x: z.x, y: z.y, width: z.width, height: z.height })),
  ];

  return (
    <div
      data-testid="public-share-view"
      className="flex h-[100dvh] flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <header
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <h1 className="truncate text-base font-semibold">{payload.title}</h1>
            <span
              className="shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              Read-Only<span className="hidden sm:inline"> · {payload.layerName}</span>
            </span>
          </div>
          {payload.description && (
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {payload.description}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1 rounded border px-1.5 py-1 text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => canvasRef.current?.zoomBy(1 / 1.2)}
            className="p-0.5"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Reset zoom to 100%"
            title="Reset to 100% (0)"
            onClick={() => canvasRef.current?.resetZoom()}
            className="min-w-[3rem] px-1.5 text-[11px] tabular-nums"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => canvasRef.current?.zoomBy(1.2)}
            className="p-0.5"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <span className="mx-0.5 h-4 w-px" style={{ backgroundColor: 'var(--border-subtle)' }} />
          <button
            type="button"
            aria-label="Fit to view"
            title="Fit everything in view (F)"
            data-testid="public-share-fit-btn"
            onClick={() => canvasRef.current?.fit()}
            className="inline-flex items-center gap-1 px-1 text-[11px]"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Fit
          </button>
        </div>
      </header>

      <main className="relative flex min-h-0 flex-1 flex-col">
        <ReadOnlyShareCanvas ref={canvasRef} contentRects={contentRects} onViewportChange={(vp) => setZoom(vp.zoom)}>
            {/* Edges */}
            <svg
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: 1,
                height: 1,
                overflow: 'visible',
                pointerEvents: 'none',
                zIndex: 0,
              }}
            >
              <defs>
                {edgeColors.map((color, i) => (
                  <marker
                    key={color}
                    id={`public-share-edge-arrow-${i}`}
                    viewBox="0 0 10 10"
                    markerWidth="9"
                    markerHeight="9"
                    refX="9"
                    refY="5"
                    orient="auto-start-reverse"
                    markerUnits="userSpaceOnUse"
                  >
                    <path d="M0,0 L10,5 L0,10 z" fill={color} />
                  </marker>
                ))}
              </defs>
              {payload.edges.map((edge) => {
                const from = nodeById.get(edge.fromNode);
                const to = nodeById.get(edge.toNode);
                if (!from || !to) return null;
                const fc = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
                const tc = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
                // Stop lines at the card borders so arrowheads stay visible
                const p1 = rectExitPoint(from, tc.x, tc.y);
                const p2 = rectExitPoint(to, fc.x, fc.y);
                const mx = (p1.x + p2.x) / 2;
                const my = (p1.y + p2.y) / 2;
                const stroke = edge.color ?? DEFAULT_EDGE_COLOR;
                const arrow = `url(#public-share-edge-arrow-${edgeColors.indexOf(stroke)})`;
                return (
                  <g key={edge.id} data-testid={`public-share-edge-${edge.id}`}>
                    <line
                      x1={p1.x}
                      y1={p1.y}
                      x2={p2.x}
                      y2={p2.y}
                      stroke={stroke}
                      strokeWidth={2}
                      markerEnd={edge.toEnd !== 'none' ? arrow : undefined}
                      markerStart={edge.fromEnd === 'arrow' ? arrow : undefined}
                    />
                    {edge.label && (
                      <text
                        x={mx}
                        y={my - 6}
                        fontSize={12}
                        fontWeight={600}
                        fill="#cbd5e1"
                        stroke="var(--bg-canvas, #0f172a)"
                        strokeWidth={4}
                        paintOrder="stroke"
                        textAnchor="middle"
                      >
                        {edge.label}
                      </text>
                    )}
                  </g>
                );
              })}

              {payload.drawings.map((d) => {
                const pts = d.points.map((p) => `${p.x},${p.y}`).join(' ');
                if (!pts) return null;
                return (
                  <polyline
                    key={d.id}
                    points={pts}
                    fill="none"
                    stroke={d.color}
                    strokeWidth={d.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={d.opacity}
                  />
                );
              })}
            </svg>

            {/* Nodes */}
            {payload.nodes.map((node) => (
              <PublicShareNodeCard
                key={node.id}
                node={node}
                crossLinks={payload.crossLayerLinks}
              />
            ))}

            {/* Visible Floating Z-Notes */}
            {payload.zNotes.map((zn) => (
              <div
                key={zn.id}
                data-testid={`public-share-znote-${zn.id}`}
                style={{
                  position: 'absolute',
                  left: zn.x,
                  top: zn.y,
                  width: zn.width,
                  minHeight: zn.height,
                  zIndex: zn.zIndex + 20,
                  backgroundColor: zn.color || '#FEF08A',
                  color: '#0f172a',
                }}
                className="rounded-lg border border-amber-400/70 p-2.5 text-xs shadow-md"
                dangerouslySetInnerHTML={{ __html: sanitizeClientHtml(zn.htmlContent) }}
              />
            ))}
        </ReadOnlyShareCanvas>
        <div
          className="pointer-events-none absolute bottom-3 left-1/2 max-w-[calc(100%-1.5rem)] -translate-x-1/2 truncate whitespace-nowrap rounded-full border px-3 py-1 text-[11px] shadow"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          Read-only · drag to pan · scroll or pinch to zoom
        </div>
      </main>
    </div>
  );
}
