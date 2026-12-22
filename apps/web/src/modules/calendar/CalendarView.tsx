import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CalendarActivityDto,
  CalendarDayOffDto,
  CalendarMindspaceSourceKind,
  CalendarOverlaysResponse,
  CalendarTaskDto,
  DayLunchBreak,
  DidFrontOverlayDto,
  HouseholdChoreDto,
  LinkedMindspaceRefDto,
  MindspaceLayer,
  MindspaceNode,
  ScheduleBlockSlot,
} from '@adstratica/shared';
import { mindspaceApi } from '../mindspace/api';
import { calendarApi } from './api';
import {
  addDaysIso,
  argbToCssHex,
  buildMonthGrid,
  buildWeekDates,
  doesChoreOccurOnDate,
  parseChoreCompletionHistory,
  resolveCalendarSchedule,
  todayIsoLocal,
} from './scheduleEngine';

type CalendarTab = 'day' | 'week' | 'month' | 'tasks' | 'chores';
type ComposerKind = 'none' | 'activity' | 'dayoff' | 'task' | 'chore';

interface SelectedCalendarTarget {
  sourceKind: CalendarMindspaceSourceKind;
  sourceId: string;
}

const VALID_CALENDAR_SOURCE_KINDS = new Set<CalendarMindspaceSourceKind>([
  'mihogar_activity',
  'mihogar_task',
  'mihogar_chore',
  'mihogar_day_off',
  'finance_deadline',
]);

