import { useEffect, useState } from 'react';
import {
  Brain,
  Link2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  REL_RELATIONSHIP_TYPES,
  formatAffinityBadge,
  type CreateRelEdgeRequest,
  type CreateRelSystemMemberRequest,
  type RelEdge,
  type RelEntity,
  type RelEntityKind,
  type RelGroup,
  type RelGroupMembership,
  type RelRelationshipType,
  type RelSystemMember,
  type UpdateRelEdgeRequest,
  type UpdateRelEntityRequest,
  type UpdateRelSystemMemberRequest,
} from '@adstratica/shared';
import { formatGroupLabel } from './GroupControlsBar';

export interface EntityInspectorDrawerProps {
  entity: RelEntity | null;
  selectedMemberId: string | null;
  entities: RelEntity[];
  members: RelSystemMember[];
  edges: RelEdge[];
  groups: RelGroup[];
  memberships: RelGroupMembership[];
  onClose: () => void;
  onSelectMember: (memberId: string | null) => void;
  onUpdateEntity: (id: string, patch: UpdateRelEntityRequest) => Promise<void>;
  onDeleteEntity: (id: string) => Promise<void>;
  onCreateMember: (body: CreateRelSystemMemberRequest) => Promise<void>;
  onUpdateMember: (id: string, patch: UpdateRelSystemMemberRequest) => Promise<void>;
  onDeleteMember: (id: string) => Promise<void>;
  onCreateEdge: (body: CreateRelEdgeRequest) => Promise<void>;
  onUpdateEdge?: (id: string, patch: UpdateRelEdgeRequest) => Promise<void>;
  onDeleteEdge: (id: string) => Promise<void>;
  onToggleGroupMembership: (params: {
    groupId: string;
    entityId: string;
    memberId: string | null;
    isMember: boolean;
  }) => Promise<void>;
  onOpenEnclosedMindspace: (entity: RelEntity) => Promise<void>;
  onSyncSelfFromDid: () => Promise<void>;
}

function parseAffinityField(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num === 0) return null;
  return num;
}

