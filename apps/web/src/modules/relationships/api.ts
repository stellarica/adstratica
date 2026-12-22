import type {
  AddRelGroupMembershipRequest,
  CreateRelEdgeRequest,
  CreateRelEntityRequest,
  CreateRelGroupRequest,
  CreateRelSystemMemberRequest,
  PolyculeExportBundle,
  RelDidSyncResult,
  RelEdge,
  RelEntity,
  RelExportBundleAdstratica,
  RelGraphSnapshot,
  RelGroup,
  RelGroupMembership,
  RelImportReport,
  RelSystemMember,
  UpdateRelEdgeRequest,
  UpdateRelEntityRequest,
  UpdateRelGroupRequest,
  UpdateRelSystemMemberRequest,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';

export const relationshipsApi = {
  getGraph: (ensureSelf = true) =>
    apiFetch<RelGraphSnapshot>(
      `/api/v1/relationships/graph${ensureSelf ? '?ensureSelf=1' : ''}`,
    ),

  syncSelfFromDid: () =>
    apiFetch<RelDidSyncResult>('/api/v1/relationships/self/sync-did', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  // Entities
  createEntity: (body: CreateRelEntityRequest) =>
    apiFetch<RelEntity>('/api/v1/relationships/entities', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateEntity: (id: string, body: UpdateRelEntityRequest) =>
    apiFetch<RelEntity>(`/api/v1/relationships/entities/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteEntity: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/relationships/entities/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  ensureEnclosedMindspace: (entityId: string) =>
    apiFetch<{ entity: RelEntity; layerId: string }>(
      `/api/v1/relationships/entities/${encodeURIComponent(entityId)}/mindspace`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  // System Members
  createMember: (body: CreateRelSystemMemberRequest) =>
    apiFetch<RelSystemMember>('/api/v1/relationships/members', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateMember: (id: string, body: UpdateRelSystemMemberRequest) =>
    apiFetch<RelSystemMember>(`/api/v1/relationships/members/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteMember: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/relationships/members/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Edges
  createEdge: (body: CreateRelEdgeRequest) =>
    apiFetch<RelEdge>('/api/v1/relationships/edges', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateEdge: (id: string, body: UpdateRelEdgeRequest) =>
    apiFetch<RelEdge>(`/api/v1/relationships/edges/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteEdge: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/relationships/edges/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Groups & Memberships
  createGroup: (body: CreateRelGroupRequest) =>
    apiFetch<RelGroup>('/api/v1/relationships/groups', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateGroup: (id: string, body: UpdateRelGroupRequest) =>
    apiFetch<RelGroup>(`/api/v1/relationships/groups/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteGroup: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/relationships/groups/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  addMembership: (body: AddRelGroupMembershipRequest) =>
    apiFetch<RelGroupMembership>('/api/v1/relationships/memberships', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  removeMembershipByKey: (body: AddRelGroupMembershipRequest) =>
    apiFetch<{ ok: boolean }>('/api/v1/relationships/memberships/remove', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Import / Export
  exportJson: (format: 'adstratica' | 'polycules') =>
    apiFetch<RelExportBundleAdstratica | PolyculeExportBundle>(
      `/api/v1/relationships/export?format=${encodeURIComponent(format)}`,
    ),

  importJson: (payload: unknown, replace = false) =>
    apiFetch<RelImportReport>(`/api/v1/relationships/import${replace ? '?replace=1' : ''}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
