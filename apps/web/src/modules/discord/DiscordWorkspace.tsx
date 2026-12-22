import { useCallback, useEffect, useState } from 'react';
import type {
  CopilotProfile,
  DiscordAutocompleteCatalog,
  DiscordConfigDto,
  DiscordCopilotMode,
  DiscordPairingTokenResponse,
  DiscordProfileProposal,
  DiscordScanJob,
  DiscordScanRule,
  MindspaceLayer,
} from '@adstratica/shared';
import {
  Activity,
  Bookmark,
  Check,
  Copy,
  FileArchive,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { getServerOrigin } from '../../api/tokenStorage';
import { discordApi } from './api';
import { ProfileReviewQueue } from './ProfileReviewQueue';
import { QueryFilterBuilder } from './QueryFilterBuilder';

type WorkspaceTab = 'builder' | 'jobs' | 'review' | 'zip' | 'connect';

const MODE_LABELS: Record<DiscordCopilotMode, { label: string; hint: string }> = {
  note_taking: {
    label: 'Note Taking',
    hint: 'Appends structured Markdown notes via markerWriter into your vault.',
  },
  knowledge_saving: {
    label: 'Knowledge Saving',
    hint: 'Extracts knowledge notes & Mind Space nodes with alias deduplication.',
  },
  person_profile_editing: {
    label: 'Person Profile Editing',
    hint: 'Matches Discord users to Relationships profiles and queues reviewable diffs.',
  },
  ttrpg_mode: {
    label: 'TTRPG Mode',
    hint: 'Uses campaign context and emits [[Wikilink]] notes & entities.',
  },
  custom: {
    label: 'Custom Profile',
    hint: 'Runs with a selected Copilot profile (prompt, sections, entities).',
  },
};

export function DiscordWorkspace() {
  const [tab, setTab] = useState<WorkspaceTab>('builder');
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Core data
  const [config, setConfig] = useState<DiscordConfigDto | null>(null);
  const [catalog, setCatalog] = useState<DiscordAutocompleteCatalog>({});
  const [catalogCount, setCatalogCount] = useState(0);
  const [rules, setRules] = useState<DiscordScanRule[]>([]);
  const [jobs, setJobs] = useState<DiscordScanJob[]>([]);
  const [proposals, setProposals] = useState<DiscordProfileProposal[]>([]);
  const [profiles, setProfiles] = useState<CopilotProfile[]>([]);
  const [layers, setLayers] = useState<MindspaceLayer[]>([]);

  // Filter Builder & Rule Editor state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleName, setRuleName] = useState('');
  const [ruleDescription, setRuleDescription] = useState('');
  const [queryDsl, setQueryDsl] = useState(
    "FROM * WHERE NOT is = 'bot' ORDER BY timestamp DESC LIMIT 100",
  );
  const [mode, setMode] = useState<DiscordCopilotMode>('note_taking');
  const [profileId, setProfileId] = useState<string>('');
  const [targetNotePath, setTargetNotePath] = useState('');
  const [targetLayerId, setTargetLayerId] = useState('');
  const [autoApplyDiffs, setAutoApplyDiffs] = useState(false);

  // Config form state
  const [botTokenInput, setBotTokenInput] = useState('');
  const [appIdInput, setAppIdInput] = useState('');
  const [guildBotEnabled, setGuildBotEnabled] = useState(true);
  const [userInstallEnabled, setUserInstallEnabled] = useState(true);
  const [defaultMode, setDefaultMode] = useState<DiscordCopilotMode>('note_taking');
  const [defaultAutoApply, setDefaultAutoApply] = useState(false);

  // Pairing token state
  const [pairingLabel, setPairingLabel] = useState('Firefox Extension (Discrub-Style)');
  const [pairingToken, setPairingToken] = useState<DiscordPairingTokenResponse | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // ZIP uploader state
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipUploading, setZipUploading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, cat, rRes, jRes, pRes, profRes, layerRes] = await Promise.all([
        discordApi.getConfig(),
        discordApi.getCatalog(),
        discordApi.listRules(),
        discordApi.listJobs(50),
        discordApi.listProposals(),
        discordApi.listCopilotProfiles().catch(() => ({ profiles: [] })),
        discordApi.listMindspaceLayers().catch(() => ({ layers: [] })),
      ]);
      setConfig(cfg);
      setGuildBotEnabled(cfg.guildBotEnabled);
      setUserInstallEnabled(cfg.userInstallEnabled);
      setDefaultMode(cfg.defaultMode);
      setDefaultAutoApply(cfg.autoApplyProfileDiffs);
      setCatalog(cat.autocomplete);
      setCatalogCount(cat.entries.length);
      setRules(rRes.rules);
      setJobs(jRes.jobs);
      setProposals(pRes.proposals);
      setProfiles(profRes.profiles);
      setLayers(layerRes.layers);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load Discord module data',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Live SSE job updates
  useEffect(() => {
    const controller = discordApi.subscribeAllJobs({
      onEvent: (ev) => {
        if (ev.event === 'job_started' || ev.event === 'job_completed' || ev.event === 'job_failed') {
          void discordApi.listJobs(50).then((r) => setJobs(r.jobs)).catch(() => {});
          void discordApi.listProposals().then((r) => setProposals(r.proposals)).catch(() => {});
        }
      },
    });
    return () => controller.abort();
  }, []);

  const pendingProposalsCount = proposals.filter((p) => p.status === 'pending').length;

  const handleSaveRule = async () => {
    if (!ruleName.trim()) {
      setBanner({ kind: 'error', text: 'Please provide a name for the scan rule.' });
      return;
    }
    setBanner(null);
    try {
      if (editingRuleId) {
        const updated = await discordApi.updateRule(editingRuleId, {
          name: ruleName.trim(),
          description: ruleDescription.trim(),
          queryDsl,
          mode,
          profileId: profileId || null,
          targetNotePath: targetNotePath.trim() || null,
          targetLayerId: targetLayerId || null,
          autoApplyProfileDiffs: autoApplyDiffs,
        });
        setRules((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        setBanner({ kind: 'ok', text: `Updated scan rule "${updated.name}".` });
      } else {
        const created = await discordApi.createRule({
          name: ruleName.trim(),
          description: ruleDescription.trim(),
          queryDsl,
          mode,
          profileId: profileId || null,
          targetNotePath: targetNotePath.trim() || null,
          targetLayerId: targetLayerId || null,
          autoApplyProfileDiffs: autoApplyDiffs,
        });
        setRules((prev) => [created, ...prev]);
        setEditingRuleId(created.id);
        setBanner({ kind: 'ok', text: `Saved new scan rule "${created.name}".` });
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save scan rule',
      });
    }
  };

  const handleLoadRule = (r: DiscordScanRule) => {
    setEditingRuleId(r.id);
    setRuleName(r.name);
    setRuleDescription(r.description);
    setQueryDsl(r.queryDsl);
    setMode(r.mode);
    setProfileId(r.profileId ?? '');
    setTargetNotePath(r.targetNotePath ?? '');
    setTargetLayerId(r.targetLayerId ?? '');
    setAutoApplyDiffs(r.autoApplyProfileDiffs);
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await discordApi.deleteRule(id);
      setRules((prev) => prev.filter((r) => r.id !== id));
      if (editingRuleId === id) {
        setEditingRuleId(null);
        setRuleName('');
        setRuleDescription('');
      }
      setBanner({ kind: 'ok', text: 'Deleted scan rule.' });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete scan rule',
      });
    }
  };

  const handleSaveConfig = async () => {
    setBanner(null);
    try {
      const updated = await discordApi.updateConfig({
        ...(botTokenInput.trim() ? { botToken: botTokenInput.trim() } : {}),
        ...(appIdInput.trim() ? { applicationId: appIdInput.trim() } : {}),
        guildBotEnabled,
        userInstallEnabled,
        defaultMode,
        autoApplyProfileDiffs: defaultAutoApply,
      });
      setConfig(updated);
      setBotTokenInput('');
      setAppIdInput('');
      setBanner({
        kind: 'ok',
        text: 'Discord App configuration saved (credentials encrypted with AES-256-GCM).',
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to update config',
      });
    }
  };

  const handleGeneratePairingToken = async () => {
    setBanner(null);
    try {
      const created = await discordApi.createPairingToken(pairingLabel.trim() || undefined, 90);
      setPairingToken(created);
      setCopiedToken(false);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to generate pairing token',
      });
    }
  };

  const handleUploadZip = async () => {
    if (!zipFile) return;
    setZipUploading(true);
    setBanner(null);
    try {
      const res = await discordApi.uploadDataPackageZip(zipFile, {
        mode,
        profileId: profileId || null,
        queryDsl,
        targetNotePath: targetNotePath.trim() || null,
        targetLayerId: targetLayerId || null,
        autoApplyProfileDiffs: autoApplyDiffs,
      });
      setJobs((prev) => [res.job, ...prev]);
      if (res.proposals.length > 0) {
        setProposals((prev) => [...res.proposals, ...prev]);
      }
      setBanner({
        kind: 'ok',
        text: `Data Package ZIP processed: ${res.job.totalMatched}/${res.job.totalReceived} matched, ${res.job.totalIngested} ingested, ${res.job.totalDeduped} deduped.`,
      });
      setZipFile(null);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Data Package ZIP ingestion failed',
      });
    } finally {
      setZipUploading(false);
    }
  };

  const handleApproveProposal = async (id: string) => {
    const res = await discordApi.approveProposal(id);
    setProposals((prev) => prev.map((p) => (p.id === id ? res.proposal : p)));
    setBanner({
      kind: 'ok',
      text: `Applied profile diff to "${res.proposal.targetEntityName}" (${res.createdEntity ? 'new profile created' : 'existing profile updated'}).`,
    });
  };

  const handleRejectProposal = async (id: string) => {
    const res = await discordApi.rejectProposal(id);
    setProposals((prev) => prev.map((p) => (p.id === id ? res.proposal : p)));
  };

  const serverOrigin = getServerOrigin() || window.location.origin;

  return (
    <div className="mx-auto flex h-full max-w-7xl flex-col gap-4 p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)]">
            <MessageSquare className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold">Discord Copilot &amp; Ingestion</h1>
            <p className="text-xs text-[var(--text-muted)]">
              SQL-like Filter Builder • Official Discord App • Discrub-Style Firefox Bridge • Local{' '}
              <code>agy</code> Analysis
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-elevated)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
            banner.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="ml-3 opacity-70 hover:opacity-100">
            ×
          </button>
        </div>
      )}

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-xs">
        <button
          type="button"
          onClick={() => setTab('builder')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
            tab === 'builder' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <Bookmark className="h-3.5 w-3.5" /> Filter &amp; Rules ({rules.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('jobs')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
            tab === 'jobs' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <Activity className="h-3.5 w-3.5" /> Scan Jobs ({jobs.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('review')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
            tab === 'review' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <Users className="h-3.5 w-3.5" /> Profile Review Queue
          {pendingProposalsCount > 0 && (
            <span className="rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-bold text-black">
              {pendingProposalsCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('zip')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
            tab === 'zip' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <FileArchive className="h-3.5 w-3.5" /> Data Package ZIP
        </button>
        <button
          type="button"
          onClick={() => setTab('connect')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${
            tab === 'connect' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]'
          }`}
        >
          <Settings2 className="h-3.5 w-3.5" /> Bot &amp; Firefox Extension
        </button>
      </div>

      {/* TAB 1: Filter Builder & Saved Rules */}
      {tab === 'builder' && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <QueryFilterBuilder query={queryDsl} onChange={setQueryDsl} catalog={catalog} />

            {/* Mode, Profile & Target Configuration */}
            <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Copilot Ingestion Mode &amp; Rule Details</h3>
                {editingRuleId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingRuleId(null);
                      setRuleName('');
                      setRuleDescription('');
                    }}
                    className="text-xs text-[var(--accent-hover)] hover:underline"
                  >
                    + New Rule
                  </button>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-5">
                {(Object.keys(MODE_LABELS) as DiscordCopilotMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                      mode === m
                        ? 'border-[var(--accent)] bg-[var(--accent)]/15 font-semibold text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--accent)]/50'
                    }`}
                  >
                    {MODE_LABELS[m].label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-[var(--text-muted)]">{MODE_LABELS[mode].hint}</p>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--text-muted)]">Rule Name</span>
                  <input
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="e.g. TTRPG Session Lore Capture"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="text-[var(--text-muted)]">Target Vault Note (.md, optional)</span>
                  <input
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                    value={targetNotePath}
                    onChange={(e) => setTargetNotePath(e.target.value)}
                    placeholder="discord/campaign-notes.md"
                  />
                </label>

                {mode === 'custom' && (
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--text-muted)]">Custom Copilot Profile</span>
                    <select
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                      value={profileId}
                      onChange={(e) => setProfileId(e.target.value)}
                    >
                      <option value="">Default profile</option>
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {(mode === 'knowledge_saving' || mode === 'ttrpg_mode' || mode === 'custom') && (
                  <label className="space-y-1 text-xs">
                    <span className="text-[var(--text-muted)]">Target Mind Space Layer</span>
                    <select
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                      value={targetLayerId}
                      onChange={(e) => setTargetLayerId(e.target.value)}
                    >
                      <option value="">Default Mind Space Layer</option>
                      {layers.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-[var(--text-muted)]">Description (optional)</span>
                  <input
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                    value={ruleDescription}
                    onChange={(e) => setRuleDescription(e.target.value)}
                    placeholder="What this scan rule captures..."
                  />
                </label>
              </div>

              {mode === 'person_profile_editing' && (
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    checked={autoApplyDiffs}
                    onChange={(e) => setAutoApplyDiffs(e.target.checked)}
                  />
                  Auto-apply generated profile diffs without manual review (opt-in)
                </label>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleSaveRule()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
                >
                  <Save className="h-3.5 w-3.5" />
                  {editingRuleId ? 'Update Scan Rule' : 'Save Scan Rule'}
                </button>
              </div>
            </div>
          </div>

          {/* Saved Scan Rules List */}
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h3 className="text-sm font-semibold">Saved Scan Rules</h3>
            {rules.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                No saved scan rules yet. Build a filter and click Save Scan Rule — it will
                automatically appear in the Firefox Extension and Discord App!
              </p>
            ) : (
              <div className="space-y-2">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className={`rounded-lg border p-3 text-xs ${
                      editingRuleId === r.id
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleLoadRule(r)}
                        className="text-left font-semibold hover:text-[var(--accent-hover)]"
                      >
                        {r.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRule(r.id)}
                        className="text-[var(--text-muted)] hover:text-red-400"
                        aria-label="Delete rule"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="mt-1 inline-block rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                      {MODE_LABELS[r.mode]?.label ?? r.mode}
                    </div>
                    <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--text-muted)]">
                      {r.queryDsl}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Scan Jobs Monitor */}
      {tab === 'jobs' && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <h3 className="mb-3 text-sm font-semibold">Discord Ingestion &amp; Copilot Scan Jobs</h3>
          {jobs.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">No ingestion jobs recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Source</th>
                    <th className="py-2 pr-3">Mode</th>
                    <th className="py-2 pr-3">Matched / Recv</th>
                    <th className="py-2 pr-3">Ingested / Deduped</th>
                    <th className="py-2 pr-3">Outputs</th>
                    <th className="py-2">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {jobs.map((j) => (
                    <tr key={j.id}>
                      <td className="py-2 pr-3">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-semibold capitalize ${
                            j.status === 'completed'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : j.status === 'failed'
                                ? 'bg-red-500/15 text-red-400'
                                : 'bg-sky-500/15 text-sky-400'
                          }`}
                        >
                          {j.status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px]">{j.source}</td>
                      <td className="py-2 pr-3">{MODE_LABELS[j.mode]?.label ?? j.mode}</td>
                      <td className="py-2 pr-3">
                        {j.totalMatched} / {j.totalReceived}
                      </td>
                      <td className="py-2 pr-3">
                        {j.totalIngested} / {j.totalDeduped}
                      </td>
                      <td className="py-2 pr-3 text-[11px] text-[var(--text-muted)]">
                        {j.errorMessage ? (
                          <span className="text-red-400">{j.errorMessage}</span>
                        ) : (
                          [
                            j.summary.notesWritten?.length
                              ? `Notes: ${j.summary.notesWritten.join(', ')}`
                              : null,
                            j.summary.entitiesLinked?.length
                              ? `Entities: ${j.summary.entitiesLinked.length}`
                              : null,
                            j.summary.proposalsCreated
                              ? `Proposals: ${j.summary.proposalsCreated}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' • ') || '—'
                        )}
                      </td>
                      <td className="py-2 text-[11px] text-[var(--text-muted)]">
                        {new Date(j.startedAtMs).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Profile Review Queue */}
      {tab === 'review' && (
        <ProfileReviewQueue
          proposals={proposals}
          onApprove={handleApproveProposal}
          onReject={handleRejectProposal}
        />
      )}

      {/* TAB 4: Offline Discord Data Package ZIP Uploader */}
      {tab === 'zip' && (
        <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center gap-2">
            <FileArchive className="h-5 w-5 text-[var(--accent)]" />
            <div>
              <h3 className="text-sm font-semibold">Upload Discord Data Package (.zip)</h3>
              <p className="text-xs text-[var(--text-muted)]">
                Ingest offline Discord GDPR Data Exports without needing a live Discord session or bot.
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-6 text-center">
            <input
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => setZipFile(e.target.files?.[0] ?? null)}
              className="text-xs"
            />
            {zipFile && (
              <div className="mt-2 text-xs text-emerald-400">
                Selected: <strong>{zipFile.name}</strong> ({Math.round(zipFile.size / 1024)} KiB)
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">Copilot Mode</span>
              <select
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={mode}
                onChange={(e) => setMode(e.target.value as DiscordCopilotMode)}
              >
                {(Object.keys(MODE_LABELS) as DiscordCopilotMode[]).map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABELS[m].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">Target Note (.md, optional)</span>
              <input
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={targetNotePath}
                onChange={(e) => setTargetNotePath(e.target.value)}
                placeholder="discord/archive-notes.md"
              />
            </label>
            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="text-[var(--text-muted)]">Active SQL-Like Filter Query</span>
              <input
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 font-mono text-xs"
                value={queryDsl}
                onChange={(e) => setQueryDsl(e.target.value)}
              />
            </label>
          </div>

          <button
            type="button"
            disabled={!zipFile || zipUploading}
            onClick={() => void handleUploadZip()}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {zipUploading ? 'Processing Data Package...' : 'Upload & Run Copilot Pipeline'}
          </button>
        </div>
      )}

      {/* TAB 5: Official Discord App Config & Firefox Extension Pairing */}
      {tab === 'connect' && (
        <div className="grid gap-4 md:grid-cols-2">
          {/* Official Discord App Config */}
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Official Discord App (API v10)</h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  config?.configured
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                }`}
              >
                {config?.configured ? 'Configured' : 'Not Configured'}
              </span>
            </div>

            <p className="text-xs text-[var(--text-muted)]">
              Supports Guild Bot mode (channels &amp; threads) and User-Installable App mode
              (<code>/adstratica scan</code> &amp; &ldquo;Send to Adstratica&rdquo; context menu).
              Secrets are encrypted at rest with AES-256-GCM.
            </p>

            <label className="block space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">
                Bot Token {config?.hasBotToken ? '(saved — enter new value to rotate)' : ''}
              </span>
              <input
                type="password"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={botTokenInput}
                onChange={(e) => setBotTokenInput(e.target.value)}
                placeholder={config?.hasBotToken ? '••••••••••••••••' : 'Paste Discord bot token...'}
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">
                Application ID {config?.applicationIdMasked ? `(${config.applicationIdMasked})` : ''}
              </span>
              <input
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={appIdInput}
                onChange={(e) => setAppIdInput(e.target.value)}
                placeholder="123456789012345678"
              />
            </label>

            <div className="space-y-1.5 text-xs">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={guildBotEnabled}
                  onChange={(e) => setGuildBotEnabled(e.target.checked)}
                />
                Enable Guild Bot mode
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={userInstallEnabled}
                  onChange={(e) => setUserInstallEnabled(e.target.checked)}
                />
                Enable User-Installable App mode
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={defaultAutoApply}
                  onChange={(e) => setDefaultAutoApply(e.target.checked)}
                />
                Auto-apply person profile edit diffs by default
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">Default Copilot Mode</span>
              <select
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={defaultMode}
                onChange={(e) => setDefaultMode(e.target.value as DiscordCopilotMode)}
              >
                {(Object.keys(MODE_LABELS) as DiscordCopilotMode[]).map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABELS[m].label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
            >
              <Save className="h-3.5 w-3.5" /> Save Encrypted Config
            </button>
          </div>

          {/* Firefox Extension Pairing Token Generator */}
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[var(--accent)]" />
              <h3 className="text-sm font-semibold">Firefox Extension Pairing (Discrub-Style)</h3>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-[var(--accent)]/30 bg-[var(--accent)]/10 p-3 text-xs">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
              <span>
                <strong>Zero-server Discord auth policy:</strong> Your Discord session stays
                strictly inside Firefox. The extension authenticates to Adstratica using only the
                Adstratica Bearer token below to send normalized filtered messages.
              </span>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs">
              <div className="text-[var(--text-muted)]">Adstratica Server URL</div>
              <div className="font-mono font-semibold">{serverOrigin}</div>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-[var(--text-muted)]">Token Label</span>
              <input
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs"
                value={pairingLabel}
                onChange={(e) => setPairingLabel(e.target.value)}
              />
            </label>

            <button
              type="button"
              onClick={() => void handleGeneratePairingToken()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
            >
              <KeyRound className="h-3.5 w-3.5" /> Generate Pairing Bearer Token
            </button>

            {pairingToken && (
              <div className="space-y-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs">
                <div className="font-semibold text-emerald-300">
                  Copy this Bearer token now (shown once):
                </div>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 overflow-x-auto rounded bg-black/40 p-2 font-mono text-[11px]">
                    {pairingToken.token}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(pairingToken.token);
                      setCopiedToken(true);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs hover:bg-[var(--accent)]/30"
                  >
                    {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedToken ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Expires {new Date(pairingToken.expiresAtMs).toLocaleDateString()} • Synced catalog
                  entries: {catalogCount}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