export function EntityInspectorDrawer({
  entity,
  selectedMemberId,
  entities,
  members,
  edges,
  groups,
  memberships,
  onClose,
  onSelectMember,
  onUpdateEntity,
  onDeleteEntity,
  onCreateMember,
  onUpdateMember,
  onDeleteMember,
  onCreateEdge,
  onDeleteEdge,
  onToggleGroupMembership,
  onOpenEnclosedMindspace,
  onSyncSelfFromDid,
}: EntityInspectorDrawerProps) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<RelEntityKind>('person');
  const [affinityInput, setAffinityInput] = useState('');
  const [pronouns, setPronouns] = useState('');
  const [color, setColor] = useState('#6366f1');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // New member form
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberPronouns, setNewMemberPronouns] = useState('');
  const [newMemberRole, setNewMemberRole] = useState('');
  const [newMemberAffinity, setNewMemberAffinity] = useState('');

  // Selected member edit form
  const activeMember = selectedMemberId
    ? members.find((m) => m.id === selectedMemberId && m.systemEntityId === entity?.id) ?? null
    : null;
  const [editMemName, setEditMemName] = useState('');
  const [editMemPronouns, setEditMemPronouns] = useState('');
  const [editMemRole, setEditMemRole] = useState('');
  const [editMemAffinity, setEditMemAffinity] = useState('');
  const [editMemDescription, setEditMemDescription] = useState('');
  const [editMemNotes, setEditMemNotes] = useState('');

  // New relationship edge form
  const [edgeTargetEntityId, setEdgeTargetEntityId] = useState('');
  const [edgeSourceMemberId, setEdgeSourceMemberId] = useState('');
  const [edgeTargetMemberId, setEdgeTargetMemberId] = useState('');
  const [edgeRelType, setEdgeRelType] = useState<RelRelationshipType>('partner');
  const [edgeLabel, setEdgeLabel] = useState('');
  const [edgeStatus, setEdgeStatus] = useState('active');
  const [edgeTags, setEdgeTags] = useState('');
  const [edgeNotes, setEdgeNotes] = useState('');
  const [edgeDirected, setEdgeDirected] = useState(false);
  const [edgeS2T, setEdgeS2T] = useState('1');
  const [edgeT2S, setEdgeT2S] = useState('1');

  useEffect(() => {
    if (!entity) return;
    setName(entity.name);
    setKind(entity.kind);
    setAffinityInput(
      entity.affinityLevel === null ? '' : String(entity.affinityLevel),
    );
    setPronouns(entity.pronouns ?? '');
    setColor(entity.color);
    setDescription(entity.description ?? '');
    setNotes(entity.notes ?? '');

    const other = entities.find((e) => e.id !== entity.id);
    setEdgeTargetEntityId(other?.id ?? '');
    setEdgeSourceMemberId('');
    setEdgeTargetMemberId('');
  }, [entity, entities]);

  useEffect(() => {
    if (!activeMember) return;
    setEditMemName(activeMember.name);
    setEditMemPronouns(activeMember.pronouns ?? '');
    setEditMemRole(activeMember.role ?? '');
    setEditMemAffinity(
      activeMember.affinityLevel === null ? '' : String(activeMember.affinityLevel),
    );
    setEditMemDescription(activeMember.description ?? '');
    setEditMemNotes(activeMember.notes ?? '');
  }, [activeMember]);

  if (!entity) return null;

  const systemMembers = members.filter((m) => m.systemEntityId === entity.id);
  const targetMembers = members.filter((m) => m.systemEntityId === edgeTargetEntityId);
  const entityEdges = edges.filter(
    (e) => e.sourceEntityId === entity.id || e.targetEntityId === entity.id,
  );
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const memberMap = new Map(members.map((m) => [m.id, m]));

  const isInGroup = (groupId: string, memberId: string | null) =>
    memberships.some(
      (gm) =>
        gm.groupId === groupId &&
        gm.entityId === entity.id &&
        (gm.memberId ?? null) === memberId,
    );

  const handleSaveEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onUpdateEntity(entity.id, {
        name: name.trim(),
        kind: entity.isSelf ? 'system' : kind,
        affinityLevel: entity.isSelf ? 0 : parseAffinityField(affinityInput),
        pronouns: pronouns.trim() || null,
        color,
        description: description.trim() || null,
        notes: notes.trim() || null,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim()) return;
    await onCreateMember({
      systemEntityId: entity.id,
      name: newMemberName.trim(),
      pronouns: newMemberPronouns.trim() || null,
      role: newMemberRole.trim() || null,
      affinityLevel: parseAffinityField(newMemberAffinity),
    });
    setNewMemberName('');
    setNewMemberPronouns('');
    setNewMemberRole('');
    setNewMemberAffinity('');
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMember || !editMemName.trim()) return;
    await onUpdateMember(activeMember.id, {
      name: editMemName.trim(),
      pronouns: editMemPronouns.trim() || null,
      role: editMemRole.trim() || null,
      affinityLevel: parseAffinityField(editMemAffinity),
      description: editMemDescription.trim() || null,
      notes: editMemNotes.trim() || null,
    });
  };

  const handleAddEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edgeTargetEntityId) return;
    await onCreateEdge({
      sourceEntityId: entity.id,
      sourceMemberId: edgeSourceMemberId || null,
      targetEntityId: edgeTargetEntityId,
      targetMemberId: edgeTargetMemberId || null,
      relationshipType: edgeRelType,
      label: edgeLabel.trim() || null,
      status: edgeStatus.trim() || null,
      tags: edgeTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      notes: edgeNotes.trim() || null,
      directed: edgeDirected,
      sourceToTargetAffinity: parseAffinityField(edgeS2T),
      targetToSourceAffinity: parseAffinityField(edgeT2S),
    });
    setEdgeLabel('');
    setEdgeTags('');
    setEdgeNotes('');
  };

  return (
    <aside
      data-testid="entity-inspector-drawer"
      aria-label="Entity Inspector"
      className="flex h-full w-96 shrink-0 flex-col border-l overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: entity.color }}
            />
            <h2 className="truncate text-sm font-semibold">{entity.name}</h2>
            <span
              className="rounded-full border px-1.5 py-0.5 text-[10px] font-mono"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
            >
              {formatAffinityBadge(entity.affinityLevel, entity.isSelf)}
            </span>
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {entity.isSelf
              ? 'Level 0 Self System'
              : entity.kind === 'system'
                ? 'Plural System'
                : 'Individual Person'}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close entity inspector"
          className="rounded p-1 hover:opacity-80"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
        {/* System-only Enclosed Mind Space & DID Sync actions */}
        {entity.kind === 'system' && (
          <div
            className="rounded-xl border p-3 space-y-2"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              type="button"
              data-testid="open-enclosed-mindspace-btn"
              onClick={() => void onOpenEnclosedMindspace(entity)}
              className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-white transition hover:opacity-90"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Brain className="h-4 w-4" />
              Open Enclosed Mind Space
            </button>
            {entity.enclosedLayerId && (
              <div className="truncate text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                Layer ID: {entity.enclosedLayerId}
              </div>
            )}
            {entity.isSelf && (
              <button
                type="button"
                data-testid="inspector-sync-did-btn"
                onClick={() => void onSyncSelfFromDid()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:opacity-90"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Sync Alters from DID Module
              </button>
            )}
          </div>
        )}

        {/* Core Profile Form */}
        <form onSubmit={handleSaveEntity} className="space-y-2.5">
          <div className="font-semibold" style={{ color: 'var(--text-muted)' }}>
            Profile & Affinity
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Name
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full rounded-lg border px-2 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Kind
              </span>
              <select
                value={entity.isSelf ? 'system' : kind}
                disabled={entity.isSelf}
                onChange={(e) => setKind(e.target.value as RelEntityKind)}
                className="w-full rounded-lg border px-2 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="person">Person</option>
                <option value="system">Plural System</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Affinity (±k / blank=∅)
              </span>
              <input
                type="number"
                step={1}
                disabled={entity.isSelf}
                value={entity.isSelf ? '0' : affinityInput}
                onChange={(e) => setAffinityInput(e.target.value)}
                placeholder="∅ Indiff."
                aria-label="Entity Affinity Level"
                data-testid="inspector-affinity-input"
                className="w-full rounded-lg border px-2 py-1.5 text-xs font-mono"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Pronouns
              </span>
              <input
                type="text"
                value={pronouns}
                onChange={(e) => setPronouns(e.target.value)}
                placeholder="they/them"
                className="w-full rounded-lg border px-2 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Color
              </span>
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="h-8 w-full cursor-pointer rounded-lg border p-0.5"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              />
            </label>
          </div>

          {!entity.isSelf && (
            <div className="flex flex-wrap gap-1 text-[10px]">
              {[1, 2, 3, -1, -2, null].map((preset) => (
                <button
                  key={String(preset)}
                  type="button"
                  onClick={() => setAffinityInput(preset === null ? '' : String(preset))}
                  className="rounded border px-1.5 py-0.5 font-mono hover:opacity-85"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  {preset === null ? '∅ Indiff.' : preset > 0 ? `+${preset}` : `${preset}`}
                </button>
              ))}
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Description
            </span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short description..."
              className="w-full rounded-lg border px-2 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Notes
            </span>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Private notes, boundaries, context..."
              className="w-full rounded-lg border px-2 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </label>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Save className="h-3.5 w-3.5" />
              Save Profile
            </button>
            {!entity.isSelf && (
              <button
                type="button"
                onClick={() => void onDeleteEntity(entity.id)}
                aria-label={`Delete ${entity.name}`}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs"
                style={{
                  borderColor: 'var(--danger)',
                  color: 'var(--danger)',
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </form>

        {/* Group Checkboxes */}
        <section className="space-y-2 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-muted)' }}>
            <Users className="h-3.5 w-3.5" />
            <span>
              Groups {activeMember ? `(for member: ${activeMember.name})` : `(for ${entity.name})`}
            </span>
          </div>
          {groups.length === 0 ? (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              No groups created yet. Use &ldquo;New Group&rdquo; in the top bar.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {groups.map((group, idx) => {
                const targetMemberId = activeMember ? activeMember.id : null;
                const checked = isInGroup(group.id, targetMemberId);
                return (
                  <label
                    key={group.id}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1"
                    style={{
                      backgroundColor: checked ? `${group.color}20` : 'var(--bg-elevated)',
                      borderColor: checked ? group.color : 'var(--border-subtle)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        void onToggleGroupMembership({
                          groupId: group.id,
                          entityId: entity.id,
                          memberId: targetMemberId,
                          isMember: checked,
                        })
                      }
                    />
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: group.color }}
                    />
                    <span className="truncate">{formatGroupLabel(group, idx)}</span>
                  </label>
                );
              })}
            </div>
          )}
        </section>

        {/* System Members Editor (only for system entities) */}
        {entity.kind === 'system' && (
          <section
            data-testid="system-members-section"
            className="space-y-2.5 border-t pt-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-muted)' }}>
                <UserPlus className="h-3.5 w-3.5" />
                <span>System Members ({systemMembers.length})</span>
              </div>
              {activeMember && (
                <button
                  type="button"
                  onClick={() => onSelectMember(null)}
                  className="text-[10px] underline"
                  style={{ color: 'var(--accent)' }}
                >
                  Back to System
                </button>
              )}
            </div>

            <div className="space-y-1">
              {systemMembers.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between rounded-lg border px-2.5 py-1.5"
                  style={{
                    backgroundColor:
                      activeMember?.id === m.id ? 'var(--bg-elevated)' : 'transparent',
                    borderColor:
                      activeMember?.id === m.id ? 'var(--accent)' : 'var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onSelectMember(m.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: m.color }}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {m.name}
                        {m.didMemberId && (
                          <span className="ml-1 rounded bg-indigo-500/20 px-1 text-[9px] text-indigo-300">
                            DID
                          </span>
                        )}
                      </div>
                      {(m.pronouns || m.role) && (
                        <div className="truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {[m.pronouns, m.role].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteMember(m.id)}
                    aria-label={`Delete member ${m.name}`}
                    className="rounded p-1 opacity-70 hover:opacity-100"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>

            {/* Active Member Detail Editor */}
            {activeMember && (
              <form
                onSubmit={handleSaveMember}
                className="rounded-lg border p-2.5 space-y-2"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--accent)',
                }}
              >
                <div className="font-semibold text-[11px]">Edit Member: {activeMember.name}</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={editMemName}
                    onChange={(e) => setEditMemName(e.target.value)}
                    placeholder="Member name"
                    className="rounded border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <input
                    type="text"
                    value={editMemPronouns}
                    onChange={(e) => setEditMemPronouns(e.target.value)}
                    placeholder="Pronouns"
                    className="rounded border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <input
                    type="text"
                    value={editMemRole}
                    onChange={(e) => setEditMemRole(e.target.value)}
                    placeholder="Role"
                    className="rounded border px-2 py-1 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <input
                    type="number"
                    step={1}
                    value={editMemAffinity}
                    onChange={(e) => setEditMemAffinity(e.target.value)}
                    placeholder="Affinity (∅)"
                    className="rounded border px-2 py-1 text-xs font-mono"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <input
                  type="text"
                  value={editMemDescription}
                  onChange={(e) => setEditMemDescription(e.target.value)}
                  placeholder="Description..."
                  className="w-full rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <textarea
                  rows={2}
                  value={editMemNotes}
                  onChange={(e) => setEditMemNotes(e.target.value)}
                  placeholder="Member notes..."
                  className="w-full rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="submit"
                  className="w-full rounded px-2 py-1 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Save Member
                </button>
              </form>
            )}

            {/* Add New Member Form */}
            <form onSubmit={handleAddMember} className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  placeholder="New alter/member name..."
                  aria-label="New member name"
                  className="rounded-lg border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="text"
                  value={newMemberPronouns}
                  onChange={(e) => setNewMemberPronouns(e.target.value)}
                  placeholder="Pronouns"
                  className="rounded-lg border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="text"
                  value={newMemberRole}
                  onChange={(e) => setNewMemberRole(e.target.value)}
                  placeholder="Role (Host, Protector...)"
                  className="rounded-lg border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="number"
                  step={1}
                  value={newMemberAffinity}
                  onChange={(e) => setNewMemberAffinity(e.target.value)}
                  placeholder="Affinity (optional)"
                  className="rounded-lg border px-2 py-1 text-xs font-mono"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <button
                type="submit"
                className="flex w-full items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium hover:opacity-90"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add System Member
              </button>
            </form>
          </section>
        )}

        {/* Polycule & Close Relationships Editor */}
        <section
          data-testid="relationships-edges-section"
          className="space-y-2.5 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--text-muted)' }}>
            <Link2 className="h-3.5 w-3.5" />
            <span>Polycule &amp; Close Bonds ({entityEdges.length})</span>
          </div>

          <div className="space-y-1.5">
            {entityEdges.map((edge) => {
              const srcEnt = entityMap.get(edge.sourceEntityId);
              const tgtEnt = entityMap.get(edge.targetEntityId);
              const srcMem = edge.sourceMemberId ? memberMap.get(edge.sourceMemberId) : null;
              const tgtMem = edge.targetMemberId ? memberMap.get(edge.targetMemberId) : null;
              const srcLabel = srcMem ? `${srcEnt?.name ?? ''} (${srcMem.name})` : (srcEnt?.name ?? edge.sourceEntityId);
              const tgtLabel = tgtMem ? `${tgtEnt?.name ?? ''} (${tgtMem.name})` : (tgtEnt?.name ?? edge.targetEntityId);

              return (
                <div
                  key={edge.id}
                  className="rounded-lg border p-2 space-y-1"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {srcLabel} {edge.directed ? '→' : '↔'} {tgtLabel}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-semibold text-indigo-300">
                          {edge.label ?? edge.relationshipType}
                        </span>
                        {edge.status && <span>· {edge.status}</span>}
                        {(edge.sourceToTargetAffinity !== null || edge.targetToSourceAffinity !== null) && (
                          <span className="font-mono">
                            · ({edge.sourceToTargetAffinity ?? '∅'} / {edge.targetToSourceAffinity ?? '∅'})
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDeleteEdge(edge.id)}
                      aria-label="Delete relationship bond"
                      className="rounded p-1 opacity-70 hover:opacity-100"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  {edge.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {edge.tags.map((t) => (
                        <span
                          key={t}
                          className="rounded border px-1 text-[10px]"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Add Relationship Edge Form */}
          {entities.length > 1 && (
            <form onSubmit={handleAddEdge} className="space-y-1.5 rounded-lg border p-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-semibold text-[11px]">Add Relationship Bond</div>

              {entity.kind === 'system' && systemMembers.length > 0 && (
                <select
                  aria-label="Source system member"
                  value={edgeSourceMemberId}
                  onChange={(e) => setEdgeSourceMemberId(e.target.value)}
                  className="w-full rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">From: Whole system ({entity.name})</option>
                  {systemMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      From member: {m.name}
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Target entity"
                value={edgeTargetEntityId}
                onChange={(e) => {
                  setEdgeTargetEntityId(e.target.value);
                  setEdgeTargetMemberId('');
                }}
                className="w-full rounded border px-2 py-1 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {entities
                  .filter((e) => e.id !== entity.id)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      To: {e.name} ({e.kind})
                    </option>
                  ))}
              </select>

              {targetMembers.length > 0 && (
                <select
                  aria-label="Target system member"
                  value={edgeTargetMemberId}
                  onChange={(e) => setEdgeTargetMemberId(e.target.value)}
                  className="w-full rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="">To: Whole system</option>
                  {targetMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      To member: {m.name}
                    </option>
                  ))}
                </select>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label="Relationship type"
                  value={edgeRelType}
                  onChange={(e) => setEdgeRelType(e.target.value as RelRelationshipType)}
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {REL_RELATIONSHIP_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={edgeStatus}
                  onChange={(e) => setEdgeStatus(e.target.value)}
                  placeholder="Status (active, LD...)"
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={edgeLabel}
                  onChange={(e) => setEdgeLabel(e.target.value)}
                  placeholder="Custom label"
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="text"
                  value={edgeTags}
                  onChange={(e) => setEdgeTags(e.target.value)}
                  placeholder="Tags (comma-sep)"
                  className="rounded border px-2 py-1 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="number"
                  step={1}
                  value={edgeS2T}
                  onChange={(e) => setEdgeS2T(e.target.value)}
                  placeholder="Src→Tgt affinity"
                  aria-label="Source to target affinity"
                  className="rounded border px-2 py-1 text-xs font-mono"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
                <input
                  type="number"
                  step={1}
                  value={edgeT2S}
                  onChange={(e) => setEdgeT2S(e.target.value)}
                  placeholder="Tgt→Src affinity"
                  aria-label="Target to source affinity"
                  className="rounded border px-2 py-1 text-xs font-mono"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <label className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <input
                  type="checkbox"
                  checked={edgeDirected}
                  onChange={(e) => setEdgeDirected(e.target.checked)}
                />
                Directed / asymmetric bond
              </label>

              <button
                type="submit"
                className="flex w-full items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Bond
              </button>
            </form>
          )}
        </section>
      </div>
    </aside>
  );
}
