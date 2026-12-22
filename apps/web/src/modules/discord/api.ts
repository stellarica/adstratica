import type {
  CopilotProfile,
  CreateDiscordScanRuleRequest,
  DiscordAutocompleteCatalog,
  DiscordCatalogEntry,
  DiscordCatalogSyncItem,
  DiscordCompletionResult,
  DiscordConfigDto,
  DiscordCopilotMode,
  DiscordIngestRequest,
  DiscordIngestResponse,
  DiscordPairingTokenResponse,
  DiscordProfileProposal,
  DiscordProfileProposalStatus,
  DiscordScanJob,
  DiscordScanRule,
  MindspaceLayer,
  UpdateDiscordConfigRequest,
  UpdateDiscordScanRuleRequest,
} from '@adstratica/shared';
import { apiFetch, subscribeSse } from '../../api/client';
import { getAuthToken, getServerOrigin } from '../../api/tokenStorage';

export const discordApi = {
  getConfig: () => apiFetch<DiscordConfigDto>('/api/v1/discord/config'),

  updateConfig: (body: UpdateDiscordConfigRequest) =>
    apiFetch<DiscordConfigDto>('/api/v1/discord/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  createPairingToken: (label?: string, ttlDays?: number) =>
    apiFetch<DiscordPairingTokenResponse>('/api/v1/discord/pairing-token', {
      method: 'POST',
      body: JSON.stringify({ label, ttlDays }),
    }),

  getCatalog: () =>
    apiFetch<{ entries: DiscordCatalogEntry[]; autocomplete: DiscordAutocompleteCatalog }>(
      '/api/v1/discord/catalog',
    ),

  syncCatalog: (items: DiscordCatalogSyncItem[]) =>
    apiFetch<{ synced: number; entries: DiscordCatalogEntry[] }>('/api/v1/discord/catalog/sync', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  autocompleteDsl: (query: string, cursor: number) =>
    apiFetch<DiscordCompletionResult>('/api/v1/discord/dsl/autocomplete', {
      method: 'POST',
      body: JSON.stringify({ query, cursor }),
    }),

  listRules: () => apiFetch<{ rules: DiscordScanRule[] }>('/api/v1/discord/rules'),

  createRule: (body: CreateDiscordScanRuleRequest) =>
    apiFetch<DiscordScanRule>('/api/v1/discord/rules', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateRule: (id: string, body: UpdateDiscordScanRuleRequest) =>
    apiFetch<DiscordScanRule>(`/api/v1/discord/rules/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteRule: (id: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/v1/discord/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  ingestMessages: (body: DiscordIngestRequest) =>
    apiFetch<DiscordIngestResponse>('/api/v1/discord/ingest', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  uploadDataPackageZip: async (
    file: File,
    opts: {
      mode: DiscordCopilotMode;
      profileId?: string | null;
      queryDsl?: string | null;
      targetNotePath?: string | null;
      targetLayerId?: string | null;
      autoApplyProfileDiffs?: boolean;
    },
  ): Promise<DiscordIngestResponse> => {
    const form = new FormData();
    form.append('file', file);
    form.append('mode', opts.mode);
    if (opts.profileId) form.append('profileId', opts.profileId);
    if (opts.queryDsl) form.append('queryDsl', opts.queryDsl);
    if (opts.targetNotePath) form.append('targetNotePath', opts.targetNotePath);
    if (opts.targetLayerId) form.append('targetLayerId', opts.targetLayerId);
    if (opts.autoApplyProfileDiffs) form.append('autoApplyProfileDiffs', 'true');

    const headers = new Headers();
    const token = getAuthToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const origin = getServerOrigin();
    const res = await fetch(`${origin}/api/v1/discord/ingest/zip`, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok) {
      let msg = `ZIP upload failed (${res.status})`;
      try {
        const err = (await res.json()) as { error?: string };
        if (err.error) msg = err.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    return (await res.json()) as DiscordIngestResponse;
  },

  listJobs: (limit = 50) =>
    apiFetch<{ jobs: DiscordScanJob[] }>(`/api/v1/discord/jobs?limit=${limit}`),

  subscribeAllJobs: (handlers: {
    onEvent: (ev: { event: string; data: string }) => void;
    onError?: (err: Error) => void;
  }) => subscribeSse('/api/v1/discord/jobs/all/events', handlers),

  listProposals: (status?: DiscordProfileProposalStatus) =>
    apiFetch<{ proposals: DiscordProfileProposal[] }>(
      status
        ? `/api/v1/discord/proposals?status=${encodeURIComponent(status)}`
        : '/api/v1/discord/proposals',
    ),

  approveProposal: (id: string) =>
    apiFetch<{ proposal: DiscordProfileProposal; entityId: string; createdEntity: boolean }>(
      `/api/v1/discord/proposals/${encodeURIComponent(id)}/approve`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  rejectProposal: (id: string) =>
    apiFetch<{ proposal: DiscordProfileProposal }>(
      `/api/v1/discord/proposals/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  listCopilotProfiles: () =>
    apiFetch<{ profiles: CopilotProfile[] }>('/api/v1/copilot/profiles'),

  listMindspaceLayers: () =>
    apiFetch<{ layers: MindspaceLayer[] }>('/api/v1/mindspace/layers'),
};
