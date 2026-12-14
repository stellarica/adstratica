import { useState } from 'react';
import { Archive, Edit2, FolderPlus, Plus, Trash2, UserPlus } from 'lucide-react';
import type {
  CreateDidAlterRequest,
  CreateDidSubsystemRequest,
  DidAlter,
  DidPrivacyLevel,
  DidSubsystem,
  UpdateDidAlterRequest,
} from '@adstratica/shared';
import {
  filterAlters,
  formatCustomFieldsText,
  parseCustomFieldsText,
} from './utils';

interface AltersPanelProps {
  alters: DidAlter[];
  subsystems: DidSubsystem[];
  activeMemberIds: string[];
  busy: boolean;
  onCreateAlter: (payload: CreateDidAlterRequest) => Promise<void>;
  onUpdateAlter: (id: string, payload: UpdateDidAlterRequest) => Promise<void>;
  onDeleteAlter: (id: string) => Promise<void>;
  onCreateSubsystem: (payload: CreateDidSubsystemRequest) => Promise<void>;
  onDeleteSubsystem: (id: string) => Promise<void>;
  onToggleCoFront: (memberId: string) => Promise<void>;
  onFrontSolo: (memberId: string) => Promise<void>;
}

export function AltersPanel({
  alters,
  subsystems,
  activeMemberIds,
  busy,
  onCreateAlter,
  onUpdateAlter,
  onDeleteAlter,
  onCreateSubsystem,
  onDeleteSubsystem,
  onToggleCoFront,
  onFrontSolo,
}: AltersPanelProps) {
  const [subsystemFilter, setSubsystemFilter] = useState('');
  const [search, setSearch] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);

  // Alter Form state
  const [showAlterForm, setShowAlterForm] = useState(false);
  const [editingAlterId, setEditingAlterId] = useState<string | null>(null);
  const [alterName, setAlterName] = useState('');
  const [alterPronouns, setAlterPronouns] = useState('');
  const [alterRole, setAlterRole] = useState('');
  const [alterColor, setAlterColor] = useState('#6366f1');
  const [alterSubsystemId, setAlterSubsystemId] = useState('');
  const [alterPrivacy, setAlterPrivacy] = useState<DidPrivacyLevel>('private');
  const [alterBirthday, setAlterBirthday] = useState('');
  const [alterDescription, setAlterDescription] = useState('');
  const [alterCustomFieldsText, setAlterCustomFieldsText] = useState('');

  // Subsystem Form state
  const [showSubForm, setShowSubForm] = useState(false);
  const [subName, setSubName] = useState('');
  const [subColor, setSubColor] = useState('#10b981');
  const [subDescription, setSubDescription] = useState('');

  const subsystemMap = new Map(subsystems.map((s) => [s.id, s]));
  const filteredAlters = filterAlters(alters, {
    subsystemId: subsystemFilter,
    search,
    includeArchived,
  });

  const resetAlterForm = () => {
    setEditingAlterId(null);
    setAlterName('');
    setAlterPronouns('');
    setAlterRole('');
    setAlterColor('#6366f1');
    setAlterSubsystemId('');
    setAlterPrivacy('private');
    setAlterBirthday('');
    setAlterDescription('');
    setAlterCustomFieldsText('');
    setShowAlterForm(false);
  };

  const startEditAlter = (alter: DidAlter) => {
    setEditingAlterId(alter.id);
    setAlterName(alter.name);
    setAlterPronouns(alter.pronouns ?? '');
    setAlterRole(alter.role ?? '');
    setAlterColor(alter.color || '#6366f1');
    setAlterSubsystemId(alter.subsystemId ?? '');
    setAlterPrivacy(alter.privacy ?? 'private');
    setAlterBirthday(alter.birthday ?? '');
    setAlterDescription(alter.description ?? '');
    setAlterCustomFieldsText(formatCustomFieldsText(alter.metadata));
    setShowAlterForm(true);
  };

  const handleAlterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!alterName.trim()) return;
    const metadata = parseCustomFieldsText(alterCustomFieldsText);
    const editingOriginal = editingAlterId
      ? alters.find((a) => a.id === editingAlterId)
      : undefined;
    const preservedSubsystemIds =
      editingOriginal && alterSubsystemId === (editingOriginal.subsystemId ?? '')
        ? editingOriginal.subsystemIds
        : undefined;
    const payload: CreateDidAlterRequest = {
      name: alterName.trim(),
      pronouns: alterPronouns.trim() || null,
      role: alterRole.trim() || null,
      color: alterColor,
      subsystemId: alterSubsystemId || null,
      ...(preservedSubsystemIds ? { subsystemIds: preservedSubsystemIds } : {}),
      privacy: alterPrivacy,
      birthday: alterBirthday.trim() || null,
      description: alterDescription.trim() || null,
      metadata,
    };
    if (editingAlterId) {
      await onUpdateAlter(editingAlterId, payload);
    } else {
      await onCreateAlter(payload);
    }
    resetAlterForm();
  };

  const handleSubsystemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subName.trim()) return;
    await onCreateSubsystem({
      name: subName.trim(),
      color: subColor,
      description: subDescription.trim() || null,
    });
    setSubName('');
    setSubColor('#10b981');
    setSubDescription('');
    setShowSubForm(false);
  };

  return (
    <section
      id="did-alters-section"
      aria-label="Alters and Subsystems Directory"
      className="min-w-0 rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Alters & Subsystems Directory</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {filteredAlters.length} alter{filteredAlters.length === 1 ? '' : 's'} shown ·{' '}
            {subsystems.length} subsystem{subsystems.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSubForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New Subsystem
          </button>
          <button
            type="button"
            onClick={() => {
              if (showAlterForm && !editingAlterId) {
                resetAlterForm();
              } else {
                resetAlterForm();
                setShowAlterForm(true);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Add Alter
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          data-testid="did-subsystem-filter"
          aria-label="Filter by Subsystem"
          value={subsystemFilter}
          onChange={(e) => setSubsystemFilter(e.target.value)}
          className="min-w-0 rounded-lg border px-2.5 py-1.5 text-sm"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">All Subsystems</option>
          {subsystems.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <input
          type="search"
          aria-label="Search alters"
          placeholder="Search alters by name, pronouns, role..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        />

        <label className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
          />
          Show archived
        </label>
      </div>

      {/* Subsystem Badges */}
      {subsystems.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {subsystems.map((sub) => {
            const active = subsystemFilter === sub.id;
            return (
              <div
                key={sub.id}
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs"
                style={{
                  backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                  borderColor: active ? sub.color : 'var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setSubsystemFilter(active ? '' : sub.id)}
                  className="inline-flex items-center gap-1.5 font-medium"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: sub.color }}
                  />
                  <span>{sub.name}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onDeleteSubsystem(sub.id)}
                  aria-label={`Delete subsystem ${sub.name}`}
                  className="opacity-60 hover:opacity-100"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* New Subsystem Form */}
      {showSubForm && (
        <form
          onSubmit={(e) => void handleSubsystemSubmit(e)}
          className="mt-3 rounded-lg border p-3 space-y-2"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Create Subsystem / Group
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              required
              aria-label="Subsystem name"
              placeholder="Subsystem name"
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <input
              type="text"
              aria-label="Subsystem description"
              placeholder="Description (optional)"
              value={subDescription}
              onChange={(e) => setSubDescription(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Subsystem color"
                value={subColor}
                onChange={(e) => setSubColor(e.target.value)}
                className="h-8 w-10 rounded border bg-transparent"
              />
              <button
                type="submit"
                disabled={busy}
                className="flex-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save Subsystem
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Create / Edit Alter Form */}
      {showAlterForm && (
        <form
          onSubmit={(e) => void handleAlterSubmit(e)}
          className="mt-3 rounded-lg border p-3 space-y-3"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              {editingAlterId ? 'Edit Alter' : 'Create Alter'}
            </span>
            <button
              type="button"
              onClick={resetAlterForm}
              className="text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              required
              aria-label="Alter name"
              placeholder="Name *"
              value={alterName}
              onChange={(e) => setAlterName(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <input
              type="text"
              aria-label="Alter pronouns"
              placeholder="Pronouns (e.g. they/them)"
              value={alterPronouns}
              onChange={(e) => setAlterPronouns(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <input
              type="text"
              aria-label="Alter role"
              placeholder="Role (e.g. Host, Protector)"
              value={alterRole}
              onChange={(e) => setAlterRole(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Alter color"
                value={alterColor}
                onChange={(e) => setAlterColor(e.target.value)}
                className="h-8 w-10 shrink-0 rounded border bg-transparent"
              />
              <select
                aria-label="Alter subsystem"
                value={alterSubsystemId}
                onChange={(e) => setAlterSubsystemId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-sm"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="">No subsystem</option>
                {subsystems.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              aria-label="Alter birthday"
              placeholder="Birthday (optional, e.g. 1998-04-12)"
              value={alterBirthday}
              onChange={(e) => setAlterBirthday(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <select
              aria-label="Alter privacy"
              value={alterPrivacy}
              onChange={(e) => setAlterPrivacy(e.target.value as DidPrivacyLevel)}
              className="rounded-lg border px-2.5 py-1.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="private">Privacy: Private</option>
              <option value="trusted">Privacy: Trusted</option>
              <option value="friends">Privacy: Friends</option>
              <option value="public">Privacy: Public</option>
            </select>
          </div>

          <textarea
            rows={2}
            aria-label="Alter description"
            placeholder="Description / bio..."
            value={alterDescription}
            onChange={(e) => setAlterDescription(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />

          <textarea
            rows={2}
            aria-label="Alter custom fields"
            placeholder="Custom fields (one per line, e.g. Comfort: Tea)"
            value={alterCustomFieldsText}
            onChange={(e) => setAlterCustomFieldsText(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 text-xs font-mono"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />

          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              {editingAlterId ? 'Update Alter' : 'Create Alter'}
            </button>
          </div>
        </form>
      )}

      {/* Alters Grid */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {filteredAlters.length === 0 ? (
          <div className="col-span-full rounded-lg border border-dashed p-6 text-center text-sm" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
            No alters match the current filter.
          </div>
        ) : (
          filteredAlters.map((alter) => {
            const isFronting = activeMemberIds.includes(alter.id);
            const alterSubIds = Array.from(
              new Set([
                ...(alter.subsystemIds ?? []),
                ...(alter.subsystemId ? [alter.subsystemId] : []),
              ]),
            );
            const alterSubs = alterSubIds
              .map((sId) => subsystemMap.get(sId))
              .filter((s): s is DidSubsystem => Boolean(s));
            const customEntries = Object.entries(alter.metadata ?? {}).filter(
              ([, v]) => v !== null && v !== undefined && String(v).trim() !== '',
            );

            return (
              <article
                key={alter.id}
                data-testid={`did-alter-card-${alter.id}`}
                className="flex min-w-0 flex-col justify-between rounded-lg border p-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: isFronting ? alter.color : 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-3.5 w-3.5 shrink-0 rounded-full"
                        style={{ backgroundColor: alter.color }}
                      />
                      <h3 className="truncate font-semibold">{alter.name}</h3>
                    </div>
                    {isFronting && (
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
                        style={{ backgroundColor: 'var(--success)' }}
                      >
                        Fronting
                      </span>
                    )}
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {alter.pronouns && <span>{alter.pronouns}</span>}
                    {alter.role && <span>· {alter.role}</span>}
                    {alterSubs.map((sub) => (
                      <span
                        key={sub.id}
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          border: `1px solid ${sub.color}`,
                        }}
                      >
                        {sub.name}
                      </span>
                    ))}
                    {alter.isArchived && (
                      <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--bg-surface)' }}>
                        Archived
                      </span>
                    )}
                  </div>

                  {alter.description && (
                    <p className="mt-2 line-clamp-3 text-xs" style={{ color: 'var(--text-primary)' }}>
                      {alter.description}
                    </p>
                  )}

                  {customEntries.length > 0 && (
                    <dl className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                      {customEntries.map(([k, v]) => (
                        <div
                          key={k}
                          className="rounded px-1.5 py-0.5"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                        >
                          <span className="font-medium">{k}:</span>{' '}
                          <span>{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onToggleCoFront(alter.id)}
                      className="rounded px-2 py-1 text-xs font-medium"
                      style={{
                        backgroundColor: isFronting ? 'var(--accent)' : 'var(--bg-surface)',
                        color: isFronting ? '#ffffff' : 'var(--text-primary)',
                      }}
                    >
                      {isFronting ? 'Unfront' : 'Co-front'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onFrontSolo(alter.id)}
                      className="rounded px-2 py-1 text-xs"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-muted)' }}
                    >
                      Solo
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => startEditAlter(alter)}
                      aria-label={`Edit ${alter.name}`}
                      className="rounded p-1 hover:opacity-80"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onUpdateAlter(alter.id, { isArchived: !alter.isArchived })}
                      aria-label={alter.isArchived ? `Unarchive ${alter.name}` : `Archive ${alter.name}`}
                      className="rounded p-1 hover:opacity-80"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDeleteAlter(alter.id)}
                      aria-label={`Delete ${alter.name}`}
                      className="rounded p-1 hover:opacity-80"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
