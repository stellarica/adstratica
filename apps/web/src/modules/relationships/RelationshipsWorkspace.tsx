import { useCallback, useEffect, useState } from 'react';
import {
  CircleDot,
  FileJson,
  Network,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type {
  CreateRelEdgeRequest,
  CreateRelSystemMemberRequest,
  RelEdge,
  RelEntity,
  RelEntityKind,
  RelGroup,
  RelGroupMembership,
  RelSystemMember,
  UpdateRelEdgeRequest,
  UpdateRelEntityRequest,
  UpdateRelGroupRequest,
  UpdateRelSystemMemberRequest,
} from '@adstratica/shared';
import { relationshipsApi } from './api';
import { EntityInspectorDrawer } from './EntityInspectorDrawer';
import { GroupControlsBar } from './GroupControlsBar';
import { ImportExportModal } from './ImportExportModal';
import { NetworkGraphView } from './NetworkGraphView';
import { RingGraphView } from './RingGraphView';

export type RelationshipsViewMode = 'ring' | 'network';

function readInitialModeFromHash(): RelationshipsViewMode {
  if (typeof window === 'undefined') return 'ring';
  const hash = window.location.hash || '';
  const qIdx = hash.indexOf('?');
  if (qIdx === -1) return 'ring';
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  return params.get('mode') === 'network' ? 'network' : 'ring';
}

export function RelationshipsWorkspace() {
  const [viewMode, setViewMode] = useState<RelationshipsViewMode>(readInitialModeFromHash);
  const [entities, setEntities] = useState<RelEntity[]>([]);
  const [members, setMembers] = useState<RelSystemMember[]>([]);
  const [edges, setEdges] = useState<RelEdge[]>([]);
  const [groups, setGroups] = useState<RelGroup[]>([]);
  const [memberships, setMemberships] = useState<RelGroupMembership[]>([]);

  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [perspectiveEntityId, setPerspectiveEntityId] = useState<string | null>(null);
  const [hideIndifferent, setHideIndifferent] = useState<boolean>(false);

  const [visibleGroupIds, setVisibleGroupIds] = useState<Set<string>>(new Set());
  const [onlyGroupId, setOnlyGroupId] = useState<string | null>(null);

  const [addingEntity, setAddingEntity] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>('');
  const [newKind, setNewKind] = useState<RelEntityKind>('person');
  const [newAffinity, setNewAffinity] = useState<string>('1');
  const [newPronouns, setNewPronouns] = useState<string>('');

  const [importExportOpen, setImportExportOpen] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setErrorMessage(null);
      const snapshot = await relationshipsApi.getGraph(true);
      setEntities(snapshot.entities);
      setMembers(snapshot.members);
      setEdges(snapshot.edges);
      setGroups(snapshot.groups);
      setMemberships(snapshot.memberships);

      setVisibleGroupIds((prev) => {
        if (prev.size === 0 && snapshot.groups.length > 0) {
          return new Set(snapshot.groups.map((g) => g.id));
        }
        const next = new Set(prev);
        const validIds = new Set(snapshot.groups.map((g) => g.id));
        for (const id of Array.from(next)) {
          if (!validIds.has(id)) next.delete(id);
        }
        return next;
      });

      setPerspectiveEntityId((prev) => {
        if (prev && snapshot.entities.some((e) => e.id === prev)) return prev;
        const self = snapshot.entities.find((e) => e.isSelf);
        return self?.id ?? snapshot.entities[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load relationships');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash || '';
      const qIdx = hash.indexOf('?');
      if (qIdx === -1) return;
      const mode = new URLSearchParams(hash.slice(qIdx + 1)).get('mode');
      if (mode === 'ring' || mode === 'network') {
        setViewMode(mode);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectedEntity = selectedEntityId
    ? entities.find((e) => e.id === selectedEntityId) ?? null
    : null;

  const handleCreateEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      setErrorMessage(null);
      const trimmedAff = newAffinity.trim();
      const parsedAff = trimmedAff === '' ? null : Number(trimmedAff);
      const created = await relationshipsApi.createEntity({
        name: newName.trim(),
        kind: newKind,
        affinityLevel:
          parsedAff !== null && Number.isInteger(parsedAff) && parsedAff !== 0 ? parsedAff : null,
        pronouns: newPronouns.trim() || null,
      });
      setNewName('');
      setNewPronouns('');
      setAddingEntity(false);
      await refresh();
      setSelectedEntityId(created.id);
      setSelectedMemberId(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create entity');
    }
  };

  const handleSyncDid = async () => {
    try {
      setErrorMessage(null);
      const res = await relationshipsApi.syncSelfFromDid();
      setStatusMessage(
        `Synced Self System from DID: ${res.createdCount} added, ${res.updatedCount} updated (${res.totalSynced} total alters).`,
      );
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'DID sync failed');
    }
  };

  const handleUpdateEntity = async (id: string, patch: UpdateRelEntityRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.updateEntity(id, patch);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update entity');
    }
  };

  const handleDeleteEntity = async (id: string) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.deleteEntity(id);
      if (selectedEntityId === id) {
        setSelectedEntityId(null);
        setSelectedMemberId(null);
      }
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete entity');
    }
  };

  const handleCreateMember = async (body: CreateRelSystemMemberRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.createMember(body);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to add member');
    }
  };

  const handleUpdateMember = async (id: string, patch: UpdateRelSystemMemberRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.updateMember(id, patch);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update member');
    }
  };

  const handleDeleteMember = async (id: string) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.deleteMember(id);
      if (selectedMemberId === id) setSelectedMemberId(null);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete member');
    }
  };

  const handleCreateEdge = async (body: CreateRelEdgeRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.createEdge(body);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create bond');
    }
  };

  const handleUpdateEdge = async (id: string, patch: UpdateRelEdgeRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.updateEdge(id, patch);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update bond');
    }
  };

  const handleDeleteEdge = async (id: string) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.deleteEdge(id);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete bond');
    }
  };

  const handleCreateGroup = async (input: { label: string | null; color: string }) => {
    try {
      setErrorMessage(null);
      const created = await relationshipsApi.createGroup(input);
      setVisibleGroupIds((prev) => new Set([...prev, created.id]));
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create group');
    }
  };

  const handleUpdateGroup = async (groupId: string, patch: UpdateRelGroupRequest) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.updateGroup(groupId, patch);
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update group');
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    try {
      setErrorMessage(null);
      await relationshipsApi.deleteGroup(groupId);
      if (onlyGroupId === groupId) setOnlyGroupId(null);
      setVisibleGroupIds((prev) => {
        const next = new Set(prev);
        next.delete(groupId);
        return next;
      });
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete group');
    }
  };

  const handleToggleGroupMembership = async (params: {
    groupId: string;
    entityId: string;
    memberId: string | null;
    isMember: boolean;
  }) => {
    try {
      setErrorMessage(null);
      if (params.isMember) {
        await relationshipsApi.removeMembershipByKey({
          groupId: params.groupId,
          entityId: params.entityId,
          memberId: params.memberId,
        });
      } else {
        await relationshipsApi.addMembership({
          groupId: params.groupId,
          entityId: params.entityId,
          memberId: params.memberId,
        });
      }
      await refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update group membership');
    }
  };

  const handleOpenEnclosedMindspace = async (entity: RelEntity) => {
    try {
      setErrorMessage(null);
      let layerId = entity.enclosedLayerId;
      if (!layerId) {
        const res = await relationshipsApi.ensureEnclosedMindspace(entity.id);
        layerId = res.layerId;
        await refresh();
      }
      if (typeof window !== 'undefined' && layerId) {
        window.location.hash = `#/mindspace?layerId=${encodeURIComponent(layerId)}`;
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to open enclosed Mind Space');
    }
  };

  return (
    <div data-testid="relationships-workspace" className="flex h-full min-h-[600px] flex-col gap-3">
      {/* Top Action & View Mode Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          {/* View Mode Switcher */}
          <div
            className="inline-flex rounded-lg border p-0.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <button
              type="button"
              data-testid="mode-ring-btn"
              onClick={() => setViewMode('ring')}
              aria-pressed={viewMode === 'ring'}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition"
              style={{
                backgroundColor: viewMode === 'ring' ? 'var(--accent)' : 'transparent',
                color: viewMode === 'ring' ? '#ffffff' : 'var(--text-muted)',
              }}
            >
              <CircleDot className="h-3.5 w-3.5" />
              Ring View
            </button>
            <button
              type="button"
              data-testid="mode-network-btn"
              onClick={() => setViewMode('network')}
              aria-pressed={viewMode === 'network'}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition"
              style={{
                backgroundColor: viewMode === 'network' ? 'var(--accent)' : 'transparent',
                color: viewMode === 'network' ? '#ffffff' : 'var(--text-muted)',
              }}
            >
              <Network className="h-3.5 w-3.5" />
              Social Network
            </button>
          </div>

          <span className="hidden text-xs sm:inline" style={{ color: 'var(--text-muted)' }}>
            {entities.length} objects · {members.length} alters/members · {edges.length} bonds
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="add-entity-toggle-btn"
            onClick={() => setAddingEntity((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Person / System
          </button>

          <button
            type="button"
            data-testid="sync-did-btn"
            onClick={() => void handleSyncDid()}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Sync DID
          </button>

          <button
            type="button"
            data-testid="open-import-export-btn"
            onClick={() => setImportExportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <FileJson className="h-3.5 w-3.5" />
            JSON
          </button>
        </div>
      </div>

      {/* Inline Add Entity Bar */}
      {addingEntity && (
        <form
          onSubmit={handleCreateEntity}
          data-testid="add-entity-form"
          className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--accent)',
          }}
        >
          <select
            aria-label="New entity kind"
            value={newKind}
            onChange={(e) => setNewKind(e.target.value as RelEntityKind)}
            className="rounded-lg border px-2 py-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="person">Person</option>
            <option value="system">Plural System</option>
          </select>
          <input
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Name..."
            aria-label="New entity name"
            className="min-w-[160px] flex-1 rounded-lg border px-2.5 py-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="number"
            step={1}
            value={newAffinity}
            onChange={(e) => setNewAffinity(e.target.value)}
            placeholder="Affinity (±k or blank=∅)"
            aria-label="New entity affinity"
            className="w-40 rounded-lg border px-2.5 py-1.5 font-mono"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="text"
            value={newPronouns}
            onChange={(e) => setNewPronouns(e.target.value)}
            placeholder="Pronouns"
            className="w-28 rounded-lg border px-2.5 py-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="submit"
            className="rounded-lg px-3 py-1.5 font-medium text-white"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setAddingEntity(false)}
            className="rounded-lg border px-2.5 py-1.5"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
          >
            Cancel
          </button>
        </form>
      )}

      {/* Group Controls (active in BOTH Ring View and Social Network View) */}
      <GroupControlsBar
        groups={groups}
        visibleGroupIds={visibleGroupIds}
        onlyGroupId={onlyGroupId}
        onToggleGroupVisibility={(groupId) =>
          setVisibleGroupIds((prev) => {
            const next = new Set(prev);
            if (next.has(groupId)) next.delete(groupId);
            else next.add(groupId);
            return next;
          })
        }
        onSelectOnlyGroup={(groupId) => setOnlyGroupId(groupId)}
        onCreateGroup={handleCreateGroup}
        onUpdateGroup={handleUpdateGroup}
        onDeleteGroup={handleDeleteGroup}
      />

      {/* Banners */}
      {statusMessage && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300">
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}
      {errorMessage && (
        <div className="flex items-center justify-between rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
          <span>{errorMessage}</span>
          <button type="button" onClick={() => setErrorMessage(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content Area: Graph Viewer + Side Entity Inspector Drawer */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <div className="min-w-0 flex-1">
          {loading ? (
            <div
              className="flex h-full min-h-[420px] items-center justify-center rounded-xl border text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              Loading relationships graph...
            </div>
          ) : viewMode === 'ring' ? (
            <RingGraphView
              entities={entities}
              members={members}
              groups={groups}
              memberships={memberships}
              visibleGroupIds={visibleGroupIds}
              onlyGroupId={onlyGroupId}
              selectedEntityId={selectedEntityId}
              onSelectEntity={(id) => {
                setSelectedEntityId(id);
                setSelectedMemberId(null);
              }}
            />
          ) : (
            <NetworkGraphView
              entities={entities}
              members={members}
              edges={edges}
              groups={groups}
              memberships={memberships}
              visibleGroupIds={visibleGroupIds}
              onlyGroupId={onlyGroupId}
              selectedEntityId={selectedEntityId}
              selectedMemberId={selectedMemberId}
              perspectiveEntityId={perspectiveEntityId}
              hideIndifferent={hideIndifferent}
              onChangePerspective={setPerspectiveEntityId}
              onToggleHideIndifferent={setHideIndifferent}
              onSelectEntity={(entityId, memberId = null) => {
                setSelectedEntityId(entityId);
                setSelectedMemberId(memberId);
              }}
            />
          )}
        </div>

        {selectedEntity && (
          <EntityInspectorDrawer
            entity={selectedEntity}
            selectedMemberId={selectedMemberId}
            entities={entities}
            members={members}
            edges={edges}
            groups={groups}
            memberships={memberships}
            onClose={() => {
              setSelectedEntityId(null);
              setSelectedMemberId(null);
            }}
            onSelectMember={setSelectedMemberId}
            onUpdateEntity={handleUpdateEntity}
            onDeleteEntity={handleDeleteEntity}
            onCreateMember={handleCreateMember}
            onUpdateMember={handleUpdateMember}
            onDeleteMember={handleDeleteMember}
            onCreateEdge={handleCreateEdge}
            onUpdateEdge={handleUpdateEdge}
            onDeleteEdge={handleDeleteEdge}
            onToggleGroupMembership={handleToggleGroupMembership}
            onOpenEnclosedMindspace={handleOpenEnclosedMindspace}
            onSyncSelfFromDid={handleSyncDid}
          />
        )}
      </div>

      <ImportExportModal
        open={importExportOpen}
        onClose={() => setImportExportOpen(false)}
        onImported={refresh}
      />
    </div>
  );
}
