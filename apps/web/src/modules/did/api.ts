import type {
  CreateDidAlterRequest,
  CreateDidJournalRequest,
  CreateDidPollRequest,
  CreateDidSubsystemRequest,
  CreateDidSwitchRequest,
  DidAlter,
  DidAnalyticsResponse,
  DidCoFrontState,
  DidCustomField,
  DidCustomFront,
  DidFrontSwitch,
  DidJournalEntry,
  DidPoll,
  DidSubsystem,
  SetDidFrontRequest,
  SimplyPluralExportBundle,
  SimplyPluralImportReport,
  UpdateDidAlterRequest,
  UpdateDidJournalRequest,
  UpdateDidSubsystemRequest,
  VoteDidPollRequest,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';

function unwrapList<T>(res: unknown, key: string): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && key in res) {
    const val = (res as Record<string, unknown>)[key];
    if (Array.isArray(val)) return val as T[];
  }
  return [];
}

function buildQuery(params: Record<string, string | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export const didApi = {
  health: () =>
    apiFetch<{ ok: boolean; module: string; milestone: string }>('/api/v1/did/health'),

  // Alters
  listAlters: async (filters?: {
    subsystemId?: string;
    includeArchived?: boolean;
    q?: string;
  }): Promise<DidAlter[]> => {
    const qs = buildQuery({
      subsystemId: filters?.subsystemId,
      includeArchived: filters?.includeArchived ? 'true' : undefined,
      q: filters?.q,
    });
    const res = await apiFetch<unknown>(`/api/v1/did/alters${qs}`);
    return unwrapList<DidAlter>(res, 'alters');
  },

  createAlter: (body: CreateDidAlterRequest) =>
    apiFetch<DidAlter>('/api/v1/did/alters', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateAlter: (id: string, body: UpdateDidAlterRequest) =>
    apiFetch<DidAlter>(`/api/v1/did/alters/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteAlter: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/v1/did/alters/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Subsystems
  listSubsystems: async (): Promise<DidSubsystem[]> => {
    const res = await apiFetch<unknown>('/api/v1/did/subsystems');
    return unwrapList<DidSubsystem>(res, 'subsystems');
  },

  createSubsystem: (body: CreateDidSubsystemRequest) =>
    apiFetch<DidSubsystem>('/api/v1/did/subsystems', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSubsystem: (id: string, body: UpdateDidSubsystemRequest) =>
    apiFetch<DidSubsystem>(`/api/v1/did/subsystems/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteSubsystem: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(
      `/api/v1/did/subsystems/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Custom Fields & Custom Fronts
  listCustomFields: async (): Promise<DidCustomField[]> => {
    const res = await apiFetch<unknown>('/api/v1/did/custom-fields');
    return unwrapList<DidCustomField>(res, 'customFields');
  },

  upsertCustomField: (body: { id?: string; name: string; type?: number; order?: number }) =>
    apiFetch<DidCustomField>('/api/v1/did/custom-fields', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listCustomFronts: async (): Promise<DidCustomFront[]> => {
    const res = await apiFetch<unknown>('/api/v1/did/custom-fronts');
    return unwrapList<DidCustomFront>(res, 'customFronts');
  },

  createCustomFront: (body: { name: string; color?: string; description?: string | null }) =>
    apiFetch<DidCustomFront>('/api/v1/did/custom-fronts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Live Co-Fronting & Switches
  getFront: () => apiFetch<DidCoFrontState>('/api/v1/did/front'),

  setFront: (body: SetDidFrontRequest) =>
    apiFetch<DidCoFrontState>('/api/v1/did/front', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  addToFront: (body: {
    memberId?: string;
    customFrontId?: string;
    customStatus?: string | null;
  }) =>
    apiFetch<DidCoFrontState>('/api/v1/did/front/add', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  removeFromFront: (body: { memberId?: string; customFrontId?: string }) =>
    apiFetch<DidCoFrontState>('/api/v1/did/front/remove', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listHistory: async (filters?: {
    from?: string;
    to?: string;
    memberId?: string;
    subsystemId?: string;
    limit?: number;
  }): Promise<DidFrontSwitch[]> => {
    const qs = buildQuery({
      from: filters?.from,
      to: filters?.to,
      memberId: filters?.memberId,
      subsystemId: filters?.subsystemId,
      limit: filters?.limit !== undefined ? String(filters.limit) : undefined,
    });
    const res = await apiFetch<unknown>(`/api/v1/did/history${qs}`);
    return unwrapList<DidFrontSwitch>(res, 'switches');
  },

  createSwitch: (body: CreateDidSwitchRequest) =>
    apiFetch<DidFrontSwitch>('/api/v1/did/switches', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteSwitch: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/v1/did/switches/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Analytics
  getAnalytics: (filters?: { from?: string; to?: string }) => {
    const qs = buildQuery({ from: filters?.from, to: filters?.to });
    return apiFetch<DidAnalyticsResponse>(`/api/v1/did/analytics${qs}`);
  },

  // Journals
  listJournals: async (filters?: {
    memberId?: string;
    tag?: string;
    includePrivate?: boolean;
  }): Promise<DidJournalEntry[]> => {
    const qs = buildQuery({
      memberId: filters?.memberId,
      tag: filters?.tag,
      includePrivate: filters?.includePrivate !== undefined ? String(filters.includePrivate) : undefined,
    });
    const res = await apiFetch<unknown>(`/api/v1/did/journals${qs}`);
    return unwrapList<DidJournalEntry>(res, 'journals');
  },

  createJournal: (body: CreateDidJournalRequest) =>
    apiFetch<DidJournalEntry>('/api/v1/did/journals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateJournal: (id: string, body: UpdateDidJournalRequest) =>
    apiFetch<DidJournalEntry>(`/api/v1/did/journals/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteJournal: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/v1/did/journals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Polls
  listPolls: async (): Promise<DidPoll[]> => {
    const res = await apiFetch<unknown>('/api/v1/did/polls');
    return unwrapList<DidPoll>(res, 'polls');
  },

  createPoll: (body: CreateDidPollRequest) =>
    apiFetch<DidPoll>('/api/v1/did/polls', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updatePoll: (id: string, body: { isClosed?: boolean; question?: string; description?: string | null }) =>
    apiFetch<DidPoll>(`/api/v1/did/polls/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  votePoll: (id: string, body: VoteDidPollRequest) =>
    apiFetch<DidPoll>(`/api/v1/did/polls/${encodeURIComponent(id)}/vote`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePoll: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/v1/did/polls/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Simply Plural
  importSimplyPlural: (bundle: unknown) =>
    apiFetch<SimplyPluralImportReport>('/api/v1/did/import/simply-plural', {
      method: 'POST',
      body: JSON.stringify(bundle),
    }),

  exportSimplyPlural: () =>
    apiFetch<SimplyPluralExportBundle>('/api/v1/did/export/simply-plural'),
};
