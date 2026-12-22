import { useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateDiscordQuery,
  getDiscordQueryCompletions,
  tryParseDiscordQuery,
  type DiscordAutocompleteCatalog,
  type DiscordCopilotMode,
  type DiscordScanRule,
} from '@adstratica/shared';
import {
  AdstraticaBridgeService,
  type AdstraticaConnectionConfig,
} from '../services/AdstraticaBridgeService';
import { parseAndFilterDataPackageZip } from '../services/DataPackageZipService';
import {
  MessageFetchService,
  type DiscordChannelSummary,
  type DiscordGuildSummary,
  type FetchProgressSnapshot,
} from '../services/MessageFetchService';

type PopupTab = 'live' | 'zip' | 'connect';

const bridgeService = new AdstraticaBridgeService();

function requestDiscordTabToken(): Promise<{ ok: boolean; token?: string; error?: string }> {
  const g = globalThis as unknown as {
    browser?: { runtime?: { sendMessage: (msg: unknown) => Promise<unknown> } };
    chrome?: { runtime?: { sendMessage: (msg: unknown) => Promise<unknown> } };
  };
  const runtime = g.browser?.runtime ?? g.chrome?.runtime;
  if (!runtime?.sendMessage) {
    return Promise.resolve({ ok: false, error: 'Extension runtime unavailable outside Firefox.' });
  }
  return runtime.sendMessage({ type: 'ADSTRATICA_REQUEST_LOCAL_DISCORD_SESSION' }) as Promise<{
    ok: boolean;
    token?: string;
    error?: string;
  }>;
}

