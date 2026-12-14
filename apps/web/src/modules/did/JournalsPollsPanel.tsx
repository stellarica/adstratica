import { useEffect, useState } from 'react';
import { BookOpen, CheckSquare, Plus, Trash2 } from 'lucide-react';
import type {
  CreateDidJournalRequest,
  CreateDidPollRequest,
  DidAlter,
  DidJournalEntry,
  DidPoll,
  VoteDidPollRequest,
} from '@adstratica/shared';
import {
  formatPercentageLabel,
  formatTimestampLabel,
  tallyPollVotes,
} from './utils';

interface JournalsPollsPanelProps {
  alters: DidAlter[];
  activeMemberIds: string[];
  journals: DidJournalEntry[];
  polls: DidPoll[];
  busy: boolean;
  onCreateJournal: (payload: CreateDidJournalRequest) => Promise<void>;
  onDeleteJournal: (id: string) => Promise<void>;
  onCreatePoll: (payload: CreateDidPollRequest) => Promise<void>;
  onVotePoll: (pollId: string, payload: VoteDidPollRequest) => Promise<void>;
  onToggleClosePoll: (pollId: string, isClosed: boolean) => Promise<void>;
  onDeletePoll: (pollId: string) => Promise<void>;
}

export function JournalsPollsPanel({
  alters,
  activeMemberIds,
  journals,
  polls,
  busy,
  onCreateJournal,
  onDeleteJournal,
  onCreatePoll,
  onVotePoll,
  onToggleClosePoll,
  onDeletePoll,
}: JournalsPollsPanelProps) {
  const alterMap = new Map(alters.map((a) => [a.id, a]));
  const activeAlters = alters.filter((a) => !a.isArchived);

  // Journal form
  const [journalTitle, setJournalTitle] = useState('');
  const [journalContent, setJournalContent] = useState('');
  const [journalTags, setJournalTags] = useState('');
  const [journalMood, setJournalMood] = useState('');
  const [journalPrivate, setJournalPrivate] = useState(false);
  const [journalAuthors, setJournalAuthors] = useState<string[]>(activeMemberIds);
  const [authorsDirty, setAuthorsDirty] = useState(false);

  useEffect(() => {
    if (!authorsDirty) {
      setJournalAuthors(activeMemberIds);
    }
  }, [activeMemberIds, authorsDirty]);

  // Poll form
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollDescription, setPollDescription] = useState('');
  const [pollOptionsText, setPollOptionsText] = useState('Option A, Option B');
  const [pollAllowMultiple, setPollAllowMultiple] = useState(false);
  const [votingMemberByPoll, setVotingMemberByPoll] = useState<Record<string, string>>({});

  const toggleJournalAuthor = (id: string) => {
    setAuthorsDirty(true);
    setJournalAuthors((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id],
    );
  };

  const handleJournalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!journalTitle.trim()) return;
    const tags = journalTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    await onCreateJournal({
      title: journalTitle.trim(),
      content: journalContent,
      tags,
      mood: journalMood.trim() || null,
      isPrivate: journalPrivate,
      authorMemberIds: journalAuthors,
    });
    setJournalTitle('');
    setJournalContent('');
    setJournalTags('');
    setJournalMood('');
    setJournalPrivate(false);
    setAuthorsDirty(false);
    setJournalAuthors(activeMemberIds);
  };

  const handlePollSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const options = pollOptionsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!pollQuestion.trim() || options.length === 0) return;

    await onCreatePoll({
      question: pollQuestion.trim(),
      description: pollDescription.trim() || null,
      allowMultiple: pollAllowMultiple,
      options,
    });
    setPollQuestion('');
    setPollDescription('');
    setPollOptionsText('Option A, Option B');
    setPollAllowMultiple(false);
  };

  const getVotingMemberId = (pollId: string): string => {
    return (
      votingMemberByPoll[pollId] ??
      activeMemberIds[0] ??
      activeAlters[0]?.id ??
      ''
    );
  };

  return (
    <section
      id="did-journals-polls-section"
      aria-label="Fronter-Tagged Journals and System Polls"
      className="min-w-0 grid grid-cols-1 gap-4 lg:grid-cols-2"
    >
      {/* Journals Column */}
      <div
        className="min-w-0 rounded-xl border p-4 shadow-sm"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4" />
          <h2 className="text-base font-semibold">Fronter-Tagged Journals</h2>
        </div>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          Auto-tagged with active fronters and synced to Vault Markdown (FTS5 + [[Wikilinks]]).
        </p>

        <form
          onSubmit={(e) => void handleJournalSubmit(e)}
          className="mt-3 rounded-lg border p-3 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <input
            type="text"
            required
            aria-label="Journal title"
            placeholder="Journal title..."
            value={journalTitle}
            onChange={(e) => setJournalTitle(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <textarea
            rows={3}
            aria-label="Journal content"
            placeholder="Write a check-in or note (supports [[Wikilinks]])..."
            value={journalContent}
            onChange={(e) => setJournalContent(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              aria-label="Journal tags"
              placeholder="Tags (comma-separated)"
              value={journalTags}
              onChange={(e) => setJournalTags(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <input
              type="text"
              aria-label="Journal mood"
              placeholder="Mood (optional)"
              value={journalMood}
              onChange={(e) => setJournalMood(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {activeAlters.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Fronter Authors:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeAlters.map((a) => {
                  const checked = journalAuthors.includes(a.id);
                  return (
                    <label
                      key={a.id}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
                      style={{
                        borderColor: checked ? a.color : 'var(--border-subtle)',
                        backgroundColor: checked ? 'var(--bg-surface)' : 'transparent',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleJournalAuthor(a.id)}
                      />
                      <span>{a.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={journalPrivate}
                onChange={(e) => setJournalPrivate(e.target.checked)}
              />
              Private entry
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              Save Journal
            </button>
          </div>
        </form>

        <div className="mt-3 max-h-80 space-y-2.5 overflow-y-auto pr-1">
          {journals.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              No journal entries yet.
            </div>
          ) : (
            journals.map((j) => (
              <article
                key={j.id}
                className="rounded-lg border p-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-semibold text-sm">{j.title}</h3>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span>{formatTimestampLabel(j.createdAtMs)}</span>
                      {j.mood && <span>· Mood: {j.mood}</span>}
                      {j.isPrivate && <span>· Private</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onDeleteJournal(j.id)}
                    aria-label={`Delete journal ${j.title}`}
                    className="rounded p-1 opacity-70 hover:opacity-100"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {j.authorMemberIds.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {j.authorMemberIds.map((mId) => {
                      const alter = alterMap.get(mId);
                      return (
                        <span
                          key={mId}
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                          style={{ backgroundColor: 'var(--bg-surface)' }}
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: alter?.color ?? '#6366f1' }}
                          />
                          {alter?.name ?? mId}
                        </span>
                      );
                    })}
                  </div>
                )}

                <p className="mt-2 whitespace-pre-wrap text-xs" style={{ color: 'var(--text-primary)' }}>
                  {j.content}
                </p>

                {j.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {j.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      </div>

      {/* Polls Column */}
      <div
        className="min-w-0 rounded-xl border p-4 shadow-sm"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <CheckSquare className="h-4 w-4" />
          <h2 className="text-base font-semibold">System Polls</h2>
        </div>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          Collective decisions with per-alter vote attribution and live tallies.
        </p>

        <form
          onSubmit={(e) => void handlePollSubmit(e)}
          className="mt-3 rounded-lg border p-3 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <input
            type="text"
            required
            aria-label="Poll question"
            placeholder="Poll question (e.g. Dinner?)"
            value={pollQuestion}
            onChange={(e) => setPollQuestion(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="text"
            aria-label="Poll description"
            placeholder="Description (optional)"
            value={pollDescription}
            onChange={(e) => setPollDescription(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="text"
            required
            aria-label="Poll options"
            placeholder="Options (comma-separated, e.g. Pasta, Soup)"
            value={pollOptionsText}
            onChange={(e) => setPollOptionsText(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={pollAllowMultiple}
                onChange={(e) => setPollAllowMultiple(e.target.checked)}
              />
              Allow multiple choices
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              Create Poll
            </button>
          </div>
        </form>

        <div className="mt-3 max-h-80 space-y-3 overflow-y-auto pr-1">
          {polls.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
              No system polls created yet.
            </div>
          ) : (
            polls.map((poll) => {
              const tally = tallyPollVotes(poll);
              const votingMemberId = getVotingMemberId(poll.id);

              return (
                <article
                  key={poll.id}
                  className="rounded-lg border p-3 space-y-2.5"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-sm">{poll.question}</h3>
                      {poll.description && (
                        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          {poll.description}
                        </p>
                      )}
                      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {tally.totalVotes} vote{tally.totalVotes === 1 ? '' : 's'} ·{' '}
                        {poll.isClosed ? 'Closed' : 'Open'}
                        {poll.allowMultiple ? ' · Multi-choice' : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onToggleClosePoll(poll.id, !poll.isClosed)}
                        className="rounded border px-2 py-0.5 text-[11px]"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {poll.isClosed ? 'Reopen' : 'Close'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onDeletePoll(poll.id)}
                        aria-label={`Delete poll ${poll.question}`}
                        className="rounded p-1 opacity-70 hover:opacity-100"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {!poll.isClosed && activeAlters.length > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Vote as:
                      </span>
                      <select
                        aria-label={`Vote as alter for ${poll.question}`}
                        value={votingMemberId}
                        onChange={(e) =>
                          setVotingMemberByPoll((prev) => ({
                            ...prev,
                            [poll.id]: e.target.value,
                          }))
                        }
                        className="min-w-0 flex-1 rounded border px-2 py-1 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {activeAlters.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="space-y-2">
                    {poll.options.map((opt) => {
                      const count = tally.countsByOption[opt.id] ?? 0;
                      const pct = tally.percentagesByOption[opt.id] ?? 0;
                      const voters = tally.votersByOption[opt.id] ?? [];
                      return (
                        <div key={opt.id} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              disabled={busy || poll.isClosed || !votingMemberId}
                              onClick={() =>
                                void onVotePoll(poll.id, {
                                  memberId: votingMemberId,
                                  optionId: opt.id,
                                })
                              }
                              className="rounded border px-2 py-0.5 text-left font-medium hover:opacity-90 disabled:opacity-60"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              {opt.label}
                            </button>
                            <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              {count} ({formatPercentageLabel(pct)})
                            </span>
                          </div>
                          <div
                            className="h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: 'var(--bg-surface)' }}
                          >
                            <div
                              className="h-full rounded-full transition-all"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: 'var(--accent)',
                              }}
                            />
                          </div>
                          {voters.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {voters.map((v) => {
                                const voter = alterMap.get(v.memberId);
                                return (
                                  <span
                                    key={`${v.memberId}-${v.optionId}`}
                                    className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]"
                                    style={{
                                      backgroundColor: 'var(--bg-surface)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    <span
                                      className="h-1.5 w-1.5 rounded-full"
                                      style={{ backgroundColor: voter?.color ?? '#6366f1' }}
                                    />
                                    {voter?.name ?? v.memberId}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
