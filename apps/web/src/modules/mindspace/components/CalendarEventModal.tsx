import { useEffect, useMemo, useState } from 'react';
import { Calendar, Link2, Plus, Search, X } from 'lucide-react';
import type {
  CalendarMindspaceSourceKind,
  MindspaceCalendarEventCreateInput,
  MindspaceNode,
  UnifiedCalendarEventDto,
} from '@adstratica/shared';
import { calendarApi } from '../../calendar/api';

export interface CalendarEventModalProps {
  isOpen: boolean;
  selectedNodeIds: string[];
  linkTargetNode: MindspaceNode | null;
  onPlaceExisting: (
    event: UnifiedCalendarEventDto,
    connectSelected: boolean,
  ) => Promise<void> | void;
  onCreateAndPlace: (
    input: MindspaceCalendarEventCreateInput,
    connectSelected: boolean,
  ) => Promise<void> | void;
  onLinkExistingToNode: (
    event: UnifiedCalendarEventDto,
    targetNode: MindspaceNode,
  ) => Promise<void> | void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<CalendarMindspaceSourceKind, string> = {
  mihogar_activity: 'Activity',
  mihogar_task: 'Task',
  mihogar_chore: 'Household Chore',
  mihogar_day_off: 'Day Off',
  finance_deadline: 'Finance Deadline',
};

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function CalendarEventModal({
  isOpen,
  selectedNodeIds,
  linkTargetNode,
  onPlaceExisting,
  onCreateAndPlace,
  onLinkExistingToNode,
  onClose,
}: CalendarEventModalProps) {
  const [mode, setMode] = useState<'existing' | 'create'>('existing');
  const [events, setEvents] = useState<UnifiedCalendarEventDto[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectSelected, setConnectSelected] = useState<boolean>(false);

  // Create form state
  const [newKind, setNewKind] = useState<CalendarMindspaceSourceKind>('mihogar_task');
  const [newTitle, setNewTitle] = useState('');
  const [newDateIso, setNewDateIso] = useState(() => todayIso());
  const [newEndDateIso, setNewEndDateIso] = useState(() => todayIso());
  const [newAllDay, setNewAllDay] = useState(false);
  const [newStartTime, setNewStartTime] = useState('09:00');
  const [newEndTime, setNewEndTime] = useState('10:00');
  const [newLocation, setNewLocation] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newPriority, setNewPriority] = useState<'LOW' | 'NORMAL' | 'HIGH'>('NORMAL');

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSearch('');
    setMode('existing');
    setConnectSelected(selectedNodeIds.length > 0);
    setLoading(true);
    calendarApi
      .listUnifiedEvents()
      .then((list) => setEvents(list))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load calendar events'))
      .finally(() => setLoading(false));
  }, [isOpen, selectedNodeIds.length]);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter(
      (ev) =>
        ev.title.toLowerCase().includes(q) ||
        ev.startDateIso.includes(q) ||
        ev.source.toLowerCase().includes(q),
    );
  }, [events, search]);

  if (!isOpen) return null;

  const isLinkingToObject = Boolean(linkTargetNode);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreateAndPlace(
        {
          sourceKind: newKind,
          title: newTitle.trim(),
          startDateIso: newDateIso,
          endDateIso:
            newKind === 'mihogar_activity' || newKind === 'mihogar_day_off'
              ? newEndDateIso || newDateIso
              : undefined,
          dueDateIso: newKind === 'mihogar_task' ? newDateIso : undefined,
          nextDueDateIso: newKind === 'mihogar_chore' ? newDateIso : undefined,
          isAllDay: newAllDay,
          isFullDay: newAllDay,
          startTimeText: newAllDay ? '' : newStartTime,
          endTimeText: newAllDay ? '' : newEndTime,
          dueTimeText: newKind === 'mihogar_task' && !newAllDay ? newStartTime : '',
          scheduledTimeText: newKind === 'mihogar_chore' && !newAllDay ? newStartTime : '',
          location: newLocation.trim() || undefined,
          notes: newNotes.trim() || undefined,
          priority: newKind === 'mihogar_task' ? newPriority : undefined,
        },
        connectSelected,
      );
      setNewTitle('');
      setNewNotes('');
      setNewLocation('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create calendar event');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="mindspace-calendar-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2 font-semibold text-sm">
            {isLinkingToObject ? (
              <>
                <Link2 className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <span>
                  Link Calendar Event to &ldquo;
                  {linkTargetNode?.label || linkTargetNode?.id}&rdquo;
                </span>
              </>
            ) : (
              <>
                <Calendar className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                <span>Add Calendar Event to Mind Space</span>
              </>
            )}
          </div>
          <button
            type="button"
            aria-label="Close calendar modal"
            onClick={onClose}
            className="rounded p-1 hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        {!isLinkingToObject && (
          <div
            className="flex border-b px-4 pt-2 gap-2 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              onClick={() => setMode('existing')}
              className={`border-b-2 pb-2 px-2 font-medium ${
                mode === 'existing' ? '' : 'border-transparent opacity-70'
              }`}
              style={mode === 'existing' ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined}
            >
              Pick Existing Event
            </button>
            <button
              type="button"
              data-testid="mindspace-calendar-create-tab"
              onClick={() => setMode('create')}
              className={`border-b-2 pb-2 px-2 font-medium ${
                mode === 'create' ? '' : 'border-transparent opacity-70'
              }`}
              style={mode === 'create' ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined}
            >
              + Create New Event
            </button>
          </div>
        )}

        {error && (
          <div
            className="mx-4 mt-3 rounded-lg border px-3 py-2 text-xs"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
          >
            {error}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 text-xs space-y-3">
          {!isLinkingToObject && selectedNodeIds.length > 0 && (
            <label
              className="flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-elevated)',
              }}
            >
              <input
                type="checkbox"
                checked={connectSelected}
                onChange={(e) => setConnectSelected(e.target.checked)}
              />
              <span>
                Link &amp; connect edge to {selectedNodeIds.length} selected Mind Space object(s)
              </span>
            </label>
          )}

          {mode === 'existing' || isLinkingToObject ? (
            <div className="space-y-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 opacity-60"
                />
                <input
                  type="text"
                  aria-label="Search calendar events"
                  placeholder="Search events by title, date, or type..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full rounded-lg border pl-8 pr-3 py-2 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </div>

              {loading ? (
                <p className="py-6 text-center opacity-70">Loading calendar events...</p>
              ) : filteredEvents.length === 0 ? (
                <p className="py-6 text-center opacity-70">
                  No matching calendar events found.
                </p>
              ) : (
                <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                  {filteredEvents.map((ev) => {
                    const sk = (ev.sourceKind ??
                      (ev.source === 'mihogar_dayoff'
                        ? 'mihogar_day_off'
                        : ev.source)) as CalendarMindspaceSourceKind;
                    return (
                      <div
                        key={ev.id}
                        data-testid={`calendar-picker-item-${ev.id}`}
                        className="flex items-center justify-between gap-2 rounded-lg border p-2.5"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-canvas)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="inline-block h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: ev.colorHex || 'var(--accent)' }}
                            />
                            <span className="font-semibold truncate">{ev.title}</span>
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px]"
                              style={{ backgroundColor: 'var(--bg-elevated)' }}
                            >
                              {SOURCE_LABELS[sk] ?? ev.source}
                            </span>
                          </div>
                          <div className="mt-0.5 opacity-75">
                            {ev.startDateIso}
                            {ev.endDateIso && ev.endDateIso !== ev.startDateIso
                              ? ` → ${ev.endDateIso}`
                              : ''}
                            {ev.startTimeText ? ` · ${ev.startTimeText}` : ''}
                            {ev.completed ? ' · Completed' : ''}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={submitting}
                          onClick={async () => {
                            setSubmitting(true);
                            setError(null);
                            try {
                              if (isLinkingToObject && linkTargetNode) {
                                await onLinkExistingToNode(ev, linkTargetNode);
                              } else {
                                await onPlaceExisting(ev, connectSelected);
                              }
                              onClose();
                            } catch (err) {
                              setError(
                                err instanceof Error ? err.message : 'Failed to link calendar event',
                              );
                            } finally {
                              setSubmitting(false);
                            }
                          }}
                          className="shrink-0 rounded-lg px-2.5 py-1.5 font-medium text-white disabled:opacity-50"
                          style={{ backgroundColor: 'var(--accent)' }}
                        >
                          {isLinkingToObject ? 'Link Object' : 'Place on Layer'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="font-medium">Event Type</span>
                  <select
                    aria-label="Calendar Event Type"
                    value={newKind}
                    onChange={(e) => setNewKind(e.target.value as CalendarMindspaceSourceKind)}
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <option value="mihogar_task">Task (MiHogar Sync)</option>
                    <option value="mihogar_activity">Activity / Event (MiHogar Sync)</option>
                    <option value="mihogar_chore">Household Chore (MiHogar Sync)</option>
                    <option value="mihogar_day_off">Day Off (MiHogar Sync)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium">Date</span>
                  <input
                    type="date"
                    aria-label="New Event Date"
                    required
                    value={newDateIso}
                    onChange={(e) => {
                      setNewDateIso(e.target.value);
                      if (e.target.value > newEndDateIso) {
                        setNewEndDateIso(e.target.value);
                      }
                    }}
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium">Title</span>
                <input
                  type="text"
                  aria-label="New Event Title"
                  required
                  placeholder="e.g. Exam Review, Dentist Appointment..."
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full rounded-lg border px-2.5 py-1.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </label>

              {(newKind === 'mihogar_activity' || newKind === 'mihogar_day_off') && (
                <label className="block space-y-1">
                  <span className="font-medium">End Date</span>
                  <input
                    type="date"
                    aria-label="New Event End Date"
                    value={newEndDateIso}
                    onChange={(e) => setNewEndDateIso(e.target.value)}
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newAllDay}
                    onChange={(e) => setNewAllDay(e.target.checked)}
                  />
                  <span>All day</span>
                </label>

                {!newAllDay && (
                  <>
                    <label className="inline-flex items-center gap-1.5">
                      <span>Time:</span>
                      <input
                        type="time"
                        aria-label="New Event Start Time"
                        value={newStartTime}
                        onChange={(e) => setNewStartTime(e.target.value)}
                        className="rounded border px-2 py-1"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      />
                    </label>
                    {(newKind === 'mihogar_activity' || newKind === 'mihogar_day_off') && (
                      <label className="inline-flex items-center gap-1.5">
                        <span>to</span>
                        <input
                          type="time"
                          aria-label="New Event End Time"
                          value={newEndTime}
                          onChange={(e) => setNewEndTime(e.target.value)}
                          className="rounded border px-2 py-1"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        />
                      </label>
                    )}
                  </>
                )}
              </div>

              {newKind === 'mihogar_activity' && (
                <label className="block space-y-1">
                  <span className="font-medium">Location (optional)</span>
                  <input
                    type="text"
                    placeholder="Room 302 / Online..."
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  />
                </label>
              )}

              {newKind === 'mihogar_task' && (
                <label className="block space-y-1">
                  <span className="font-medium">Priority</span>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value as 'LOW' | 'NORMAL' | 'HIGH')}
                    className="w-full rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <option value="LOW">LOW</option>
                    <option value="NORMAL">NORMAL</option>
                    <option value="HIGH">HIGH</option>
                  </select>
                </label>
              )}

              <label className="block space-y-1">
                <span className="font-medium">Notes (optional)</span>
                <textarea
                  rows={2}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="w-full rounded-lg border p-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border px-3 py-1.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="mindspace-calendar-create-submit"
                  disabled={submitting || !newTitle.trim()}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create &amp; Place on Layer
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
