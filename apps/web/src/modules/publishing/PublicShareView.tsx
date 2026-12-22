import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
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
        minHeight: node.height,
        zIndex: node.zIndex,
        backgroundColor: 'var(--bg-surface)',
        borderColor: node.color ?? 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
      className="flex flex-col rounded-xl border shadow-lg"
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
        <span className="truncate font-semibold">{node.label || node.id}</span>
        <span
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {node.calendarCard
            ? 'Calendar'
            : node.diagramSvg
              ? 'Diagram'
              : node.manimSnapshot
                ? 'Manim'
                : node.displayMode}
        </span>
      </div>

      <div className="flex-1 space-y-2 p-3 text-xs">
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
            className="prose prose-sm max-w-none break-words"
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
  const maxX = payload.nodes.reduce((m, n) => Math.max(m, n.x + n.width + 120), 1000);
  const maxY = payload.nodes.reduce((m, n) => Math.max(m, n.y + n.height + 120), 700);

  return (
    <div
      data-testid="public-share-view"
      className="flex min-h-screen flex-col"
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
              className="rounded-full border px-2 py-0.5 text-[10px] font-medium"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              Read-Only · {payload.layerName}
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
            onClick={() => setZoom((z) => Math.max(0.3, Math.round((z - 0.15) * 100) / 100))}
            className="p-0.5"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setZoom(1)} className="px-1.5 text-[11px]">
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.15) * 100) / 100))}
            className="p-0.5"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      <main className="relative flex-1 overflow-auto p-4">
        <div
          style={{
            position: 'relative',
            width: maxX * zoom,
            height: maxY * zoom,
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: maxX,
              height: maxY,
              transform: `scale(${zoom})`,
              transformOrigin: '0 0',
            }}
          >
            {/* Edges */}
            <svg
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: maxX,
                height: maxY,
                pointerEvents: 'none',
              }}
            >
              {payload.edges.map((edge) => {
                const from = nodeById.get(edge.fromNode);
                const to = nodeById.get(edge.toNode);
                if (!from || !to) return null;
                const x1 = from.x + from.width / 2;
                const y1 = from.y + from.height / 2;
                const x2 = to.x + to.width / 2;
                const y2 = to.y + to.height / 2;
                const mx = (x1 + x2) / 2;
                const my = (y1 + y2) / 2;
                return (
                  <g key={edge.id}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={edge.color ?? '#64748b'}
                      strokeWidth={2}
                    />
                    {edge.label && (
                      <text
                        x={mx}
                        y={my - 6}
                        fontSize={11}
                        fill="#94a3b8"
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
          </div>
        </div>
      </main>
    </div>
  );
}
