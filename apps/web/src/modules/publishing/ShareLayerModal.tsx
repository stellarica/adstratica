import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Lock,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import type { PublishedShareRecord } from '@adstratica/shared';
import { buildPublicShareHashUrl, publishingApi } from './api';

export interface ShareLayerModalProps {
  isOpen: boolean;
  layerId: string;
  layerName: string;
  onClose: () => void;
}

export function ShareLayerModal({
  isOpen,
  layerId,
  layerName,
  onClose,
}: ShareLayerModalProps) {
  const [shares, setShares] = useState<PublishedShareRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [title, setTitle] = useState(layerName);
  const [description, setDescription] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [clearPassphrase, setClearPassphrase] = useState(false);
  const [allowFloatingNotes, setAllowFloatingNotes] = useState(true);
  const [includeCalendarCards, setIncludeCalendarCards] = useState(true);
  const [includeDiagrams, setIncludeDiagrams] = useState(true);
  const [includeManimSnapshots, setIncludeManimSnapshots] = useState(true);
  const [expiryHours, setExpiryHours] = useState<string>('');

  const activeShare = shares[0] ?? null;

  useEffect(() => {
    if (!isOpen || !layerId) return;
    let active = true;
    setLoading(true);
    setError(null);
    void publishingApi
      .listShares(layerId)
      .then((res) => {
        if (!active) return;
        setShares(res.shares);
        const first = res.shares[0];
        if (first) {
          setTitle(first.title);
          setDescription(first.description);
          setAllowFloatingNotes(first.allowFloatingNotes);
          setIncludeCalendarCards(first.includeCalendarCards);
          setIncludeDiagrams(first.includeDiagrams);
          setIncludeManimSnapshots(first.includeManimSnapshots);
        } else {
          setTitle(layerName);
          setDescription('');
          setAllowFloatingNotes(true);
          setIncludeCalendarCards(true);
          setIncludeDiagrams(true);
          setIncludeManimSnapshots(true);
        }
        setPassphrase('');
        setClearPassphrase(false);
        setExpiryHours('');
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load shares');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, layerId, layerName]);

  if (!isOpen) return null;

  const parseExpiresAtMs = (): number | null | undefined => {
    const trimmed = expiryHours.trim();
    if (!trimmed) return undefined;
    const hours = Number(trimmed);
    if (!Number.isFinite(hours) || hours <= 0) {
      throw new Error('Expiry must be a positive number of hours');
    }
    return Date.now() + Math.round(hours * 3600_000);
  };

  const handleCreate = async () => {
    setSaving(true);
    setError(null);
    try {
      const expiresAtMs = parseExpiresAtMs();
      const res = await publishingApi.createShare({
        layerId,
        title: title.trim() || layerName,
        description: description.trim(),
        ...(passphrase ? { passphrase } : {}),
        allowFloatingNotes,
        includeCalendarCards,
        includeDiagrams,
        includeManimSnapshots,
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
      });
      setShares((prev) => [res.share, ...prev]);
      setPassphrase('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish layer');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateActive = async (isPublishedOverride?: boolean) => {
    if (!activeShare) return;
    setSaving(true);
    setError(null);
    try {
      const expiresAtMs = parseExpiresAtMs();
      const res = await publishingApi.updateShare(activeShare.id, {
        title: title.trim() || activeShare.title,
        description: description.trim(),
        ...(isPublishedOverride !== undefined ? { isPublished: isPublishedOverride } : {}),
        allowFloatingNotes,
        includeCalendarCards,
        includeDiagrams,
        includeManimSnapshots,
        ...(clearPassphrase ? { passphrase: null } : passphrase ? { passphrase } : {}),
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
      });
      setShares((prev) => prev.map((s) => (s.id === res.share.id ? res.share : s)));
      setPassphrase('');
      setClearPassphrase(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update share settings');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setSaving(true);
    setError(null);
    try {
      await publishingApi.deleteShare(id);
      setShares((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke share');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLink = async (share: PublishedShareRecord) => {
    const url = buildPublicShareHashUrl(share.slug);
    try {
      await navigator.clipboard?.writeText(url);
    } catch {
      // clipboard unavailable in non-secure / test contexts
    }
    setCopiedId(share.id);
    setTimeout(() => setCopiedId((cur) => (cur === share.id ? null : cur)), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Publish & Share Layer"
        data-testid="share-layer-modal"
        className="w-full max-w-lg rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2">
            <Share2 className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <div>
              <h3 className="text-sm font-semibold">Publish &amp; Share Layer</h3>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Sanitized read-only snapshot for {layerName}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close share modal">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          {error && (
            <div
              role="alert"
              className="rounded-lg border px-3 py-2 text-xs"
              style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
              Loading share configuration...
            </div>
          ) : (
            <>
              {activeShare && (
                <div
                  className="rounded-lg border p-3 space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <Globe
                        className="h-3.5 w-3.5"
                        style={{
                          color: activeShare.isPublished ? 'var(--success)' : 'var(--text-muted)',
                        }}
                      />
                      {activeShare.isPublished ? 'Published (Public Read-Only)' : 'Unpublished (Paused)'}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Views: {activeShare.viewCount}
                      {activeShare.requirePassphrase ? ' · Passphrase protected' : ''}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      aria-label="Public share URL"
                      data-testid="share-public-url-input"
                      value={buildPublicShareHashUrl(activeShare.slug)}
                      className="flex-1 rounded border px-2 py-1 font-mono text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    />
                    <button
                      type="button"
                      data-testid="share-copy-url-btn"
                      onClick={() => void handleCopyLink(activeShare)}
                      className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {copiedId === activeShare.id ? (
                        <>
                          <Check className="h-3 w-3" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
                        </>
                      )}
                    </button>
                    <a
                      href={`#/share/${encodeURIComponent(activeShare.slug)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border px-2 py-1 font-medium"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open
                    </a>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="share-title" className="mb-1 block text-[11px] font-medium">
                  Public Title
                </label>
                <input
                  id="share-title"
                  data-testid="share-title-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded border px-2.5 py-1.5"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </div>

              <div>
                <label htmlFor="share-description" className="mb-1 block text-[11px] font-medium">
                  Description (optional)
                </label>
                <textarea
                  id="share-description"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Read-only architecture & notes overview..."
                  className="w-full rounded border px-2.5 py-1.5"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="share-allow-notes-checkbox"
                    checked={allowFloatingNotes}
                    onChange={(e) => setAllowFloatingNotes(e.target.checked)}
                  />
                  <span>Include visible Z-notes</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="share-include-calendar-checkbox"
                    checked={includeCalendarCards}
                    onChange={(e) => setIncludeCalendarCards(e.target.checked)}
                  />
                  <span>Include Calendar cards</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="share-include-diagrams-checkbox"
                    checked={includeDiagrams}
                    onChange={(e) => setIncludeDiagrams(e.target.checked)}
                  />
                  <span>Include IT Diagrams</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    data-testid="share-include-manim-checkbox"
                    checked={includeManimSnapshots}
                    onChange={(e) => setIncludeManimSnapshots(e.target.checked)}
                  />
                  <span>Include Manim snapshots</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="share-passphrase" className="mb-1 flex items-center gap-1 text-[11px] font-medium">
                    <Lock className="h-3 w-3" />
                    {activeShare?.requirePassphrase ? 'New Passphrase (optional)' : 'Passphrase (optional)'}
                  </label>
                  <input
                    id="share-passphrase"
                    type="password"
                    data-testid="share-passphrase-input"
                    value={passphrase}
                    disabled={clearPassphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder={activeShare?.requirePassphrase ? 'Leave blank to keep existing' : 'Optional access passphrase'}
                    className="w-full rounded border px-2.5 py-1.5 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                  {activeShare?.requirePassphrase && (
                    <label className="mt-1 flex items-center gap-1.5 text-[11px]">
                      <input
                        type="checkbox"
                        checked={clearPassphrase}
                        onChange={(e) => setClearPassphrase(e.target.checked)}
                      />
                      <span>Remove passphrase</span>
                    </label>
                  )}
                </div>

                <div>
                  <label htmlFor="share-expiry" className="mb-1 block text-[11px] font-medium">
                    Expire in hours (optional)
                  </label>
                  <input
                    id="share-expiry"
                    type="number"
                    min={1}
                    placeholder="No expiry"
                    value={expiryHours}
                    onChange={(e) => setExpiryHours(e.target.value)}
                    className="w-full rounded border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
                {activeShare ? (
                  <>
                    <button
                      type="button"
                      data-testid="share-revoke-btn"
                      disabled={saving}
                      onClick={() => void handleDelete(activeShare.id)}
                      className="mr-auto inline-flex items-center gap-1 rounded border px-2.5 py-1.5 font-medium"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Revoke Share
                    </button>
                    <button
                      type="button"
                      data-testid="share-toggle-published-btn"
                      disabled={saving}
                      onClick={() => void handleUpdateActive(!activeShare.isPublished)}
                      className="rounded border px-3 py-1.5 font-medium"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      {activeShare.isPublished ? 'Unpublish' : 'Republish'}
                    </button>
                    <button
                      type="button"
                      data-testid="share-save-btn"
                      disabled={saving}
                      onClick={() => void handleUpdateActive()}
                      className="rounded px-3 py-1.5 font-medium text-white disabled:opacity-60"
                      style={{ backgroundColor: 'var(--accent)' }}
                    >
                      {saving ? 'Saving...' : 'Save Settings'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="share-create-btn"
                    disabled={saving}
                    onClick={() => void handleCreate()}
                    className="inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 font-medium text-white disabled:opacity-60"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    {saving ? 'Publishing...' : 'Create Public Link'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
