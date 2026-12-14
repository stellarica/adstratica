import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CreateDidAlterRequest,
  CreateDidJournalRequest,
  CreateDidPollRequest,
  CreateDidSubsystemRequest,
  CreateDidSwitchRequest,
  DidAlter,
  DidAnalyticsResponse,
  DidCoFrontState,
  DidCustomFront,
  DidFrontSwitch,
  DidJournalEntry,
  DidPoll,
  DidSubsystem,
  SimplyPluralImportReport,
  UpdateDidAlterRequest,
  VoteDidPollRequest,
} from '@adstratica/shared';
import { AltersPanel } from './AltersPanel';
import { didApi } from './api';
import { CoFrontBar } from './CoFrontBar';
import { JournalsPollsPanel } from './JournalsPollsPanel';
import { SimplyPluralPanel } from './SimplyPluralPanel';
import { TimelineAnalyticsPanel } from './TimelineAnalyticsPanel';
import { dateRangeToQueryParams } from './utils';

const EMPTY_FRONT_STATE: DidCoFrontState = {
  activeSwitches: [],
  activeMemberIds: [],
  customFrontIds: [],
  customStatus: null,
  note: null,
  startedAtMs: null,
};

export function DidPage() {
  const [alters, setAlters] = useState<DidAlter[]>([]);
  const [subsystems, setSubsystems] = useState<DidSubsystem[]>([]);
  const [customFronts, setCustomFronts] = useState<DidCustomFront[]>([]);
  const [frontState, setFrontState] = useState<DidCoFrontState>(EMPTY_FRONT_STATE);
  const [switches, setSwitches] = useState<DidFrontSwitch[]>([]);
  const [analytics, setAnalytics] = useState<DidAnalyticsResponse | null>(null);
  const [journals, setJournals] = useState<DidJournalEntry[]>([]);
  const [polls, setPolls] = useState<DidPoll[]>([]);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const fromDateRef = useRef(fromDate);
  const toDateRef = useRef(toDate);
  fromDateRef.current = fromDate;
  toDateRef.current = toDate;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refreshAll = useCallback(
    async (nextFrom = fromDateRef.current, nextTo = toDateRef.current) => {
      const range = dateRangeToQueryParams(nextFrom, nextTo);
      const [
        altersRes,
        subsRes,
        customFrontsRes,
        frontRes,
        historyRes,
        analyticsRes,
        journalsRes,
        pollsRes,
      ] = await Promise.all([
        didApi.listAlters({ includeArchived: true }),
        didApi.listSubsystems(),
        didApi.listCustomFronts(),
        didApi.getFront(),
        didApi.listHistory(range),
        didApi.getAnalytics(range),
        didApi.listJournals(),
        didApi.listPolls(),
      ]);

      setAlters(altersRes);
      setSubsystems(subsRes);
      setCustomFronts(customFrontsRes);
      setFrontState(frontRes);
      setSwitches(historyRes);
      setAnalytics(analyticsRes);
      setJournals(journalsRes);
      setPolls(pollsRes);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    refreshAll('', '')
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to load DID system data');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshAll]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await fn();
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSetFront = async (payload: {
    memberIds: string[];
    customFrontIds?: string[];
    customStatus?: string | null;
    note?: string | null;
  }) => {
    await runAction(async () => {
      await didApi.setFront(payload);
    });
  };

  const handleToggleCoFront = async (memberId: string) => {
    const isActive = frontState.activeMemberIds.includes(memberId);
    const nextMembers = isActive
      ? frontState.activeMemberIds.filter((id) => id !== memberId)
      : [...frontState.activeMemberIds, memberId];
    await handleSetFront({
      memberIds: nextMembers,
      customFrontIds: frontState.customFrontIds,
      customStatus: frontState.customStatus,
      note: frontState.note,
    });
  };

  const handleFrontSolo = async (memberId: string) => {
    await handleSetFront({
      memberIds: [memberId],
      customFrontIds: [],
      customStatus: frontState.customStatus,
      note: frontState.note,
    });
  };

  const handleRangeChange = async (nextFrom: string, nextTo: string) => {
    fromDateRef.current = nextFrom;
    toDateRef.current = nextTo;
    setFromDate(nextFrom);
    setToDate(nextTo);
    setBusy(true);
    setErrorMsg(null);
    try {
      await refreshAll(nextFrom, nextTo);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update range');
    } finally {
      setBusy(false);
    }
  };

  const handleImportSimplyPlural = async (
    bundle: unknown,
  ): Promise<SimplyPluralImportReport> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const report = await didApi.importSimplyPlural(bundle);
      await refreshAll();
      return report;
    } finally {
      setBusy(false);
    }
  };

  const jumpTo = (id: string) => {
    const el = document.getElementById(id);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">DID System Manager</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Manage alters, subsystems, live co-fronting, front analytics, journals, polls, and Simply Plural sync.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => jumpTo('did-alters-section')}
            className="rounded-lg border px-2.5 py-1"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            Alters
          </button>
          <button
            type="button"
            onClick={() => jumpTo('did-timeline-analytics-section')}
            className="rounded-lg border px-2.5 py-1"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            Timeline & Analytics
          </button>
          <button
            type="button"
            onClick={() => jumpTo('did-journals-polls-section')}
            className="rounded-lg border px-2.5 py-1"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            Journals & Polls
          </button>
          <button
            type="button"
            onClick={() => jumpTo('did-simply-plural-section')}
            className="rounded-lg border px-2.5 py-1"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            Simply Plural
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
          }}
        >
          {errorMsg}
        </div>
      )}

      {loading && (
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          Loading DID system data...
        </div>
      )}

      <CoFrontBar
        alters={alters}
        customFronts={customFronts}
        frontState={frontState}
        busy={busy}
        onSetFront={handleSetFront}
        onCreateCustomFront={async (payload) => {
          await runAction(async () => {
            await didApi.createCustomFront(payload);
          });
        }}
      />

      <AltersPanel
        alters={alters}
        subsystems={subsystems}
        activeMemberIds={frontState.activeMemberIds}
        busy={busy}
        onCreateAlter={async (payload: CreateDidAlterRequest) => {
          await runAction(async () => {
            await didApi.createAlter(payload);
          });
        }}
        onUpdateAlter={async (id: string, payload: UpdateDidAlterRequest) => {
          await runAction(async () => {
            await didApi.updateAlter(id, payload);
          });
        }}
        onDeleteAlter={async (id: string) => {
          await runAction(async () => {
            await didApi.deleteAlter(id);
          });
        }}
        onCreateSubsystem={async (payload: CreateDidSubsystemRequest) => {
          await runAction(async () => {
            await didApi.createSubsystem(payload);
          });
        }}
        onDeleteSubsystem={async (id: string) => {
          await runAction(async () => {
            await didApi.deleteSubsystem(id);
          });
        }}
        onToggleCoFront={handleToggleCoFront}
        onFrontSolo={handleFrontSolo}
      />

      <TimelineAnalyticsPanel
        alters={alters}
        customFronts={customFronts}
        switches={switches}
        analytics={analytics}
        fromDate={fromDate}
        toDate={toDate}
        busy={busy}
        onRangeChange={handleRangeChange}
        onCreateSwitch={async (payload: CreateDidSwitchRequest) => {
          await runAction(async () => {
            await didApi.createSwitch(payload);
          });
        }}
        onDeleteSwitch={async (id: string) => {
          await runAction(async () => {
            await didApi.deleteSwitch(id);
          });
        }}
      />

      <JournalsPollsPanel
        alters={alters}
        activeMemberIds={frontState.activeMemberIds}
        journals={journals}
        polls={polls}
        busy={busy}
        onCreateJournal={async (payload: CreateDidJournalRequest) => {
          await runAction(async () => {
            await didApi.createJournal(payload);
          });
        }}
        onDeleteJournal={async (id: string) => {
          await runAction(async () => {
            await didApi.deleteJournal(id);
          });
        }}
        onCreatePoll={async (payload: CreateDidPollRequest) => {
          await runAction(async () => {
            await didApi.createPoll(payload);
          });
        }}
        onVotePoll={async (pollId: string, payload: VoteDidPollRequest) => {
          await runAction(async () => {
            await didApi.votePoll(pollId, payload);
          });
        }}
        onToggleClosePoll={async (pollId: string, isClosed: boolean) => {
          await runAction(async () => {
            await didApi.updatePoll(pollId, { isClosed });
          });
        }}
        onDeletePoll={async (pollId: string) => {
          await runAction(async () => {
            await didApi.deletePoll(pollId);
          });
        }}
      />

      <SimplyPluralPanel
        busy={busy}
        onImport={handleImportSimplyPlural}
        onExport={() => didApi.exportSimplyPlural()}
      />
    </div>
  );
}