function parseCalendarHashQuery(): {
  date: string | null;
  target: SelectedCalendarTarget | null;
} {
  if (typeof window === 'undefined') return { date: null, target: null };
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return { date: null, target: null };
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const rawDate = params.get('date');
  const date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const rawKind = params.get('sourceKind') as CalendarMindspaceSourceKind | null;
  const rawId = params.get('sourceId');
  const target =
    rawKind && VALID_CALENDAR_SOURCE_KINDS.has(rawKind) && rawId && rawId.trim().length > 0
      ? { sourceKind: rawKind, sourceId: rawId.trim() }
      : null;
  return { date, target };
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function msToIsoDate(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function msToTimeLabel(ms: number): string {
  const dt = new Date(ms);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function CalendarView() {
  const [tab, setTab] = useState<CalendarTab>('week');
  const [anchorDate, setAnchorDate] = useState<string>(
    () => parseCalendarHashQuery().date ?? todayIsoLocal(),
  );
  const [selectedTarget, setSelectedTarget] = useState<SelectedCalendarTarget | null>(
    () => parseCalendarHashQuery().target,
  );
  const [mindspaceLayers, setMindspaceLayers] = useState<MindspaceLayer[]>([]);
  const [targetLayerId, setTargetLayerId] = useState<string>('');
  const [targetLayerNodes, setTargetLayerNodes] = useState<MindspaceNode[]>([]);
  const [connectNodeId, setConnectNodeId] = useState<string>('');
  const [drawerBusy, setDrawerBusy] = useState<boolean>(false);
  const [drawerNotice, setDrawerNotice] = useState<string | null>(null);
  const [activities, setActivities] = useState<CalendarActivityDto[]>([]);
  const [daysOff, setDaysOff] = useState<CalendarDayOffDto[]>([]);
  const [tasks, setTasks] = useState<CalendarTaskDto[]>([]);
  const [chores, setChores] = useState<HouseholdChoreDto[]>([]);
  const [overlays, setOverlays] = useState<CalendarOverlaysResponse>({
    from: todayIsoLocal(),
    to: todayIsoLocal(),
    financeDeadlines: [],
    didFrontHistory: [],
    didSwitches: [],
  });
  const [viewerUserId, setViewerUserId] = useState<string | undefined>(undefined);
  const [mihogarConnected, setMihogarConnected] = useState<boolean>(false);

  const [showFinance, setShowFinance] = useState<boolean>(true);
  const [showDid, setShowDid] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedChoreId, setExpandedChoreId] = useState<number | null>(null);

  const [composer, setComposer] = useState<ComposerKind>('none');

  // Activity form state
  const [actTitle, setActTitle] = useState('');
  const [actType, setActType] = useState<'CLASS' | 'WORK' | 'EVENT'>('EVENT');
  const [actScope, setActScope] = useState<'EVERYONE' | 'SELF'>('EVERYONE');
  const [actStartDate, setActStartDate] = useState(() => todayIsoLocal());
  const [actEndDate, setActEndDate] = useState('');
  const [actRecurring, setActRecurring] = useState(false);
  const [actAllDay, setActAllDay] = useState(false);
  const [actStartTime, setActStartTime] = useState('09:00');
  const [actEndTime, setActEndTime] = useState('10:00');
  const [actLocation, setActLocation] = useState('');
  const [actBlocks, setActBlocks] = useState<ScheduleBlockSlot[]>([]);
  const [actLunchBreaks, setActLunchBreaks] = useState<DayLunchBreak[]>([]);

  // Day-off form state
  const [offTitle, setOffTitle] = useState('');
  const [offStartDate, setOffStartDate] = useState(() => todayIsoLocal());
  const [offEndDate, setOffEndDate] = useState(() => todayIsoLocal());
  const [offFullDay, setOffFullDay] = useState(true);
  const [offStartTime, setOffStartTime] = useState('13:00');
  const [offEndTime, setOffEndTime] = useState('17:00');
  const [offTargetType, setOffTargetType] = useState<'ALL' | 'WORK' | 'CLASS' | 'EVENT' | 'SPECIFIC'>('ALL');
  const [offTargetActId, setOffTargetActId] = useState<string>('');

  // Task form state
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDueDate, setTaskDueDate] = useState(() => todayIsoLocal());
  const [taskPriority, setTaskPriority] = useState<'LOW' | 'NORMAL' | 'HIGH'>('NORMAL');

  // Chore form state
  const [choreTitle, setChoreTitle] = useState('');
  const [choreMode, setChoreMode] = useState<'EVERY_N_DAYS' | 'WEEKLY_DAYS' | 'ONCE'>('EVERY_N_DAYS');
  const [choreEveryDays, setChoreEveryDays] = useState('3');
  const [choreDaysCsv, setChoreDaysCsv] = useState('1,4');
  const [choreNextDue, setChoreNextDue] = useState(() => todayIsoLocal());

  const visibleDates = useMemo(() => {
    if (tab === 'day') return [anchorDate];
    if (tab === 'month') return buildMonthGrid(anchorDate);
    return buildWeekDates(anchorDate);
  }, [tab, anchorDate]);

  const rangeFrom = visibleDates[0] ?? anchorDate;
  const rangeTo = visibleDates[visibleDates.length - 1] ?? anchorDate;
  const overlayFetchFrom = addDaysIso(rangeFrom, -7);
  const overlayFetchTo = addDaysIso(rangeTo, 14);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [acts, offs, tsks, chs, ov, st] = await Promise.all([
        calendarApi.listActivities(),
        calendarApi.listDaysOff(),
        calendarApi.listTasks(),
        calendarApi.listChores(),
        calendarApi.getOverlays(overlayFetchFrom, overlayFetchTo),
        calendarApi.getMihogarStatus().catch(() => null),
      ]);
      setActivities(acts);
      setDaysOff(offs);
      setTasks(tsks);
      setChores(chs);
      setOverlays(ov);
      if (st) {
        setMihogarConnected(Boolean(st.connected));
        setViewerUserId(st.userId ?? undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [overlayFetchFrom, overlayFetchTo]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onHashChange = () => {
      const { date, target } = parseCalendarHashQuery();
      if (date) setAnchorDate(date);
      if (target) setSelectedTarget(target);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!selectedTarget) return;
    let cancelled = false;
    setDrawerNotice(null);
    void mindspaceApi
      .listLayers(true)
      .then((res) => {
        if (cancelled) return;
        setMindspaceLayers(res.layers);
        setTargetLayerId((prev) =>
          prev && res.layers.some((l) => l.id === prev) ? prev : (res.layers[0]?.id ?? ''),
        );
      })
      .catch(() => {
        if (!cancelled) setMindspaceLayers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTarget]);

  useEffect(() => {
    if (!selectedTarget || !targetLayerId) {
      setTargetLayerNodes([]);
      setConnectNodeId('');
      return;
    }
    let cancelled = false;
    void mindspaceApi
      .listNodes(targetLayerId)
      .then((res) => {
        if (cancelled) return;
        setTargetLayerNodes(res.nodes);
        setConnectNodeId((prev) => (res.nodes.some((n) => n.id === prev) ? prev : ''));
      })
      .catch(() => {
        if (!cancelled) {
          setTargetLayerNodes([]);
          setConnectNodeId('');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTarget, targetLayerId]);

  const resolvedDrawerEvent = useMemo(() => {
    if (!selectedTarget) return null;
    const { sourceKind, sourceId } = selectedTarget;
    if (sourceKind === 'mihogar_activity') {
      const act = activities.find((a) => String(a.activityId) === sourceId);
      if (act) {
        return {
          sourceKind,
          sourceId,
          homeId: act.homeId,
          title: act.title,
          badge: `Activity · ${act.activityType}`,
          subtitle: `${act.startDateIso}${act.isAllDay ? ' · All Day' : act.startTimeText ? ` · ${act.startTimeText}–${act.endTimeText}` : ''}${act.location ? ` · ${act.location}` : ''}`,
          linkedMindspaceRefs: act.linkedMindspaceRefs ?? [],
          isMissing: false,
        };
      }
    } else if (sourceKind === 'mihogar_task') {
      const t = tasks.find((x) => String(x.taskId) === sourceId);
      if (t) {
        return {
          sourceKind,
          sourceId,
          homeId: t.homeId,
          title: t.title,
          badge: `Task · ${t.priority}`,
          subtitle: `Due ${t.dueDateIso}${t.dueTimeText ? ` ${t.dueTimeText}` : ''} · ${t.isCompleted ? 'Completed' : 'Pending'}`,
          linkedMindspaceRefs: t.linkedMindspaceRefs ?? [],
          isMissing: false,
        };
      }
    } else if (sourceKind === 'mihogar_chore') {
      const c = chores.find((x) => String(x.choreId) === sourceId);
      if (c) {
        return {
          sourceKind,
          sourceId,
          homeId: c.homeId,
          title: c.title,
          badge: `Household Chore · ${c.scheduleMode}`,
          subtitle: `Next due ${c.nextDueDateIso}`,
          linkedMindspaceRefs: c.linkedMindspaceRefs ?? [],
          isMissing: false,
        };
      }
    } else if (sourceKind === 'mihogar_day_off') {
      const d = daysOff.find((x) => String(x.dayOffId) === sourceId);
      if (d) {
        return {
          sourceKind,
          sourceId,
          homeId: d.homeId,
          title: d.title,
          badge: 'Day Off',
          subtitle: `${d.startDateIso}${d.endDateIso && d.endDateIso !== d.startDateIso ? ` → ${d.endDateIso}` : ''}${d.isFullDay ? ' · Full Day' : ` · ${d.startTimeText}–${d.endTimeText}`}`,
          linkedMindspaceRefs: d.linkedMindspaceRefs ?? [],
          isMissing: false,
        };
      }
    } else if (sourceKind === 'finance_deadline') {
      const dl = overlays.financeDeadlines.find((x) => x.id === sourceId);
      if (dl) {
        return {
          sourceKind,
          sourceId,
          homeId: null,
          title: dl.title,
          badge: 'Finance Deadline',
          subtitle: `${dl.dueDateIso} · $${dl.amountClp.toLocaleString('es-CL')} ${dl.currency} · ${dl.isPaid ? 'Paid' : 'Unpaid'}`,
          linkedMindspaceRefs: dl.linkedMindspaceRefs ?? [],
          isMissing: false,
        };
      }
    }
    return {
      sourceKind,
      sourceId,
      homeId: null,
      title: `Archived or Unloaded Event (${sourceId})`,
      badge: 'Archived/Deleted Event',
      subtitle: `${sourceKind} · ${sourceId}`,
      linkedMindspaceRefs: [] as LinkedMindspaceRefDto[],
      isMissing: true,
    };
  }, [selectedTarget, activities, tasks, chores, daysOff, overlays.financeDeadlines]);

  const openMindspaceDrawer = (sourceKind: CalendarMindspaceSourceKind, sourceId: string) => {
    setDrawerNotice(null);
    setSelectedTarget({ sourceKind, sourceId });
  };

  const handleJumpToMindspaceRef = (ref: LinkedMindspaceRefDto) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams({ layerId: ref.layerId });
    if (ref.nodeId) {
      params.set('nodeId', ref.nodeId);
      params.set('zoom', '1.15');
    }
    window.location.hash = `#/mindspace?${params.toString()}`;
  };

  const handlePlaceInMindspaceLayer = async () => {
    if (!resolvedDrawerEvent || !targetLayerId || resolvedDrawerEvent.isMissing) return;
    setDrawerBusy(true);
    setError(null);
    setDrawerNotice(null);
    try {
      await mindspaceApi.placeCalendarNode(targetLayerId, {
        sourceKind: resolvedDrawerEvent.sourceKind,
        sourceId: resolvedDrawerEvent.sourceId,
        homeId: resolvedDrawerEvent.homeId,
        linkedNodeIds: connectNodeId ? [connectNodeId] : undefined,
      });
      await loadAll();
      const layerRes = await mindspaceApi.listNodes(targetLayerId).catch(() => null);
      if (layerRes) setTargetLayerNodes(layerRes.nodes);
      setDrawerNotice('Placed calendar event card in Mind Space layer.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleLinkToExistingMindspaceNode = async () => {
    if (!resolvedDrawerEvent || !targetLayerId || !connectNodeId || resolvedDrawerEvent.isMissing) {
      return;
    }
    setDrawerBusy(true);
    setError(null);
    setDrawerNotice(null);
    try {
      await mindspaceApi.createCalendarLink({
        sourceKind: resolvedDrawerEvent.sourceKind,
        sourceId: resolvedDrawerEvent.sourceId,
        homeId: resolvedDrawerEvent.homeId,
        layerId: targetLayerId,
        nodeId: connectNodeId,
        linkRole: 'reference',
        label: resolvedDrawerEvent.title,
      });
      await loadAll();
      setDrawerNotice('Linked calendar event to Mind Space object.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrawerBusy(false);
    }
  };

  const handleUnlinkMindspaceRef = async (linkId: string) => {
    setDrawerBusy(true);
    setError(null);
    setDrawerNotice(null);
    try {
      await mindspaceApi.deleteCalendarLink(linkId);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrawerBusy(false);
    }
  };

  const renderMindspaceButton = (
    sourceKind: CalendarMindspaceSourceKind,
    sourceId: string,
    refs?: LinkedMindspaceRefDto[],
  ) => {
    const count = refs?.length ?? 0;
    return (
      <button
        type="button"
        data-testid={`calendar-open-mindspace-${sourceKind}-${sourceId}`}
        onClick={(e) => {
          e.stopPropagation();
          openMindspaceDrawer(sourceKind, sourceId);
        }}
        className="rounded border px-1.5 py-0.5 text-[10px] font-medium shrink-0"
        style={{
          borderColor: count > 0 ? 'var(--accent)' : 'var(--border-subtle)',
          backgroundColor: count > 0 ? 'rgba(99, 102, 241, 0.14)' : 'var(--bg-elevated)',
        }}
        title="View or place in Mind Space"
      >
        Mind Space{count > 0 ? ` (${count})` : ''}
      </button>
    );
  };

  const schedule = useMemo(
    () => resolveCalendarSchedule(activities, daysOff, rangeFrom, rangeTo, viewerUserId),
    [activities, daysOff, rangeFrom, rangeTo, viewerUserId],
  );

  const didOverlayItems: DidFrontOverlayDto[] = useMemo(
    () => overlays.didSwitches ?? overlays.didFrontHistory ?? [],
    [overlays],
  );

  const navigatePeriod = (dir: -1 | 1) => {
    if (tab === 'day') {
      setAnchorDate((d) => addDaysIso(d, dir));
    } else if (tab === 'month') {
      const [y, m] = anchorDate.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchorDate(dt.toISOString().slice(0, 10));
    } else {
      setAnchorDate((d) => addDaysIso(d, dir * 7));
    }
  };

  const handleSyncMihogar = async () => {
    setBusy(true);
    setError(null);
    try {
      await calendarApi.syncMihogar();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteTask = async (task: CalendarTaskDto) => {
    try {
      const updated = await calendarApi.completeTask(task.taskId, !task.isCompleted, task.homeId);
      setTasks((prev) => prev.map((t) => (t.taskId === task.taskId ? updated : t)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteTask = async (task: CalendarTaskDto) => {
    try {
      await calendarApi.deleteTask(task.taskId, task.homeId);
      setTasks((prev) => prev.filter((t) => t.taskId !== task.taskId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCompleteChore = async (chore: HouseholdChoreDto, dateIso?: string) => {
    try {
      const updated = await calendarApi.completeChore(
        chore.choreId,
        dateIso || todayIsoLocal(),
        chore.homeId,
      );
      setChores((prev) => prev.map((c) => (c.choreId === chore.choreId ? updated : c)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteChore = async (chore: HouseholdChoreDto) => {
    try {
      await calendarApi.deleteChore(chore.choreId, chore.homeId);
      setChores((prev) => prev.filter((c) => c.choreId !== chore.choreId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await calendarApi.createActivity({
        title: actTitle.trim(),
        activityType: actType,
        visibilityScope: actScope,
        isRecurringWeekly: actRecurring,
        startDateIso: actStartDate,
        endDateIso: actRecurring ? actEndDate : actEndDate || actStartDate,
        isAllDay: actAllDay,
        startTimeText: actAllDay ? '' : actStartTime,
        endTimeText: actAllDay ? '' : actEndTime,
        location: actLocation.trim(),
        blocksJson: JSON.stringify(actBlocks),
        lunchBreaksJson: JSON.stringify(actLunchBreaks),
      });
      setActivities((prev) => [...prev, created]);
      setActTitle('');
      setActBlocks([]);
      setActLunchBreaks([]);
      setComposer('none');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDayOff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await calendarApi.createDayOff({
        title: offTitle.trim(),
        startDateIso: offStartDate,
        endDateIso: offEndDate || offStartDate,
        isFullDay: offFullDay,
        startTimeText: offFullDay ? '' : offStartTime,
        endTimeText: offFullDay ? '' : offEndTime,
        targetActivityType: offTargetType,
        targetActivityId:
          offTargetType === 'SPECIFIC' && offTargetActId ? Number(offTargetActId) : null,
      });
      setDaysOff((prev) => [...prev, created]);
      setOffTitle('');
      setComposer('none');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await calendarApi.createTask({
        title: taskTitle.trim(),
        dueDateIso: taskDueDate,
        priority: taskPriority,
      });
      setTasks((prev) => [...prev, created]);
      setTaskTitle('');
      setComposer('none');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateChore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!choreTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await calendarApi.createChore({
        title: choreTitle.trim(),
        scheduleMode: choreMode,
        repeatEveryDays: Math.max(1, Number(choreEveryDays) || 1),
        daysOfWeekCsv: choreDaysCsv.trim(),
        nextDueDateIso: choreNextDue,
      });
      setChores((prev) => [...prev, created]);
      setChoreTitle('');
      setComposer('none');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-lg font-semibold">Unified Calendar</h2>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {rangeFrom === rangeTo ? rangeFrom : `${rangeFrom} → ${rangeTo}`}
            </p>
          </div>

          <div
            className="inline-flex rounded-lg border overflow-hidden"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {(['day', 'week', 'month', 'tasks', 'chores'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className="px-3 py-1.5 text-xs font-medium capitalize"
                style={{
                  backgroundColor: tab === t ? 'var(--accent)' : 'var(--bg-elevated)',
                  color: tab === t ? '#ffffff' : 'var(--text-primary)',
                }}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigatePeriod(-1)}
            className="rounded-lg border px-2.5 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Prev
          </button>
          <button
            type="button"
            onClick={() => setAnchorDate(todayIsoLocal())}
            className="rounded-lg border px-2.5 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => navigatePeriod(1)}
            className="rounded-lg border px-2.5 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            Next
          </button>
          <input
            type="date"
            aria-label="Calendar Anchor Date"
            value={anchorDate}
            onChange={(e) => {
              if (e.target.value) setAnchorDate(e.target.value);
            }}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          />
        </div>
      </div>

      {/* Overlays & Quick Actions Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              data-testid="calendar-overlay-toggle-finance"
              aria-label="Finance Deadlines Overlay"
              checked={showFinance}
              onChange={(e) => setShowFinance(e.target.checked)}
            />
            <span>Finance Deadlines ({overlays.financeDeadlines.length})</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer font-medium">
            <input
              type="checkbox"
              data-testid="calendar-overlay-toggle-did"
              aria-label="DID Front History Overlay"
              checked={showDid}
              onChange={(e) => setShowDid(e.target.checked)}
            />
            <span>DID Front History ({didOverlayItems.length})</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setComposer((c) => (c === 'activity' ? 'none' : 'activity'))}
            className="rounded-lg border px-2.5 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            + Activity
          </button>
          <button
            type="button"
            onClick={() => setComposer((c) => (c === 'dayoff' ? 'none' : 'dayoff'))}
            className="rounded-lg border px-2.5 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            + Day Off
          </button>
          <button
            type="button"
            onClick={() => setComposer((c) => (c === 'task' ? 'none' : 'task'))}
            className="rounded-lg border px-2.5 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            + Task
          </button>
          <button
            type="button"
            onClick={() => setComposer((c) => (c === 'chore' ? 'none' : 'chore'))}
            className="rounded-lg border px-2.5 py-1 font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
          >
            + Chore
          </button>
          {mihogarConnected && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSyncMihogar()}
              className="rounded-lg px-2.5 py-1 font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Sync MiHogar
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)', backgroundColor: 'rgba(239,68,68,0.08)' }}
        >
          {error}
        </div>
      )}

      {/* Event Detail & Mind Space Integration Drawer */}
      {resolvedDrawerEvent && (
        <div
          data-testid="calendar-mindspace-drawer"
          className="rounded-xl border p-4 space-y-4 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--accent)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span
                  className="rounded px-2 py-0.5 text-[10px] font-semibold"
                  style={{ backgroundColor: 'rgba(99, 102, 241, 0.16)', color: 'var(--accent)' }}
                >
                  {resolvedDrawerEvent.badge}
                </span>
                <h3 className="text-sm font-semibold">{resolvedDrawerEvent.title}</h3>
              </div>
              <p className="mt-1 opacity-75">{resolvedDrawerEvent.subtitle}</p>
            </div>
            <button
              type="button"
              data-testid="calendar-mindspace-drawer-close"
              onClick={() => setSelectedTarget(null)}
              className="rounded border px-2.5 py-1 font-medium"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
            >
              Close
            </button>
          </div>

          {drawerNotice && (
            <div
              className="rounded border px-2.5 py-1.5"
              style={{ borderColor: 'var(--accent)', backgroundColor: 'rgba(99, 102, 241, 0.08)' }}
            >
              {drawerNotice}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Linked in Mind Space */}
            <div
              data-testid="calendar-linked-mindspace-section"
              className="rounded-lg border p-3 space-y-2"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
            >
              <div className="font-semibold">
                Linked in Mind Space ({resolvedDrawerEvent.linkedMindspaceRefs.length})
              </div>
              {resolvedDrawerEvent.linkedMindspaceRefs.length === 0 ? (
                <p style={{ color: 'var(--text-muted)' }}>
                  Not placed or linked in Mind Space yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {resolvedDrawerEvent.linkedMindspaceRefs.map((ref) => (
                    <div
                      key={ref.linkId}
                      data-testid={`calendar-mindspace-ref-${ref.linkId}`}
                      className="rounded border p-2 flex flex-wrap items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">
                          {ref.layerName}
                          {ref.nodeLabel ? ` · ${ref.nodeLabel}` : ''}
                        </div>
                        <div className="text-[10px] opacity-70">
                          {ref.linkRole === 'card' ? 'Canvas Card' : 'Linked Object'}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`calendar-jump-mindspace-${ref.linkId}`}
                          onClick={() => handleJumpToMindspaceRef(ref)}
                          className="rounded px-2 py-1 font-medium text-white"
                          style={{ backgroundColor: 'var(--accent)' }}
                        >
                          Jump to Mind Space
                        </button>
                        <button
                          type="button"
                          disabled={drawerBusy}
                          data-testid={`calendar-unlink-mindspace-${ref.linkId}`}
                          onClick={() => void handleUnlinkMindspaceRef(ref.linkId)}
                          className="rounded border px-2 py-1"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          Unlink
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Place in Mind Space Layer Picker */}
            <div
              data-testid="calendar-place-mindspace-section"
              className="rounded-lg border p-3 space-y-2.5"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
            >
              <div className="font-semibold">Place in Mind Space Layer</div>
              <label className="block space-y-1">
                <span className="opacity-80">Target Layer</span>
                <select
                  aria-label="Target Mind Space Layer"
                  data-testid="calendar-place-layer-select"
                  value={targetLayerId}
                  onChange={(e) => setTargetLayerId(e.target.value)}
                  className="w-full rounded border px-2 py-1.5"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  {mindspaceLayers.map((layer) => (
                    <option key={layer.id} value={layer.id}>
                      {layer.folderPath ? `${layer.folderPath} / ${layer.name}` : layer.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="opacity-80">Connect / Link Existing Object (optional)</span>
                <select
                  aria-label="Connect or Link Mind Space Object"
                  data-testid="calendar-place-node-select"
                  value={connectNodeId}
                  onChange={(e) => setConnectNodeId(e.target.value)}
                  className="w-full rounded border px-2 py-1.5"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">None (place standalone card)</option>
                  {targetLayerNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label || n.text?.split('\n')[0]?.slice(0, 48) || n.id}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="calendar-place-card-btn"
                  disabled={drawerBusy || !targetLayerId || resolvedDrawerEvent.isMissing}
                  onClick={() => void handlePlaceInMindspaceLayer()}
                  className="rounded px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Place in Mind Space
                </button>
                {connectNodeId && (
                  <button
                    type="button"
                    data-testid="calendar-link-object-btn"
                    disabled={drawerBusy || !targetLayerId || resolvedDrawerEvent.isMissing}
                    onClick={() => void handleLinkToExistingMindspaceNode()}
                    className="rounded border px-2.5 py-1.5 font-medium disabled:opacity-50"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
                  >
                    Link to Selected Object
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Composers */}
      {composer === 'activity' && (
        <form
          onSubmit={handleCreateActivity}
          className="rounded-xl border p-4 space-y-3 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-sm font-semibold">New Calendar Activity</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <label className="sm:col-span-2 space-y-1">
              <span>Title</span>
              <input
                type="text"
                value={actTitle}
                onChange={(e) => setActTitle(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Type</span>
              <select
                value={actType}
                onChange={(e) => setActType(e.target.value as 'CLASS' | 'WORK' | 'EVENT')}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="EVENT">EVENT</option>
                <option value="WORK">WORK</option>
                <option value="CLASS">CLASS</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Visibility</span>
              <select
                value={actScope}
                onChange={(e) => setActScope(e.target.value as 'EVERYONE' | 'SELF')}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="EVERYONE">EVERYONE</option>
                <option value="SELF">SELF</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Start Date</span>
              <input
                type="date"
                value={actStartDate}
                onChange={(e) => setActStartDate(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>End Date (empty = open weekly)</span>
              <input
                type="date"
                value={actEndDate}
                onChange={(e) => setActEndDate(e.target.value)}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Start Time</span>
              <input
                type="time"
                disabled={actAllDay}
                value={actStartTime}
                onChange={(e) => setActStartTime(e.target.value)}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>End Time</span>
              <input
                type="time"
                disabled={actAllDay}
                value={actEndTime}
                onChange={(e) => setActEndTime(e.target.value)}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={actRecurring}
                onChange={(e) => setActRecurring(e.target.checked)}
              />
              <span>Recurring Weekly</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={actAllDay}
                onChange={(e) => setActAllDay(e.target.checked)}
              />
              <span>All Day</span>
            </label>
            <input
              type="text"
              placeholder="Location"
              value={actLocation}
              onChange={(e) => setActLocation(e.target.value)}
              className="rounded border px-2 py-1"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
            />
          </div>

          {/* Weekly Blocks Builder */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium">Schedule Blocks ({actBlocks.length})</span>
              <button
                type="button"
                onClick={() =>
                  setActBlocks((b) => [
                    ...b,
                    {
                      dayOfWeek: 1,
                      blockLabel: `Bloque ${b.length + 1}`,
                      startTime: '08:30',
                      endTime: '10:00',
                      location: actLocation,
                    },
                  ])
                }
                className="rounded border px-2 py-0.5"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                + Block Slot
              </button>
            </div>
            {actBlocks.map((blk, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <select
                  value={blk.dayOfWeek}
                  onChange={(e) =>
                    setActBlocks((prev) =>
                      prev.map((x, i) =>
                        i === idx ? { ...x, dayOfWeek: Number(e.target.value) } : x,
                      ),
                    )
                  }
                  className="rounded border px-1.5 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                >
                  {WEEKDAY_LABELS.map((lbl, dIdx) => (
                    <option key={lbl} value={dIdx + 1}>
                      {lbl}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={blk.blockLabel}
                  onChange={(e) =>
                    setActBlocks((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, blockLabel: e.target.value } : x)),
                    )
                  }
                  placeholder="Label"
                  className="rounded border px-1.5 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
                <input
                  type="time"
                  value={blk.startTime}
                  onChange={(e) =>
                    setActBlocks((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, startTime: e.target.value } : x)),
                    )
                  }
                  className="rounded border px-1.5 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
                <input
                  type="time"
                  value={blk.endTime}
                  onChange={(e) =>
                    setActBlocks((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, endTime: e.target.value } : x)),
                    )
                  }
                  className="rounded border px-1.5 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
                <input
                  type="text"
                  value={blk.location}
                  placeholder="Room/Location"
                  onChange={(e) =>
                    setActBlocks((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, location: e.target.value } : x)),
                    )
                  }
                  className="rounded border px-1.5 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="button"
                  onClick={() => setActBlocks((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-red-400"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          {/* Lunch Breaks Builder */}
          {(actType === 'WORK' || actType === 'CLASS') && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium">Lunch Breaks ({actLunchBreaks.length})</span>
                <button
                  type="button"
                  onClick={() =>
                    setActLunchBreaks((l) => [
                      ...l,
                      { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' },
                    ])
                  }
                  className="rounded border px-2 py-0.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  + Lunch Break
                </button>
              </div>
              {actLunchBreaks.map((lb, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2">
                  <select
                    value={lb.dayOfWeek}
                    onChange={(e) =>
                      setActLunchBreaks((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, dayOfWeek: Number(e.target.value) } : x,
                        ),
                      )
                    }
                    className="rounded border px-1.5 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  >
                    {WEEKDAY_LABELS.map((lbl, dIdx) => (
                      <option key={lbl} value={dIdx + 1}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                  <input
                    type="time"
                    value={lb.startTime}
                    onChange={(e) =>
                      setActLunchBreaks((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, startTime: e.target.value } : x)),
                      )
                    }
                    className="rounded border px-1.5 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                  <input
                    type="time"
                    value={lb.endTime}
                    onChange={(e) =>
                      setActLunchBreaks((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, endTime: e.target.value } : x)),
                      )
                    }
                    className="rounded border px-1.5 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setActLunchBreaks((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-red-400"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposer('none')}
              className="rounded border px-3 py-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded px-3 py-1 text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save Activity
            </button>
          </div>
        </form>
      )}

      {composer === 'dayoff' && (
        <form
          onSubmit={handleCreateDayOff}
          className="rounded-xl border p-4 space-y-3 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-sm font-semibold">New Day Off / Partial Leave</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <label className="sm:col-span-2 space-y-1">
              <span>Title</span>
              <input
                type="text"
                value={offTitle}
                onChange={(e) => setOffTitle(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Start Date</span>
              <input
                type="date"
                value={offStartDate}
                onChange={(e) => setOffStartDate(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>End Date</span>
              <input
                type="date"
                value={offEndDate}
                onChange={(e) => setOffEndDate(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Target Activity Type</span>
              <select
                value={offTargetType}
                onChange={(e) =>
                  setOffTargetType(
                    e.target.value as 'ALL' | 'WORK' | 'CLASS' | 'EVENT' | 'SPECIFIC',
                  )
                }
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="ALL">ALL</option>
                <option value="WORK">WORK</option>
                <option value="CLASS">CLASS</option>
                <option value="EVENT">EVENT</option>
                <option value="SPECIFIC">SPECIFIC</option>
              </select>
            </label>
            {offTargetType === 'SPECIFIC' && (
              <label className="space-y-1">
                <span>Specific Activity</span>
                <select
                  value={offTargetActId}
                  onChange={(e) => setOffTargetActId(e.target.value)}
                  className="w-full rounded border px-2 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">Select activity...</option>
                  {activities.map((a) => (
                    <option key={a.activityId} value={String(a.activityId)}>
                      {a.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="inline-flex items-center gap-1.5 pt-4">
              <input
                type="checkbox"
                checked={offFullDay}
                onChange={(e) => setOffFullDay(e.target.checked)}
              />
              <span>Full Day</span>
            </label>
            {!offFullDay && (
              <>
                <label className="space-y-1">
                  <span>From Time</span>
                  <input
                    type="time"
                    value={offStartTime}
                    onChange={(e) => setOffStartTime(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
                <label className="space-y-1">
                  <span>To Time</span>
                  <input
                    type="time"
                    value={offEndTime}
                    onChange={(e) => setOffEndTime(e.target.value)}
                    className="w-full rounded border px-2 py-1"
                    style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
              </>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposer('none')}
              className="rounded border px-3 py-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded px-3 py-1 text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save Day Off
            </button>
          </div>
        </form>
      )}

      {composer === 'task' && (
        <form
          onSubmit={handleCreateTask}
          className="rounded-xl border p-4 space-y-3 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-sm font-semibold">New Task</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="space-y-1">
              <span>Title</span>
              <input
                type="text"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Due Date</span>
              <input
                type="date"
                value={taskDueDate}
                onChange={(e) => setTaskDueDate(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Priority</span>
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as 'LOW' | 'NORMAL' | 'HIGH')}
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="LOW">LOW</option>
                <option value="NORMAL">NORMAL</option>
                <option value="HIGH">HIGH</option>
              </select>
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposer('none')}
              className="rounded border px-3 py-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded px-3 py-1 text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save Task
            </button>
          </div>
        </form>
      )}

      {composer === 'chore' && (
        <form
          onSubmit={handleCreateChore}
          className="rounded-xl border p-4 space-y-3 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h3 className="text-sm font-semibold">New Household Chore</h3>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <label className="space-y-1">
              <span>Title</span>
              <input
                type="text"
                value={choreTitle}
                onChange={(e) => setChoreTitle(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="space-y-1">
              <span>Schedule Mode</span>
              <select
                value={choreMode}
                onChange={(e) =>
                  setChoreMode(e.target.value as 'EVERY_N_DAYS' | 'WEEKLY_DAYS' | 'ONCE')
                }
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="EVERY_N_DAYS">EVERY_N_DAYS</option>
                <option value="WEEKLY_DAYS">WEEKLY_DAYS</option>
                <option value="ONCE">ONCE</option>
              </select>
            </label>
            {choreMode === 'EVERY_N_DAYS' && (
              <label className="space-y-1">
                <span>Repeat Every (Days)</span>
                <input
                  type="number"
                  min="1"
                  value={choreEveryDays}
                  onChange={(e) => setChoreEveryDays(e.target.value)}
                  className="w-full rounded border px-2 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            )}
            {choreMode === 'WEEKLY_DAYS' && (
              <label className="space-y-1">
                <span>Days of Week (1=Mon..7=Sun)</span>
                <input
                  type="text"
                  value={choreDaysCsv}
                  onChange={(e) => setChoreDaysCsv(e.target.value)}
                  placeholder="1,3,5"
                  className="w-full rounded border px-2 py-1"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            )}
            <label className="space-y-1">
              <span>Next Due Date</span>
              <input
                type="date"
                value={choreNextDue}
                onChange={(e) => setChoreNextDue(e.target.value)}
                required
                className="w-full rounded border px-2 py-1"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setComposer('none')}
              className="rounded border px-3 py-1"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded px-3 py-1 text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save Chore
            </button>
          </div>
        </form>
      )}

      {/* Main Calendar Grid Container */}
      <div
        data-testid="calendar-grid"
        className="rounded-xl border p-4 space-y-4"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        {loading && activities.length === 0 && tasks.length === 0 && chores.length === 0 && (
          <div className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>
            Loading schedule...
          </div>
        )}

        {/* DAY VIEW */}
        {tab === 'day' && (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold">Day Timeline — {anchorDate}</h3>
            {(schedule.suspendedByDay?.[anchorDate]?.length ?? 0) > 0 && (
              <div
                className="rounded-lg border px-3 py-2 text-xs"
                style={{ borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.1)' }}
              >
                Suspended by Day Off: {schedule.suspendedByDay?.[anchorDate]?.join(', ')}
              </div>
            )}
            {(schedule.days[anchorDate] ?? []).map((slot, idx) => {
              const parentAct = activities.find((a) => a.activityId === slot.activityId);
              return (
                <div
                  key={`${slot.activityId}-${slot.startTime}-${idx}`}
                  className="rounded-lg border-l-4 border p-3 text-xs flex items-center justify-between gap-2"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    borderLeftColor: argbToCssHex(slot.colorHex),
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div>
                    <div className="font-semibold">
                      {slot.title}
                      {slot.blockLabel ? ` · ${slot.blockLabel}` : ''}
                    </div>
                    <div className="opacity-75">
                      {slot.startTime} – {slot.endTime}
                      {slot.location ? ` · ${slot.location}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {renderMindspaceButton(
                      'mihogar_activity',
                      String(slot.activityId),
                      parentAct?.linkedMindspaceRefs,
                    )}
                    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                      {slot.isLunchCut ? 'LUNCH' : slot.activityType}
                    </span>
                  </div>
                </div>
              );
            })}
            {(schedule.days[anchorDate] ?? []).length === 0 && (
              <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                No scheduled activity blocks on {anchorDate}.
              </p>
            )}
          </div>
        )}

        {/* WEEK VIEW */}
        {tab === 'week' && (
          <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
            {visibleDates.map((dateIso, i) => {
              const daySlots = schedule.days[dateIso] ?? [];
              const suspended = schedule.suspendedByDay?.[dateIso] ?? [];
              const dayOffs = daysOff.filter(
                (d) =>
                  !d.isDeleted &&
                  dateIso >= d.startDateIso &&
                  dateIso <= (d.endDateIso || d.startDateIso),
              );
              const dayTasks = tasks.filter((t) => !t.isDeleted && t.dueDateIso === dateIso);
              const dayChores = chores.filter((c) => doesChoreOccurOnDate(c, dateIso));
              const dayFinance = showFinance
                ? overlays.financeDeadlines.filter((f) => f.dueDateIso === dateIso)
                : [];
              const dayDid = showDid
                ? didOverlayItems.filter((sw) => {
                    const sIso = msToIsoDate(sw.startTimeMs);
                    const eIso = sw.endTimeMs ? msToIsoDate(sw.endTimeMs) : dateIso;
                    return dateIso >= sIso && dateIso <= eIso;
                  })
                : [];

              return (
                <div
                  key={dateIso}
                  className="rounded-lg border p-2 space-y-2 min-h-[180px] text-xs"
                  style={{
                    borderColor: dateIso === anchorDate ? 'var(--accent)' : 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setAnchorDate(dateIso);
                      setTab('day');
                    }}
                    className="w-full text-left font-semibold border-b pb-1 flex items-center justify-between"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <span>{WEEKDAY_LABELS[i]}</span>
                    <span className="text-[11px] opacity-70">{dateIso.slice(5)}</span>
                  </button>

                  {dayOffs.map((off) => (
                    <div
                      key={`off-${off.dayOffId}`}
                      className="rounded px-1.5 py-1 text-[11px] border space-y-1"
                      style={{ borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.12)' }}
                    >
                      <div className="font-medium truncate">{off.title}</div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="opacity-75">
                          {off.isFullDay ? 'Full day off' : `${off.startTimeText}-${off.endTimeText}`}
                        </span>
                        {renderMindspaceButton(
                          'mihogar_day_off',
                          String(off.dayOffId),
                          off.linkedMindspaceRefs,
                        )}
                      </div>
                    </div>
                  ))}

                  {suspended.length > 0 && (
                    <div className="text-[10px] opacity-65 italic">
                      Suspended: {suspended.join(', ')}
                    </div>
                  )}

                  {daySlots.map((slot, idx) => {
                    const parentAct = activities.find((a) => a.activityId === slot.activityId);
                    return (
                      <div
                        key={`${slot.activityId}-${slot.startTime}-${idx}`}
                        className="rounded border-l-2 px-1.5 py-1 text-[11px] space-y-1"
                        style={{
                          borderLeftColor: argbToCssHex(slot.colorHex),
                          backgroundColor: 'var(--bg-elevated)',
                        }}
                      >
                        <div className="font-medium truncate">
                          {slot.title}
                          {slot.blockLabel ? ` · ${slot.blockLabel}` : ''}
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="opacity-75 truncate">
                            {slot.startTime}–{slot.endTime}
                            {slot.location ? ` · ${slot.location}` : ''}
                          </span>
                          {renderMindspaceButton(
                            'mihogar_activity',
                            String(slot.activityId),
                            parentAct?.linkedMindspaceRefs,
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {dayTasks.map((t) => (
                    <div
                      key={`task-${t.taskId}`}
                      className="rounded border px-1.5 py-1 text-[11px] flex items-center justify-between gap-1"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <span className={t.isCompleted ? 'line-through opacity-60 truncate' : 'truncate'}>
                        ☑ {t.title}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {renderMindspaceButton('mihogar_task', String(t.taskId), t.linkedMindspaceRefs)}
                        <button
                          type="button"
                          onClick={() => void handleCompleteTask(t)}
                          className="text-[10px] underline shrink-0"
                        >
                          {t.isCompleted ? 'Undo' : 'Done'}
                        </button>
                      </div>
                    </div>
                  ))}

                  {dayChores.map((c) => (
                    <div
                      key={`chore-${c.choreId}`}
                      className="rounded border px-1.5 py-1 text-[11px] flex items-center justify-between gap-1"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <span className="truncate">🧹 {c.title}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        {renderMindspaceButton('mihogar_chore', String(c.choreId), c.linkedMindspaceRefs)}
                        <button
                          type="button"
                          onClick={() => void handleCompleteChore(c, dateIso)}
                          className="text-[10px] underline shrink-0"
                        >
                          Mark Done
                        </button>
                      </div>
                    </div>
                  ))}

                  {dayFinance.map((dl) => (
                    <div
                      key={`fin-${dl.id}`}
                      data-paid={dl.isPaid ? 'true' : 'false'}
                      className="rounded border px-1.5 py-1 text-[11px] space-y-1"
                      style={{
                        borderColor: dl.isPaid ? 'var(--success)' : '#ef4444',
                        backgroundColor: dl.isPaid
                          ? 'rgba(16, 185, 129, 0.12)'
                          : 'rgba(239, 68, 68, 0.12)',
                      }}
                    >
                      <div className="font-medium truncate">{dl.title}</div>
                      <div className="flex items-center justify-between text-[10px] opacity-85">
                        <span>${dl.amountClp.toLocaleString('es-CL')} {dl.currency}</span>
                        <span>{dl.isPaid ? 'Paid' : 'Unpaid'}</span>
                      </div>
                      <div className="flex justify-end">
                        {renderMindspaceButton('finance_deadline', dl.id, dl.linkedMindspaceRefs)}
                      </div>
                    </div>
                  ))}

                  {dayDid.map((sw) => (
                    <div
                      key={`did-${sw.id}`}
                      className="rounded border-l-2 px-1.5 py-1 text-[11px]"
                      style={{
                        borderLeftColor: sw.colors[0] || '#8b5cf6',
                        backgroundColor: 'rgba(139, 92, 246, 0.12)',
                      }}
                    >
                      <div className="font-medium truncate">
                        {sw.memberNames.join(' + ')}
                      </div>
                      <div className="text-[10px] opacity-75">
                        {msToTimeLabel(sw.startTimeMs)}
                        {sw.endTimeMs ? `–${msToTimeLabel(sw.endTimeMs)}` : '–now'}
                        {sw.customStatus ? ` · ${sw.customStatus}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {/* MONTH VIEW */}
        {tab === 'month' && (
          <div className="grid grid-cols-7 gap-1.5 text-xs">
            {WEEKDAY_LABELS.map((lbl) => (
              <div key={lbl} className="text-center font-semibold py-1 opacity-70">
                {lbl}
              </div>
            ))}
            {visibleDates.map((dateIso) => {
              const slots = schedule.days[dateIso] ?? [];
              const dayTasks = tasks.filter((t) => !t.isDeleted && t.dueDateIso === dateIso);
              const dayChores = chores.filter((c) => doesChoreOccurOnDate(c, dateIso));
              const dayFinance = showFinance
                ? overlays.financeDeadlines.filter((f) => f.dueDateIso === dateIso)
                : [];
              const inMonth = dateIso.slice(0, 7) === anchorDate.slice(0, 7);
              return (
                <button
                  key={dateIso}
                  type="button"
                  onClick={() => {
                    setAnchorDate(dateIso);
                    setTab('day');
                  }}
                  className="rounded-lg border p-1.5 min-h-[78px] text-left flex flex-col gap-1"
                  style={{
                    borderColor: dateIso === anchorDate ? 'var(--accent)' : 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-canvas)',
                    opacity: inMonth ? 1 : 0.45,
                  }}
                >
                  <span className="font-semibold text-[11px]">{Number(dateIso.slice(8))}</span>
                  {slots.slice(0, 2).map((s, idx) => (
                    <span
                      key={idx}
                      className="truncate rounded px-1 text-[10px]"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      {s.title}
                    </span>
                  ))}
                  {dayTasks.length > 0 && (
                    <span className="text-[10px] opacity-75">{dayTasks.length} task(s)</span>
                  )}
                  {dayChores.length > 0 && (
                    <span className="text-[10px] opacity-75">{dayChores.length} chore(s)</span>
                  )}
                  {dayFinance.map((dl) => (
                    <span
                      key={dl.id}
                      data-paid={dl.isPaid ? 'true' : 'false'}
                      className="truncate rounded px-1 text-[10px]"
                      style={{ backgroundColor: 'rgba(239, 68, 68, 0.15)' }}
                    >
                      {dl.title} ({dl.isPaid ? 'Paid' : 'Unpaid'})
                    </span>
                  ))}
                </button>
              );
            })}
          </div>
        )}

        {/* TASKS VIEW */}
        {tab === 'tasks' && (
          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold">Tasks ({tasks.length})</h3>
            {tasks.length === 0 ? (
              <p className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                No tasks yet. Click &ldquo;+ Task&rdquo; to create one.
              </p>
            ) : (
              tasks.map((t) => (
                <div
                  key={t.taskId}
                  className="flex items-center justify-between gap-3 rounded-lg border p-3"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                >
                  <label className="flex items-center gap-2 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={t.isCompleted}
                      onChange={() => void handleCompleteTask(t)}
                    />
                    <div className="min-w-0">
                      <div className={t.isCompleted ? 'line-through opacity-60 font-medium' : 'font-medium'}>
                        {t.title}
                      </div>
                      <div className="opacity-70">
                        Due {t.dueDateIso} {t.dueTimeText} · Priority: {t.priority}
                      </div>
                    </div>
                  </label>
                  <div className="flex items-center gap-2 shrink-0">
                    {renderMindspaceButton('mihogar_task', String(t.taskId), t.linkedMindspaceRefs)}
                    <button
                      type="button"
                      onClick={() => void handleDeleteTask(t)}
                      className="rounded border px-2 py-1"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* CHORES VIEW */}
        {tab === 'chores' && (
          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold">Household Chores ({chores.length})</h3>
            {chores.length === 0 ? (
              <p className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                No household chores yet. Click &ldquo;+ Chore&rdquo; to create one.
              </p>
            ) : (
              chores.map((c) => {
                const history = parseChoreCompletionHistory(c.completionHistoryJson);
                const isExpanded = expandedChoreId === c.choreId;
                return (
                  <div
                    key={c.choreId}
                    className="rounded-lg border p-3 space-y-2"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm">{c.title}</div>
                        <div className="opacity-75">
                          Next due: <span className="font-medium">{c.nextDueDateIso}</span> · Mode:{' '}
                          {c.scheduleMode}
                          {c.scheduleMode === 'EVERY_N_DAYS' ? ` (${c.repeatEveryDays}d)` : ''}
                          {c.lastDoneDateText ? ` · Last done: ${c.lastDoneDateText}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {renderMindspaceButton(
                          'mihogar_chore',
                          String(c.choreId),
                          c.linkedMindspaceRefs,
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCompleteChore(c)}
                          className="rounded px-2.5 py-1 text-white"
                          style={{ backgroundColor: 'var(--accent)' }}
                        >
                          Mark Done
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedChoreId(isExpanded ? null : c.choreId)}
                          className="rounded border px-2 py-1"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          History ({history.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteChore(c)}
                          className="rounded border px-2 py-1"
                          style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    {isExpanded && (
                      <div className="border-t pt-2 space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
                        {history.length === 0 ? (
                          <p className="opacity-70">No completions logged yet.</p>
                        ) : (
                          history.map((h, i) => (
                            <div key={i} className="flex justify-between opacity-80">
                              <span>{h.doneByName || h.doneByUserId}</span>
                              <span>{h.doneDateText}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Active Overlays, Upcoming Chores & Days-Off Summary inside calendar-grid */}
        {(tab === 'day' || tab === 'week' || tab === 'month') && (
          <div
            className="grid grid-cols-1 md:grid-cols-3 gap-3 border-t pt-3 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {showFinance && (
              <div className="space-y-1.5">
                <h4 className="font-semibold">Finance Deadlines Overlay</h4>
                {overlays.financeDeadlines.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)' }}>No finance deadlines in range.</p>
                ) : (
                  overlays.financeDeadlines.map((dl) => (
                    <div
                      key={`sum-fin-${dl.id}`}
                      data-paid={dl.isPaid ? 'true' : 'false'}
                      className="rounded border px-2.5 py-1.5 flex items-center justify-between gap-2"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{dl.title}</div>
                        <div className="opacity-70">
                          {dl.dueDateIso} · ${dl.amountClp.toLocaleString('es-CL')} {dl.currency}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {renderMindspaceButton('finance_deadline', dl.id, dl.linkedMindspaceRefs)}
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: dl.isPaid ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.16)',
                            color: dl.isPaid ? 'var(--success)' : 'var(--danger)',
                          }}
                        >
                          {dl.isPaid ? 'Paid' : 'Unpaid'}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {showDid && (
              <div className="space-y-1.5">
                <h4 className="font-semibold">DID Front History Overlay</h4>
                {didOverlayItems.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)' }}>No DID switches in range.</p>
                ) : (
                  didOverlayItems.map((sw) => (
                    <div
                      key={`sum-did-${sw.id}`}
                      className="rounded border-l-4 border px-2.5 py-1.5"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        borderLeftColor: sw.colors[0] || '#8b5cf6',
                        backgroundColor: 'var(--bg-canvas)',
                      }}
                    >
                      <div className="font-medium">{sw.memberNames.join(' + ')}</div>
                      <div className="opacity-70">
                        {msToIsoDate(sw.startTimeMs)} {msToTimeLabel(sw.startTimeMs)}
                        {sw.endTimeMs ? ` – ${msToTimeLabel(sw.endTimeMs)}` : ' – active'}
                        {sw.customStatus ? ` · ${sw.customStatus}` : ''}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <h4 className="font-semibold">Upcoming Chores & Days Off</h4>
              {chores.slice(0, 4).map((c) => (
                <div
                  key={`sum-chore-${c.choreId}`}
                  className="rounded border px-2.5 py-1.5 flex items-center justify-between gap-2"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                >
                  <span className="truncate">
                    🧹 {c.title} (due {c.nextDueDateIso})
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {renderMindspaceButton('mihogar_chore', String(c.choreId), c.linkedMindspaceRefs)}
                    <button
                      type="button"
                      onClick={() => void handleCompleteChore(c)}
                      className="underline shrink-0"
                    >
                      Mark Done
                    </button>
                  </div>
                </div>
              ))}
              {daysOff.slice(0, 4).map((d) => (
                <div
                  key={`sum-off-${d.dayOffId}`}
                  className="rounded border px-2.5 py-1.5 flex items-center justify-between gap-2"
                  style={{ borderColor: '#f59e0b', backgroundColor: 'rgba(245, 158, 11, 0.08)' }}
                >
                  <span className="truncate">
                    {d.title} ({d.startDateIso}
                    {d.isFullDay ? ' · full day' : ` · ${d.startTimeText}-${d.endTimeText}`})
                  </span>
                  {renderMindspaceButton('mihogar_day_off', String(d.dayOffId), d.linkedMindspaceRefs)}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