export function PopupApp() {
  const [tab, setTab] = useState<PopupTab>('live');
  const [config, setConfig] = useState<AdstraticaConnectionConfig>({
    serverUrl: 'http://127.0.0.1:3000',
    bearerToken: '',
  });
  const [connected, setConnected] = useState(false);
  const [rules, setRules] = useState<DiscordScanRule[]>([]);
  const [catalog, setCatalog] = useState<DiscordAutocompleteCatalog>({});

  // Strictly in-memory Discord session token (zero-server policy: NEVER sent to Adstratica)
  const [discordToken, setDiscordToken] = useState('');
  const [dmChannels, setDmChannels] = useState<DiscordChannelSummary[]>([]);
  const [guilds, setGuilds] = useState<DiscordGuildSummary[]>([]);
  const [selectedGuildId, setSelectedGuildId] = useState('');
  const [guildChannels, setGuildChannels] = useState<DiscordChannelSummary[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState('');
  const [includeThreads, setIncludeThreads] = useState(true);
  const [delayMs, setDelayMs] = useState(400);
  const [maxMessages, setMaxMessages] = useState(250);

  // Filter & Copilot controls
  const [selectedRuleId, setSelectedRuleId] = useState('');
  const [queryDsl, setQueryDsl] = useState("FROM * WHERE NOT is = 'bot' ORDER BY timestamp DESC LIMIT 200");
  const [cursorPos, setCursorPos] = useState(0);
  const [mode, setMode] = useState<DiscordCopilotMode>('note_taking');
  const [targetNotePath, setTargetNotePath] = useState('');

  // Run state & progress
  const fetcherRef = useRef<MessageFetchService>(new MessageFetchService());
  const [progress, setProgress] = useState<FetchProgressSnapshot | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipBusy, setZipBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const saved = await bridgeService.loadConfig();
      setConfig(saved);
      if (saved.bearerToken) {
        try {
          await bridgeService.testConnection(saved);
          setConnected(true);
          const [loadedRules, loadedCatalog] = await Promise.all([
            bridgeService.fetchRules(saved),
            bridgeService.fetchCatalog(saved),
          ]);
          setRules(loadedRules);
          setCatalog(loadedCatalog);
        } catch {
          setConnected(false);
        }
      }
    })();
  }, []);

  const parseCheck = useMemo(() => tryParseDiscordQuery(queryDsl), [queryDsl]);
  const completions = useMemo(
    () => getDiscordQueryCompletions(queryDsl, cursorPos || queryDsl.length, catalog),
    [queryDsl, cursorPos, catalog],
  );

  const allChannels = useMemo(
    () => [...dmChannels, ...guildChannels],
    [dmChannels, guildChannels],
  );

  const handleSaveAndTest = async () => {
    setStatusMessage(null);
    try {
      await bridgeService.saveConfig(config);
      await bridgeService.testConnection(config);
      setConnected(true);
      const [loadedRules, loadedCatalog] = await Promise.all([
        bridgeService.fetchRules(config),
        bridgeService.fetchCatalog(config),
      ]);
      setRules(loadedRules);
      setCatalog(loadedCatalog);
      setStatusMessage({
        kind: 'ok',
        text: `Connected to Adstratica (${loadedRules.length} saved rules loaded).`,
      });
    } catch (err) {
      setConnected(false);
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Connection failed',
      });
    }
  };

  const handleDetectDiscordTab = async () => {
    const res = await requestDiscordTabToken();
    if (res.ok && res.token) {
      setDiscordToken(res.token);
      setStatusMessage({
        kind: 'ok',
        text: 'Loaded local Discord session from active Firefox tab (kept strictly in browser memory).',
      });
    } else {
      setStatusMessage({
        kind: 'error',
        text: res.error || 'Could not detect active Discord tab session.',
      });
    }
  };

  const handleLoadDiscordSources = async () => {
    if (!discordToken.trim()) {
      setStatusMessage({ kind: 'error', text: 'Detect Discord tab session first.' });
      return;
    }
    try {
      const [dms, gList] = await Promise.all([
        fetcherRef.current.listDirectMessages(discordToken.trim()),
        fetcherRef.current.listGuilds(discordToken.trim()),
      ]);
      setDmChannels(dms);
      setGuilds(gList);
      if (dms[0] && !selectedChannelId) {
        setSelectedChannelId(dms[0].id);
      }
      setStatusMessage({
        kind: 'ok',
        text: `Loaded ${dms.length} DMs/Group DMs and ${gList.length} servers locally.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to list Discord channels',
      });
    }
  };

  const handleSelectGuild = async (guildId: string) => {
    setSelectedGuildId(guildId);
    if (!guildId || !discordToken.trim()) {
      setGuildChannels([]);
      return;
    }
    const g = guilds.find((item) => item.id === guildId);
    try {
      const channels = await fetcherRef.current.listGuildChannels(
        discordToken.trim(),
        guildId,
        g?.name ?? guildId,
      );
      setGuildChannels(channels);
      if (channels[0]) setSelectedChannelId(channels[0].id);
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to list server channels',
      });
    }
  };

  const handleApplyRulePreset = (ruleId: string) => {
    setSelectedRuleId(ruleId);
    const rule = rules.find((r) => r.id === ruleId);
    if (!rule) return;
    setQueryDsl(rule.queryDsl);
    setMode(rule.mode);
    setTargetNotePath(rule.targetNotePath ?? '');
  };

  const handleStartLiveScan = async () => {
    if (!connected || !config.bearerToken) {
      setStatusMessage({ kind: 'error', text: 'Connect to Adstratica first (Connect tab).' });
      return;
    }
    if (!discordToken.trim()) {
      setStatusMessage({ kind: 'error', text: 'Detect local Discord session first.' });
      return;
    }
    if (!parseCheck.ok) {
      setStatusMessage({ kind: 'error', text: `Invalid filter DSL: ${parseCheck.error}` });
      return;
    }
    const target = allChannels.find((c) => c.id === selectedChannelId);
    if (!target) {
      setStatusMessage({ kind: 'error', text: 'Select a DM or server channel to scan.' });
      return;
    }

    setStatusMessage(null);
    try {
      const fetched = await fetcherRef.current.fetchMessages(discordToken.trim(), {
        channel: {
          channelId: target.id,
          channelName: target.name,
          guildId: target.guildId ?? null,
          guildName: target.guildName ?? null,
          isDm: target.isDm,
        },
        maxMessages,
        delayMs,
        includeThreads,
        onProgress: (snap) => setProgress(snap),
      });

      const matched = evaluateDiscordQuery(parseCheck.ast, fetched);
      if (matched.length === 0) {
        setStatusMessage({
          kind: 'info',
          text: `Fetched ${fetched.length} messages; 0 matched your SQL-like filter.`,
        });
        return;
      }

      const res = await bridgeService.sendMatchedBatches(config, matched, {
        source: 'firefox_extension',
        mode,
        ruleId: selectedRuleId || null,
        queryDsl,
        targetNotePath: targetNotePath.trim() || null,
      });

      setStatusMessage({
        kind: 'ok',
        text: `Sent ${matched.length}/${fetched.length} matched messages -> ingested ${res.totalIngested}, deduped ${res.totalDeduped}${res.proposalsCreated ? `, proposals: ${res.proposalsCreated}` : ''}.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Live scan failed',
      });
    }
  };

  const handleImportZip = async () => {
    if (!zipFile) {
      setStatusMessage({ kind: 'error', text: 'Select a Discord Data Package .zip file.' });
      return;
    }
    if (!connected || !config.bearerToken) {
      setStatusMessage({ kind: 'error', text: 'Connect to Adstratica first (Connect tab).' });
      return;
    }
    if (!parseCheck.ok) {
      setStatusMessage({ kind: 'error', text: `Invalid filter DSL: ${parseCheck.error}` });
      return;
    }

    setZipBusy(true);
    setStatusMessage(null);
    try {
      const parsed = await parseAndFilterDataPackageZip(zipFile, queryDsl);
      if (parsed.catalog.length > 0) {
        await bridgeService.syncCatalog(config, parsed.catalog).catch(() => {});
      }
      if (parsed.matched.length === 0) {
        setStatusMessage({
          kind: 'info',
          text: `Parsed ${parsed.totalParsed} ZIP messages; 0 matched your filter.`,
        });
        return;
      }
      const res = await bridgeService.sendMatchedBatches(config, parsed.matched, {
        source: 'data_package_zip',
        mode,
        ruleId: selectedRuleId || null,
        queryDsl,
        targetNotePath: targetNotePath.trim() || null,
      });
      setStatusMessage({
        kind: 'ok',
        text: `ZIP parsed ${parsed.totalParsed}, matched ${parsed.matched.length} -> ingested ${res.totalIngested}, deduped ${res.totalDeduped}.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'ZIP import failed',
      });
    } finally {
      setZipBusy(false);
    }
  };

  const applySuggestion = (insertText: string) => {
    const next =
      queryDsl.slice(0, completions.replaceStart) +
      insertText +
      queryDsl.slice(completions.replaceEnd);
    setQueryDsl(next);
    setCursorPos(completions.replaceStart + insertText.length);
  };

  const isRunning = progress?.state === 'running';
  const isPaused = progress?.state === 'paused';

  return (
    <div className="popup-shell">
      <div className="header">
        <h1>Adstratica Discord Bridge</h1>
        <span className={`badge ${connected ? 'ok' : ''}`}>
          {connected ? 'Connected' : 'Disconnected'}
        </span>
      </div>

      <div className="policy-note">
        Zero-server Discord auth policy: Discord session tokens stay strictly inside Firefox and are
        never sent to Adstratica. Only filtered message payloads are uploaded.
      </div>

      <div className="tabs">
        <button
          type="button"
          className={`tab-btn ${tab === 'live' ? 'active' : ''}`}
          onClick={() => setTab('live')}
        >
          Live Scan
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'zip' ? 'active' : ''}`}
          onClick={() => setTab('zip')}
        >
          Data Package ZIP
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'connect' ? 'active' : ''}`}
          onClick={() => setTab('connect')}
        >
          Connect
        </button>
      </div>

      {tab === 'connect' && (
        <div className="card">
          <label className="label">
            Adstratica Server URL
            <input
              className="input"
              value={config.serverUrl}
              onChange={(e) => setConfig({ ...config, serverUrl: e.target.value })}
              placeholder="http://127.0.0.1:3000"
            />
          </label>
          <label className="label">
            Adstratica Bearer Pairing Token
            <input
              className="input"
              type="password"
              value={config.bearerToken}
              onChange={(e) => setConfig({ ...config, bearerToken: e.target.value })}
              placeholder="ads_..."
            />
          </label>
          <button type="button" className="btn primary" onClick={handleSaveAndTest}>
            Save &amp; Test Connection
          </button>
        </div>
      )}

      {(tab === 'live' || tab === 'zip') && (
        <>
          {tab === 'live' && (
            <div className="card">
              <div className="row">
                <button type="button" className="btn" onClick={handleDetectDiscordTab}>
                  Detect Discord Tab
                </button>
                <button type="button" className="btn" onClick={handleLoadDiscordSources}>
                  Load DMs &amp; Servers
                </button>
              </div>
              <label className="label">
                Server (optional — leave blank for DMs / Group DMs)
                <select
                  className="select"
                  value={selectedGuildId}
                  onChange={(e) => void handleSelectGuild(e.target.value)}
                >
                  <option value="">Direct Messages &amp; Group DMs</option>
                  {guilds.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="label">
                Target Channel / DM
                <select
                  className="select"
                  value={selectedChannelId}
                  onChange={(e) => setSelectedChannelId(e.target.value)}
                >
                  <option value="">Select channel or DM...</option>
                  {(selectedGuildId ? guildChannels : dmChannels).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.isDm ? `DM: ${c.name}` : `#${c.name}`}
                    </option>
                  ))}
                </select>
              </label>
              <div className="row">
                <label className="label" style={{ flex: 1 }}>
                  Max Messages
                  <input
                    className="input"
                    type="number"
                    min={10}
                    max={5000}
                    value={maxMessages}
                    onChange={(e) => setMaxMessages(Number(e.target.value) || 250)}
                  />
                </label>
                <label className="label" style={{ flex: 1 }}>
                  Delay (ms)
                  <input
                    className="input"
                    type="number"
                    min={100}
                    max={5000}
                    value={delayMs}
                    onChange={(e) => setDelayMs(Number(e.target.value) || 400)}
                  />
                </label>
              </div>
              <label className="row" style={{ fontSize: 12, color: 'var(--muted)' }}>
                <input
                  type="checkbox"
                  checked={includeThreads}
                  onChange={(e) => setIncludeThreads(e.target.checked)}
                />
                Discover &amp; scan channel threads
              </label>
            </div>
          )}

          {tab === 'zip' && (
            <div className="card">
              <label className="label">
                Discord Data Package (.zip)
                <input
                  className="input"
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => setZipFile(e.target.files?.[0] ?? null)}
                />
              </label>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                Parsed locally in Firefox and filtered with the shared SQL-like DSL AST before
                uploading matched messages.
              </div>
            </div>
          )}

          <div className="card">
            <label className="label">
              Saved Scan Rule Preset
              <select
                className="select"
                value={selectedRuleId}
                onChange={(e) => handleApplyRulePreset(e.target.value)}
              >
                <option value="">Custom filter...</option>
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.mode})
                  </option>
                ))}
              </select>
            </label>

            <label className="label">
              SQL-Like Filter Query
              <textarea
                className="textarea"
                value={queryDsl}
                onChange={(e) => {
                  setQueryDsl(e.target.value);
                  setCursorPos(e.target.selectionStart);
                }}
                onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart)}
                onClick={(e) => setCursorPos(e.currentTarget.selectionStart)}
              />
            </label>
            <div style={{ fontSize: 11, color: parseCheck.ok ? 'var(--success)' : 'var(--danger)' }}>
              {parseCheck.ok ? 'Valid filter AST' : `Syntax error: ${parseCheck.error}`}
            </div>
            {completions.items.length > 0 && (
              <div className="suggestions">
                {completions.items.slice(0, 8).map((c) => (
                  <button
                    key={`${c.kind}-${c.label}`}
                    type="button"
                    className="chip"
                    onClick={() => applySuggestion(c.insertText)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}

            <div className="row">
              <label className="label" style={{ flex: 1 }}>
                Copilot Mode
                <select
                  className="select"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as DiscordCopilotMode)}
                >
                  <option value="note_taking">Note Taking</option>
                  <option value="knowledge_saving">Knowledge Saving</option>
                  <option value="person_profile_editing">Person Profile Editing</option>
                  <option value="ttrpg_mode">TTRPG Mode</option>
                  <option value="custom">Custom Profile</option>
                </select>
              </label>
              <label className="label" style={{ flex: 1 }}>
                Target Note (optional)
                <input
                  className="input"
                  value={targetNotePath}
                  onChange={(e) => setTargetNotePath(e.target.value)}
                  placeholder="discord/notes.md"
                />
              </label>
            </div>

            {tab === 'live' ? (
              <div className="row">
                <button
                  type="button"
                  className="btn primary"
                  disabled={isRunning || isPaused}
                  onClick={() => void handleStartLiveScan()}
                >
                  Start Scan
                </button>
                {isRunning && (
                  <button type="button" className="btn" onClick={() => fetcherRef.current.pause()}>
                    Pause
                  </button>
                )}
                {isPaused && (
                  <button type="button" className="btn" onClick={() => fetcherRef.current.resume()}>
                    Resume
                  </button>
                )}
                {(isRunning || isPaused) && (
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => fetcherRef.current.cancel()}
                  >
                    Cancel
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled={zipBusy || !zipFile}
                onClick={() => void handleImportZip()}
              >
                {zipBusy ? 'Parsing & Uploading...' : 'Filter & Send ZIP to Adstratica'}
              </button>
            )}
          </div>
        </>
      )}

      {progress && (
        <div className="status-box">
          State: <strong>{progress.state}</strong> | Target: {progress.currentTarget} | Fetched:{' '}
          <strong>{progress.fetchedCount}</strong>
          {progress.threadsDiscovered > 0 ? ` | Threads: ${progress.threadsDiscovered}` : ''}
          {progress.rateLimitWaitMs > 0 ? ` | 429 Backoff: ${progress.rateLimitWaitMs}ms` : ''}
        </div>
      )}

      {statusMessage && (
        <div
          className={`status-box ${statusMessage.kind === 'error' ? 'error' : statusMessage.kind === 'ok' ? 'ok' : ''}`}
        >
          {statusMessage.text}
        </div>
      )}
    </div>
  );
}
