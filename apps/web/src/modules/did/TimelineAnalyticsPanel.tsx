import { useState } from 'react';
import { BarChart3, Clock, Plus, Trash2 } from 'lucide-react';
import type {
  CreateDidSwitchRequest,
  DidAlter,
  DidAnalyticsResponse,
  DidCustomFront,
  DidFrontSwitch,
} from '@adstratica/shared';
import {
  formatDurationMs,
  formatPercentageLabel,
  formatTimestampLabel,
} from './utils';

interface TimelineAnalyticsPanelProps {
  alters: DidAlter[];
  customFronts: DidCustomFront[];
  switches: DidFrontSwitch[];
  analytics: DidAnalyticsResponse | null;
  fromDate: string;
  toDate: string;
  busy: boolean;
  onRangeChange: (fromDate: string, toDate: string) => Promise<void>;
  onCreateSwitch: (payload: CreateDidSwitchRequest) => Promise<void>;
  onDeleteSwitch: (id: string) => Promise<void>;
}

export function TimelineAnalyticsPanel({
  alters,
  customFronts,
  switches,
  analytics,
  fromDate,
  toDate,
  busy,
  onRangeChange,
  onCreateSwitch,
  onDeleteSwitch,
}: TimelineAnalyticsPanelProps) {
  const [localFrom, setLocalFrom] = useState(fromDate);
  const [localTo, setLocalTo] = useState(toDate);
  const [showSwitchForm, setShowSwitchForm] = useState(false);
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [startInput, setStartInput] = useState('');
  const [endInput, setEndInput] = useState('');
  const [switchStatus, setSwitchStatus] = useState('');
  const [switchNote, setSwitchNote] = useState('');

  const alterMap = new Map(alters.map((a) => [a.id, a]));
  const customFrontMap = new Map(customFronts.map((cf) => [cf.id, cf]));

  const applyRange = async (nextFrom: string, nextTo: string) => {
    setLocalFrom(nextFrom);
    setLocalTo(nextTo);
    await onRangeChange(nextFrom, nextTo);
  };

  const applyPresetDays = async (days: number | null) => {
    if (days === null) {
      await applyRange('', '');
      return;
    }
    const now = new Date();
    const start = new Date(now.getTime() - days * 86_400_000);
    await applyRange(start.toISOString().slice(0, 10), now.toISOString().slice(0, 10));
  };

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id],
    );
  };

  const handleLogSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedMembers.length === 0) return;
    const startMs = startInput ? Date.parse(startInput) : Date.now() - 3_600_000;
    const endMs = endInput ? Date.parse(endInput) : Date.now();
    if (!Number.isFinite(startMs) || (endInput && !Number.isFinite(endMs))) return;

    await onCreateSwitch({
      memberIds: selectedMembers,
      startTimeMs: startMs,
      endTimeMs: endInput ? endMs : null,
      customStatus: switchStatus.trim() || null,
      note: switchNote.trim() || null,
    });
    setSelectedMembers([]);
    setStartInput('');
    setEndInput('');
    setSwitchStatus('');
    setSwitchNote('');
    setShowSwitchForm(false);
  };

  const totalFrontedMs = analytics?.totalFrontedMs ?? 0;
  const coFrontOverlapMs = analytics?.coFrontOverlapMs ?? 0;
  const entries = analytics?.entries ?? [];
  const subsystems = analytics?.subsystems ?? [];
  const coFrontPairs = analytics?.coFrontPairs ?? [];

  return (
    <section
      id="did-timeline-analytics-section"
      aria-label="Front History Timeline and Analytics"
      className="min-w-0 rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Front History Timeline & Analytics</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Track switch intervals, co-front overlap, and per-alter or subsystem percentages.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Analytics from date"
            value={localFrom}
            onChange={(e) => setLocalFrom(e.target.value)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="date"
            aria-label="Analytics to date"
            value={localTo}
            onChange={(e) => setLocalTo(e.target.value)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyRange(localFrom, localTo)}
            className="rounded-lg border px-2.5 py-1 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            Apply Range
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyPresetDays(7)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            7d
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyPresetDays(30)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            30d
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyPresetDays(null)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            All
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Timeline Column */}
        <div
          data-testid="did-timeline"
          className="min-w-0 rounded-lg border p-3"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-semibold">
              <Clock className="h-4 w-4" />
              <span>Front History Timeline ({switches.length})</span>
            </div>
            <button
              type="button"
              onClick={() => setShowSwitchForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              Log Switch
            </button>
          </div>

          {showSwitchForm && (
            <form
              onSubmit={(e) => void handleLogSwitch(e)}
              className="mt-3 rounded-lg border p-3 space-y-2"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="text-xs font-medium">Select alters for switch interval:</div>
              <div className="flex flex-wrap gap-1.5">
                {alters
                  .filter((a) => !a.isArchived)
                  .map((a) => {
                    const checked = selectedMembers.includes(a.id);
                    return (
                      <label
                        key={a.id}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
                        style={{
                          borderColor: checked ? a.color : 'var(--border-subtle)',
                          backgroundColor: checked ? 'var(--bg-elevated)' : 'transparent',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMember(a.id)}
                        />
                        <span>{a.name}</span>
                      </label>
                    );
                  })}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="datetime-local"
                  aria-label="Switch start time"
                  value={startInput}
                  onChange={(e) => setStartInput(e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="datetime-local"
                  aria-label="Switch end time"
                  value={endInput}
                  onChange={(e) => setEndInput(e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  aria-label="Switch custom status"
                  placeholder="Custom status (optional)"
                  value={switchStatus}
                  onChange={(e) => setSwitchStatus(e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="text"
                  aria-label="Switch note"
                  placeholder="Note (optional)"
                  value={switchNote}
                  onChange={(e) => setSwitchNote(e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSwitchForm(false)}
                  className="rounded px-2.5 py-1 text-xs"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || selectedMembers.length === 0}
                  className="rounded px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Save Switch
                </button>
              </div>
            </form>
          )}

          <div className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">
            {switches.length === 0 ? (
              <div className="rounded border border-dashed p-4 text-center text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                No switches logged in this range yet.
              </div>
            ) : (
              switches.slice(0, 50).map((sw) => {
                const durationMs =
                  sw.endTimeMs !== null ? Math.max(0, sw.endTimeMs - sw.startTimeMs) : null;
                return (
                  <div
                    key={sw.id}
                    className="flex min-w-0 items-start justify-between gap-2 rounded-lg border p-2.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: sw.endTimeMs === null ? 'var(--success)' : 'var(--border-subtle)',
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {sw.memberIds.map((mId) => {
                          const alter = alterMap.get(mId);
                          return (
                            <span
                              key={mId}
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium"
                              style={{ backgroundColor: 'var(--bg-elevated)' }}
                            >
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: alter?.color ?? '#6366f1' }}
                              />
                              <span>{alter?.name ?? mId}</span>
                            </span>
                          );
                        })}
                        {(sw.customFrontIds ?? []).map((cfId) => {
                          const cf = customFrontMap.get(cfId);
                          return (
                            <span
                              key={cfId}
                              className="inline-flex items-center gap-1 rounded-full border border-dashed px-2 py-0.5"
                              style={{ borderColor: cf?.color ?? '#94a3b8' }}
                            >
                              {cf?.name ?? cfId}
                            </span>
                          );
                        })}
                        {sw.customStatus && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px]"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--accent)',
                            }}
                          >
                            {sw.customStatus}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <span>
                          {formatTimestampLabel(sw.startTimeMs)} →{' '}
                          {sw.endTimeMs !== null ? formatTimestampLabel(sw.endTimeMs) : 'Live'}
                        </span>
                        {durationMs !== null && <span>({formatDurationMs(durationMs)})</span>}
                      </div>

                      {sw.note && (
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {sw.note}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDeleteSwitch(sw.id)}
                      aria-label="Delete switch"
                      className="shrink-0 rounded p-1 opacity-70 hover:opacity-100"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Analytics Column */}
        <div
          data-testid="did-analytics"
          className="min-w-0 rounded-lg border p-3"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <BarChart3 className="h-4 w-4" />
            <span>Front Analytics</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="rounded-lg border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Total Fronted
              </div>
              <div className="text-sm font-semibold">{formatDurationMs(totalFrontedMs)}</div>
            </div>
            <div className="rounded-lg border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Co-Front Overlap
              </div>
              <div className="text-sm font-semibold">{formatDurationMs(coFrontOverlapMs)}</div>
            </div>
            <div className="col-span-2 rounded-lg border p-2 sm:col-span-1" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Tracked Alters
              </div>
              <div className="text-sm font-semibold">{entries.length}</div>
            </div>
          </div>

          {/* Per-Alter Bars */}
          <div className="mt-4 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              Per-Alter Front Share
            </div>
            {entries.length === 0 ? (
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                No analytics data for this range (0.0%).
              </div>
            ) : (
              entries.map((entry) => {
                const pct = Number.isFinite(entry.percentage) ? Math.max(0, Math.min(100, entry.percentage)) : 0;
                return (
                  <div key={entry.memberId} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: entry.color }}
                        />
                        <span className="truncate font-medium">{entry.memberName}</span>
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          ({entry.switchCount}×)
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-[11px]">
                        {formatDurationMs(entry.totalDurationMs)} · {formatPercentageLabel(pct)}
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: entry.color,
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Subsystem Breakdown */}
          {subsystems.length > 0 && (
            <div className="mt-4 space-y-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Subsystems Breakdown
              </div>
              {subsystems.map((sub) => (
                <div key={sub.subsystemId} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: sub.color }}
                    />
                    <span>{sub.subsystemName}</span>
                  </div>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {formatDurationMs(sub.totalDurationMs)} · {formatPercentageLabel(sub.percentage)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Co-front Pairs */}
          {coFrontPairs.length > 0 && (
            <div className="mt-4 space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Frequent Co-Front Pairs
              </div>
              {coFrontPairs.slice(0, 5).map((pair) => (
                <div
                  key={`${pair.memberIds[0]}-${pair.memberIds[1]}`}
                  className="flex items-center justify-between text-xs"
                >
                  <span>
                    {pair.memberNames[0]} + {pair.memberNames[1]}
                  </span>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {formatDurationMs(pair.durationMs)} ({formatPercentageLabel(pair.percentageOfFronted)})
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
