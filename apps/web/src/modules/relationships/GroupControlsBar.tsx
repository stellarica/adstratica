import { useState } from 'react';
import { Eye, EyeOff, Filter, Plus, Trash2, Users } from 'lucide-react';
import type { RelGroup, UpdateRelGroupRequest } from '@adstratica/shared';

export function formatGroupLabel(group: RelGroup, index: number): string {
  return group.label && group.label.trim() ? group.label : `Unlabeled Group #${index + 1}`;
}

export interface GroupControlsBarProps {
  groups: RelGroup[];
  visibleGroupIds: Set<string>;
  onlyGroupId: string | null;
  onToggleGroupVisibility: (groupId: string) => void;
  onSelectOnlyGroup: (groupId: string | null) => void;
  onCreateGroup: (input: { label: string | null; color: string }) => Promise<void>;
  onUpdateGroup?: (groupId: string, patch: UpdateRelGroupRequest) => Promise<void>;
  onDeleteGroup: (groupId: string) => Promise<void>;
}

const GROUP_COLOR_PRESETS = ['#10b981', '#38bdf8', '#f59e0b', '#ec4899', '#a855f7', '#ef4444'];

export function GroupControlsBar({
  groups,
  visibleGroupIds,
  onlyGroupId,
  onToggleGroupVisibility,
  onSelectOnlyGroup,
  onCreateGroup,
  onDeleteGroup,
}: GroupControlsBarProps) {
  const [creating, setCreating] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState('#10b981');
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onCreateGroup({
        label: newLabel.trim() ? newLabel.trim() : null,
        color: newColor,
      });
      setNewLabel('');
      setCreating(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="group-controls-bar"
      className="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-muted)' }}>
        <Users className="h-3.5 w-3.5" />
        <span>Groups</span>
      </div>

      {/* View Only Selected Group isolation dropdown */}
      <label className="flex items-center gap-1.5">
        <Filter className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
        <span className="sr-only">View Only Selected Group</span>
        <select
          aria-label="View Only Selected Group"
          data-testid="only-group-select"
          value={onlyGroupId ?? ''}
          onChange={(e) => onSelectOnlyGroup(e.target.value || null)}
          className="rounded-lg border px-2 py-1 text-xs"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: onlyGroupId ? 'var(--accent)' : 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Groups (No Isolation)</option>
          {groups.map((group, idx) => (
            <option key={group.id} value={group.id}>
              Only: {formatGroupLabel(group, idx)}
            </option>
          ))}
        </select>
      </label>

      {/* Individual group visibility toggles */}
      <div className="flex flex-wrap items-center gap-1.5">
        {groups.map((group, idx) => {
          const isVisible = visibleGroupIds.has(group.id);
          const displayLabel = formatGroupLabel(group, idx);
          return (
            <div
              key={group.id}
              data-testid={`group-chip-${group.id}`}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5"
              style={{
                backgroundColor: isVisible ? `${group.color}22` : 'var(--bg-elevated)',
                borderColor: isVisible ? group.color : 'var(--border-subtle)',
                opacity: isVisible ? 1 : 0.65,
              }}
            >
              <button
                type="button"
                onClick={() => onToggleGroupVisibility(group.id)}
                aria-label={`Toggle visibility for ${displayLabel}`}
                aria-pressed={isVisible}
                className="inline-flex items-center gap-1"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: group.color }}
                />
                <span>{displayLabel}</span>
                {isVisible ? (
                  <Eye className="h-3 w-3 opacity-80" />
                ) : (
                  <EyeOff className="h-3 w-3 opacity-60" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void onDeleteGroup(group.id)}
                aria-label={`Delete group ${displayLabel}`}
                className="ml-0.5 rounded p-0.5 opacity-60 hover:opacity-100"
                style={{ color: 'var(--danger)' }}
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Add new group (optionally labeled) */}
      {!creating ? (
        <button
          type="button"
          onClick={() => setCreating(true)}
          data-testid="open-create-group-btn"
          className="ml-auto inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium hover:opacity-90"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          New Group
        </button>
      ) : (
        <form onSubmit={handleCreate} className="ml-auto flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="Label (optional — leave blank for unlabeled)"
            aria-label="Group label (optional)"
            data-testid="new-group-label-input"
            className="w-56 rounded-lg border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="flex items-center gap-1">
            {GROUP_COLOR_PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setNewColor(c)}
                aria-label={`Group color ${c}`}
                className="h-4 w-4 rounded-full border"
                style={{
                  backgroundColor: c,
                  borderColor: newColor === c ? '#ffffff' : 'transparent',
                  transform: newColor === c ? 'scale(1.15)' : 'scale(1)',
                }}
              />
            ))}
          </div>
          <button
            type="submit"
            disabled={submitting}
            data-testid="submit-create-group-btn"
            className="rounded-lg px-2.5 py-1 text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setCreating(false)}
            className="rounded-lg border px-2 py-1 text-xs"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}
