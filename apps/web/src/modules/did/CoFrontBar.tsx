import { useEffect, useState } from 'react';
import { Plus, Sparkles, X } from 'lucide-react';
import type { DidAlter, DidCoFrontState, DidCustomFront } from '@adstratica/shared';

interface CoFrontBarProps {
  alters: DidAlter[];
  customFronts: DidCustomFront[];
  frontState: DidCoFrontState;
  busy: boolean;
  onSetFront: (payload: {
    memberIds: string[];
    customFrontIds?: string[];
    customStatus?: string | null;
    note?: string | null;
  }) => Promise<void>;
  onCreateCustomFront: (payload: { name: string; color?: string }) => Promise<void>;
}

export function CoFrontBar({
  alters,
  customFronts,
  frontState,
  busy,
  onSetFront,
  onCreateCustomFront,
}: CoFrontBarProps) {
  const [statusInput, setStatusInput] = useState(frontState.customStatus ?? '');
  const [selectedAlterId, setSelectedAlterId] = useState('');
  const [selectedCustomFrontId, setSelectedCustomFrontId] = useState('');
  const [newCustomFrontName, setNewCustomFrontName] = useState('');

  useEffect(() => {
    setStatusInput(frontState.customStatus ?? '');
  }, [frontState.customStatus]);

  const alterMap = new Map(alters.map((a) => [a.id, a]));
  const customFrontMap = new Map(customFronts.map((cf) => [cf.id, cf]));

  const availableAlters = alters.filter(
    (a) => !a.isArchived && !frontState.activeMemberIds.includes(a.id),
  );
  const availableCustomFronts = customFronts.filter(
    (cf) => !frontState.customFrontIds.includes(cf.id),
  );

  const handleRemoveMember = async (memberId: string) => {
    await onSetFront({
      memberIds: frontState.activeMemberIds.filter((id) => id !== memberId),
      customFrontIds: frontState.customFrontIds,
      customStatus: statusInput.trim() || null,
      note: frontState.note,
    });
  };

  const handleRemoveCustomFront = async (cfId: string) => {
    await onSetFront({
      memberIds: frontState.activeMemberIds,
      customFrontIds: frontState.customFrontIds.filter((id) => id !== cfId),
      customStatus: statusInput.trim() || null,
      note: frontState.note,
    });
  };

  const handleAddMember = async () => {
    const targetId = selectedAlterId || availableAlters[0]?.id;
    if (!targetId) return;
    await onSetFront({
      memberIds: [...frontState.activeMemberIds, targetId],
      customFrontIds: frontState.customFrontIds,
      customStatus: statusInput.trim() || null,
      note: frontState.note,
    });
    setSelectedAlterId('');
  };

  const handleAddCustomFront = async () => {
    const targetId = selectedCustomFrontId || availableCustomFronts[0]?.id;
    if (!targetId) return;
    await onSetFront({
      memberIds: frontState.activeMemberIds,
      customFrontIds: [...frontState.customFrontIds, targetId],
      customStatus: statusInput.trim() || null,
      note: frontState.note,
    });
    setSelectedCustomFrontId('');
  };

  const handleApplyStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSetFront({
      memberIds: frontState.activeMemberIds,
      customFrontIds: frontState.customFrontIds,
      customStatus: statusInput.trim() || null,
      note: frontState.note,
    });
  };

  const handleClearFront = async () => {
    setStatusInput('');
    await onSetFront({
      memberIds: [],
      customFrontIds: [],
      customStatus: null,
      note: null,
    });
  };

  const handleQuickCreateCustomFront = async () => {
    const trimmed = newCustomFrontName.trim();
    if (!trimmed) return;
    await onCreateCustomFront({ name: trimmed, color: '#94a3b8' });
    setNewCustomFrontName('');
  };

  return (
    <section
      data-testid="did-cofront-bar"
      role="region"
      aria-label="Live Co-Fronting Bar"
      className="min-w-0 rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">Live Co-Fronting Bar</h2>
          {frontState.customStatus && (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--accent)',
                color: 'var(--text-primary)',
              }}
            >
              <Sparkles className="h-3 w-3" />
              {frontState.customStatus}
            </span>
          )}
        </div>

        {(frontState.activeMemberIds.length > 0 || frontState.customFrontIds.length > 0) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleClearFront()}
            className="rounded-lg border px-2.5 py-1 text-xs font-medium transition-opacity disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Clear Front
          </button>
        )}
      </div>

      {/* Active Co-Fronters & Custom Fronts */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {frontState.activeMemberIds.length === 0 && frontState.customFrontIds.length === 0 ? (
          <span className="text-sm" style={{ color: 'var(--text-muted)' }}>
            No one is currently fronting. Select an alter below to start fronting.
          </span>
        ) : (
          <>
            {frontState.activeMemberIds.map((memberId) => {
              const alter = alterMap.get(memberId);
              const label = alter?.name ?? memberId;
              const color = alter?.color ?? '#6366f1';
              return (
                <span
                  key={memberId}
                  className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: color,
                  }}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span>{label}</span>
                  {alter?.pronouns && (
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      ({alter.pronouns})
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveMember(memberId)}
                    aria-label={`Remove ${label} from front`}
                    className="rounded-full p-0.5 hover:opacity-80 disabled:opacity-50"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              );
            })}

            {frontState.customFrontIds.map((cfId) => {
              const cf = customFrontMap.get(cfId);
              const label = cf?.name ?? cfId;
              const color = cf?.color ?? '#94a3b8';
              return (
                <span
                  key={cfId}
                  className="inline-flex items-center gap-2 rounded-full border border-dashed px-3 py-1 text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: color,
                  }}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span>{label}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveCustomFront(cfId)}
                    aria-label={`Remove ${label} custom front`}
                    className="rounded-full p-0.5 hover:opacity-80 disabled:opacity-50"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              );
            })}
          </>
        )}
      </div>

      {/* Controls */}
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="flex min-w-0 items-center gap-2">
          <select
            aria-label="Add co-fronter"
            value={selectedAlterId}
            onChange={(e) => setSelectedAlterId(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">
              {availableAlters.length > 0 ? 'Select alter to add...' : 'All alters fronting'}
            </option>
            {availableAlters.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || availableAlters.length === 0}
            onClick={() => void handleAddMember()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Co-Fronter
          </button>
        </div>

        <form onSubmit={(e) => void handleApplyStatus(e)} className="flex min-w-0 items-center gap-2">
          <input
            type="text"
            aria-label="Custom front status"
            placeholder="Custom status (e.g. Blurry, Co-con)"
            value={statusInput}
            onChange={(e) => setStatusInput(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="submit"
            disabled={busy}
            className="shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Set Status
          </button>
        </form>

        <div className="flex min-w-0 items-center gap-2">
          {customFronts.length > 0 ? (
            <>
              <select
                aria-label="Add custom front"
                value={selectedCustomFrontId}
                onChange={(e) => setSelectedCustomFrontId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">Custom front preset...</option>
                {availableCustomFronts.map((cf) => (
                  <option key={cf.id} value={cf.id}>
                    {cf.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || availableCustomFronts.length === 0}
                onClick={() => void handleAddCustomFront()}
                className="shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                Add Preset
              </button>
            </>
          ) : (
            <>
              <input
                type="text"
                aria-label="New custom front preset"
                placeholder="New preset (e.g. Blurry)"
                value={newCustomFrontName}
                onChange={(e) => setNewCustomFrontName(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <button
                type="button"
                disabled={busy || !newCustomFrontName.trim()}
                onClick={() => void handleQuickCreateCustomFront()}
                className="shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                Save Preset
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
