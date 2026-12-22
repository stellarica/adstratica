import { useState } from 'react';
import type { DiscordProfileProposal, DiscordProfileProposalStatus } from '@adstratica/shared';
import { Check, X, UserPlus, UserCheck, Sparkles } from 'lucide-react';

interface ProfileReviewQueueProps {
  proposals: DiscordProfileProposal[];
  onApprove: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
}

export function ProfileReviewQueue({
  proposals,
  onApprove,
  onReject,
}: ProfileReviewQueueProps) {
  const [filter, setFilter] = useState<'all' | DiscordProfileProposalStatus>('pending');
  const [busyId, setBusyId] = useState<string | null>(null);

  const visible =
    filter === 'all' ? proposals : proposals.filter((p) => p.status === filter);

  const handleAction = async (id: string, action: 'approve' | 'reject') => {
    setBusyId(id);
    try {
      if (action === 'approve') await onApprove(id);
      else await onReject(id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-sm font-semibold">Person Profile Edit Diff Review Queue</h3>
        </div>
        <div className="flex gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-xs">
          {(['pending', 'applied', 'rejected', 'all'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilter(st)}
              className={`rounded px-2.5 py-1 capitalize ${
                filter === st
                  ? 'bg-[var(--accent)] font-semibold text-white'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
          No {filter === 'all' ? '' : filter} profile edit proposals yet. Run a Discord scan in{' '}
          <strong>Person Profile Editing</strong> mode to generate reviewable diffs.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visible.map((p) => {
            const isMatched = Boolean(p.targetEntityId);
            return (
              <div
                key={p.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isMatched ? (
                        <UserCheck className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <UserPlus className="h-4 w-4 text-amber-400" />
                      )}
                      <div>
                        <div className="text-sm font-semibold">{p.targetEntityName}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {isMatched ? 'Matched Relationships Profile' : 'New Person Profile'}
                          {p.discordUsername ? ` • @${p.discordUsername}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                        {Math.round(p.confidence * 100)}% conf
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold capitalize ${
                          p.status === 'applied'
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : p.status === 'rejected'
                              ? 'bg-red-500/15 text-red-400'
                              : 'bg-amber-500/15 text-amber-400'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                  </div>

                  {p.rationale && (
                    <p className="text-xs text-[var(--text-muted)]">{p.rationale}</p>
                  )}

                  {/* Proposed Diff Block */}
                  <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-xs">
                    {p.diff.pronouns && (
                      <div className="text-emerald-400">+ pronouns: {p.diff.pronouns}</div>
                    )}
                    {p.diff.description && (
                      <div className="text-emerald-400">+ description: {p.diff.description}</div>
                    )}
                    {p.diff.notesAppend && (
                      <div className="text-emerald-400">+ notes: {p.diff.notesAppend}</div>
                    )}
                    {p.diff.facts?.map((f, idx) => (
                      <div key={idx} className="text-sky-400">
                        + fact: {f}
                      </div>
                    ))}
                    {p.diff.aliases && p.diff.aliases.length > 0 && (
                      <div className="text-indigo-300">
                        + aliases: {p.diff.aliases.join(', ')}
                      </div>
                    )}
                    {p.diff.groupLinks && p.diff.groupLinks.length > 0 && (
                      <div className="text-purple-300">
                        + groups: {p.diff.groupLinks.join(', ')}
                      </div>
                    )}
                    {p.diff.relationshipHints?.map((h, idx) => (
                      <div key={idx} className="text-pink-300">
                        + link: {h.targetName} ({h.relationshipType || 'friend'})
                        {h.notes ? ` — ${h.notes}` : ''}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {p.sourceMessageIds.length} source msg(s)
                  </span>
                  {p.status === 'pending' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => void handleAction(p.id, 'reject')}
                        className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => void handleAction(p.id, 'approve')}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve &amp; Apply
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
