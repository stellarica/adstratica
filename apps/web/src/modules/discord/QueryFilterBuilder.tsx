import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  DISCORD_FILTER_FIELDS,
  DISCORD_HAS_VALUES,
  DISCORD_IS_VALUES,
  OPERATORS_BY_FIELD,
  getDiscordQueryCompletions,
  guiFilterToQuery,
  queryToGuiFilter,
  type DiscordAutocompleteCatalog,
  type DiscordComparisonOperator,
  type DiscordFilterField,
  type DiscordFromScope,
  type DiscordFromScopeKind,
  type DiscordGuiFilterState,
  type DiscordGuiRuleCondition,
  type DiscordGuiRuleGroup,
} from '@adstratica/shared';
import { CheckCircle2, AlertTriangle, Plus, Trash2, Code2, SlidersHorizontal } from 'lucide-react';

interface QueryFilterBuilderProps {
  query: string;
  onChange: (nextQuery: string) => void;
  catalog: DiscordAutocompleteCatalog;
}

function makeDefaultGuiState(): DiscordGuiFilterState {
  return {
    scopes: [{ kind: 'all', value: '*' }],
    rootGroup: {
      id: 'grp_root',
      kind: 'group',
      combinator: 'AND',
      items: [],
    },
    orderBy: { field: 'timestamp', direction: 'DESC' },
    limit: 200,
  };
}

function updateConditionInGroup(
  group: DiscordGuiRuleGroup,
  targetId: string,
  updater: (cond: DiscordGuiRuleCondition) => DiscordGuiRuleCondition,
): DiscordGuiRuleGroup {
  return {
    ...group,
    items: group.items.map((item) => {
      if (item.kind === 'condition') {
        return item.id === targetId ? updater(item) : item;
      }
      return updateConditionInGroup(item, targetId, updater);
    }),
  };
}

function removeItemInGroup(group: DiscordGuiRuleGroup, targetId: string): DiscordGuiRuleGroup {
  return {
    ...group,
    items: group.items
      .filter((item) => item.id !== targetId)
      .map((item) => (item.kind === 'group' ? removeItemInGroup(item, targetId) : item)),
  };
}

export function QueryFilterBuilder({ query, onChange, catalog }: QueryFilterBuilderProps) {
  const [cursorPos, setCursorPos] = useState(query.length);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [newScopeKind, setNewScopeKind] = useState<DiscordFromScopeKind>('channel');
  const [newScopeValue, setNewScopeValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const parsed = useMemo(() => queryToGuiFilter(query), [query]);
  const guiState: DiscordGuiFilterState = parsed.ok ? parsed.gui : makeDefaultGuiState();

  const completionResult = useMemo(
    () => getDiscordQueryCompletions(query, cursorPos, catalog),
    [query, cursorPos, catalog],
  );

  const syncFromGui = (nextGui: DiscordGuiFilterState) => {
    try {
      const nextText = guiFilterToQuery(nextGui);
      onChange(nextText);
    } catch {
      // Ignore transient incomplete GUI edits
    }
  };

  const applyCompletion = (insertText: string) => {
    const before = query.slice(0, completionResult.replaceStart);
    const after = query.slice(completionResult.replaceEnd);
    const next = `${before}${insertText}${after}`;
    const nextCursor = completionResult.replaceStart + insertText.length;
    onChange(next);
    setCursorPos(nextCursor);
    setActiveSuggestionIdx(0);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const items = completionResult.items;
    if (!showAutocomplete || items.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestionIdx((i) => (i + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestionIdx((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      const chosen = items[activeSuggestionIdx] ?? items[0];
      if (chosen) {
        e.preventDefault();
        applyCompletion(chosen.insertText);
      }
    } else if (e.key === 'Escape') {
      setShowAutocomplete(false);
    }
  };

  const handleAddScope = () => {
    const val = newScopeKind === 'all' ? '*' : newScopeValue.trim().replace(/^#/, '');
    if (!val) return;
    const baseScopes =
      newScopeKind === 'all'
        ? []
        : guiState.scopes.filter((s) => s.kind !== 'all');
    const nextScopes: DiscordFromScope[] = [...baseScopes, { kind: newScopeKind, value: val }];
    syncFromGui({ ...guiState, scopes: nextScopes });
    setNewScopeValue('');
  };

  const handleRemoveScope = (idx: number) => {
    const remaining = guiState.scopes.filter((_, i) => i !== idx);
    syncFromGui({
      ...guiState,
      scopes: remaining.length > 0 ? remaining : [{ kind: 'all', value: '*' }],
    });
  };

  const handleAddCondition = () => {
    const cond: DiscordGuiRuleCondition = {
      id: `cond_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'condition',
      field: 'content',
      operator: 'CONTAINS',
      value: 'notes',
    };
    syncFromGui({
      ...guiState,
      rootGroup: {
        ...guiState.rootGroup,
        items: [...guiState.rootGroup.items, cond],
      },
    });
  };

  const handleConditionChange = (
    id: string,
    patch: Partial<DiscordGuiRuleCondition>,
  ) => {
    const updatedGroup = updateConditionInGroup(guiState.rootGroup, id, (cond) => {
      const nextField = patch.field ?? cond.field;
      const allowedOps = OPERATORS_BY_FIELD[nextField];
      let nextOp = patch.operator ?? cond.operator;
      if (!allowedOps.includes(nextOp)) {
        nextOp = allowedOps[0] as DiscordComparisonOperator | 'BETWEEN';
      }
      let nextVal = patch.value !== undefined ? patch.value : cond.value;
      if (patch.field && patch.field !== cond.field) {
        if (nextField === 'has') nextVal = 'link';
        else if (nextField === 'is') nextVal = 'pinned';
        else if (nextField === 'reactions') nextVal = '1';
        else if (nextField === 'date' || nextField === 'timestamp') {
          nextVal = new Date().toISOString().slice(0, 10);
        }
      }
      return {
        ...cond,
        ...patch,
        field: nextField,
        operator: nextOp,
        value: nextVal,
      };
    });
    syncFromGui({ ...guiState, rootGroup: updatedGroup });
  };

  const renderValueControl = (cond: DiscordGuiRuleCondition) => {
    if (cond.field === 'has') {
      return (
        <select
          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
          value={cond.value}
          onChange={(e) => handleConditionChange(cond.id, { value: e.target.value })}
        >
          {DISCORD_HAS_VALUES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      );
    }
    if (cond.field === 'is') {
      return (
        <select
          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
          value={cond.value}
          onChange={(e) => handleConditionChange(cond.id, { value: e.target.value })}
        >
          {DISCORD_IS_VALUES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      );
    }

    const listId = `discord-val-${cond.field}`;
    return (
      <div className="flex flex-1 items-center gap-1.5">
        <input
          className="min-w-0 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
          list={listId}
          value={cond.value}
          onChange={(e) => handleConditionChange(cond.id, { value: e.target.value })}
          placeholder={
            cond.field === 'date'
              ? 'YYYY-MM-DD'
              : cond.field === 'reactions'
                ? '3'
                : 'value...'
          }
        />
        {cond.operator === 'BETWEEN' && (
          <>
            <span className="text-[11px] text-[var(--text-muted)]">AND</span>
            <input
              className="w-32 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
              value={cond.valueTo ?? ''}
              onChange={(e) => handleConditionChange(cond.id, { valueTo: e.target.value })}
              placeholder="YYYY-MM-DD"
            />
          </>
        )}
      </div>
    );
  };

  const flatConditions = guiState.rootGroup.items.filter(
    (item): item is DiscordGuiRuleCondition => item.kind === 'condition',
  );

  return (
    <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      {/* Visual Filter Builder Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-sm font-semibold">Visual SQL-Like Filter Builder</h3>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {parsed.ok ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Valid Filter AST
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-0.5 text-red-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              Syntax error (pos {parsed.position})
            </span>
          )}
        </div>
      </div>

      {/* FROM Scope Chips */}
      <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            FROM
          </span>
          {guiState.scopes.map((scope, idx) => (
            <span
              key={`${scope.kind}-${scope.value}-${idx}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-2.5 py-0.5 text-xs font-medium"
            >
              <span>
                {scope.kind === 'all' ? '* (All Sources)' : `${scope.kind}:${scope.value}`}
              </span>
              {!(scope.kind === 'all' && guiState.scopes.length === 1) && (
                <button
                  type="button"
                  onClick={() => handleRemoveScope(idx)}
                  className="text-[var(--text-muted)] hover:text-red-400"
                  aria-label="Remove scope"
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
            value={newScopeKind}
            onChange={(e) => setNewScopeKind(e.target.value as DiscordFromScopeKind)}
          >
            <option value="all">* (All)</option>
            <option value="guild">guild:</option>
            <option value="channel">channel:</option>
            <option value="thread">thread:</option>
            <option value="dm">dm:</option>
          </select>
          {newScopeKind !== 'all' && (
            <input
              className="min-w-[180px] flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
              list={`discord-val-${newScopeKind}`}
              value={newScopeValue}
              onChange={(e) => setNewScopeValue(e.target.value)}
              placeholder={`Enter ${newScopeKind} name or ID...`}
            />
          )}
          <button
            type="button"
            onClick={handleAddScope}
            className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--accent)]/20"
          >
            <Plus className="h-3.5 w-3.5" /> Add Scope
          </button>
        </div>
      </div>

      {/* WHERE Rule Tree */}
      <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              WHERE
            </span>
            <select
              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-semibold"
              value={guiState.rootGroup.combinator}
              onChange={(e) =>
                syncFromGui({
                  ...guiState,
                  rootGroup: {
                    ...guiState.rootGroup,
                    combinator: e.target.value as 'AND' | 'OR',
                  },
                })
              }
            >
              <option value="AND">Match ALL (AND)</option>
              <option value="OR">Match ANY (OR)</option>
            </select>
          </div>
          <button
            type="button"
            onClick={handleAddCondition}
            className="inline-flex items-center gap-1 rounded bg-[var(--accent)]/15 px-2.5 py-1 text-xs font-medium text-[var(--accent-hover)] hover:bg-[var(--accent)]/25"
          >
            <Plus className="h-3.5 w-3.5" /> Add Condition
          </button>
        </div>

        {flatConditions.length === 0 ? (
          <div className="text-xs text-[var(--text-muted)]">
            No WHERE filters — all messages in the selected FROM scope will match.
          </div>
        ) : (
          <div className="space-y-2">
            {flatConditions.map((cond) => (
              <div
                key={cond.id}
                className="flex flex-wrap items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
              >
                <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                  <input
                    type="checkbox"
                    checked={Boolean(cond.negated)}
                    onChange={(e) =>
                      handleConditionChange(cond.id, { negated: e.target.checked })
                    }
                  />
                  NOT
                </label>

                <select
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs font-medium"
                  value={cond.field}
                  onChange={(e) =>
                    handleConditionChange(cond.id, {
                      field: e.target.value as DiscordFilterField,
                    })
                  }
                >
                  {DISCORD_FILTER_FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>

                <select
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
                  value={cond.operator}
                  onChange={(e) =>
                    handleConditionChange(cond.id, {
                      operator: e.target.value as DiscordComparisonOperator | 'BETWEEN',
                    })
                  }
                >
                  {OPERATORS_BY_FIELD[cond.field].map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>

                {renderValueControl(cond)}

                <button
                  type="button"
                  onClick={() =>
                    syncFromGui({
                      ...guiState,
                      rootGroup: removeItemInGroup(guiState.rootGroup, cond.id),
                    })
                  }
                  className="rounded p-1 text-[var(--text-muted)] hover:bg-red-500/15 hover:text-red-400"
                  aria-label="Remove condition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* ORDER BY & LIMIT */}
        <div className="flex flex-wrap items-center gap-4 pt-2 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-[var(--text-muted)]">ORDER BY timestamp</span>
            <select
              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
              value={guiState.orderBy?.direction ?? 'NONE'}
              onChange={(e) => {
                const v = e.target.value;
                syncFromGui({
                  ...guiState,
                  orderBy:
                    v === 'NONE'
                      ? null
                      : { field: 'timestamp', direction: v as 'ASC' | 'DESC' },
                });
              }}
            >
              <option value="DESC">DESC (Newest)</option>
              <option value="ASC">ASC (Oldest)</option>
              <option value="NONE">Unsorted</option>
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-[var(--text-muted)]">LIMIT</span>
            <input
              type="number"
              min={1}
              max={50000}
              className="w-24 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs"
              value={guiState.limit ?? ''}
              placeholder="none"
              onChange={(e) => {
                const num = Number(e.target.value);
                syncFromGui({
                  ...guiState,
                  limit: Number.isInteger(num) && num > 0 ? num : null,
                });
              }}
            />
          </div>
        </div>
      </div>

      {/* Live Synced SQL-Like Query Editor with Cursor-Aware Autocomplete */}
      <div className="relative space-y-1.5">
        <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" />
            SQL-Like Query Text (Live Synced + Autocomplete)
          </span>
          <span>Tab / Enter to accept suggestion</span>
        </div>

        <textarea
          ref={textareaRef}
          rows={3}
          spellCheck={false}
          data-testid="discord-query-editor"
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          value={query}
          onFocus={(e) => {
            setCursorPos(e.currentTarget.selectionStart);
            setShowAutocomplete(true);
          }}
          onBlur={() => {
            setTimeout(() => setShowAutocomplete(false), 150);
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setCursorPos(e.target.selectionStart);
            setActiveSuggestionIdx(0);
            setShowAutocomplete(true);
          }}
          onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart)}
          onClick={(e) => {
            setCursorPos(e.currentTarget.selectionStart);
            setShowAutocomplete(true);
          }}
          onKeyDown={handleEditorKeyDown}
          placeholder="FROM #general WHERE author = 'alice' AND has = 'link' ORDER BY timestamp DESC LIMIT 100"
        />

        {!parsed.ok && (
          <div className="text-xs text-red-400">{parsed.error}</div>
        )}

        {showAutocomplete && completionResult.items.length > 0 && (
          <div
            data-testid="discord-query-autocomplete"
            className="absolute left-0 right-0 z-20 mt-1 max-h-52 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-xl"
          >
            {completionResult.items.slice(0, 12).map((item, idx) => (
              <button
                key={`${item.kind}-${item.label}-${idx}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCompletion(item.insertText);
                }}
                className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs ${
                  idx === activeSuggestionIdx
                    ? 'bg-[var(--accent)] text-white'
                    : 'hover:bg-[var(--bg-surface)]'
                }`}
              >
                <span className="font-mono font-semibold">{item.label}</span>
                <span
                  className={`text-[11px] ${
                    idx === activeSuggestionIdx ? 'text-white/80' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {item.detail || item.kind}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Catalog Datalists for visual condition inputs */}
      <datalist id="discord-val-author">
        {(catalog.users ?? []).map((u) => (
          <option key={u.id} value={u.username} />
        ))}
      </datalist>
      <datalist id="discord-val-mentions">
        {(catalog.users ?? []).map((u) => (
          <option key={u.id} value={u.username} />
        ))}
      </datalist>
      <datalist id="discord-val-channel">
        {(catalog.channels ?? []).map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>
      <datalist id="discord-val-guild">
        {(catalog.guilds ?? []).map((g) => (
          <option key={g.id} value={g.name} />
        ))}
      </datalist>
      <datalist id="discord-val-thread">
        {(catalog.threads ?? []).map((t) => (
          <option key={t.id} value={t.name} />
        ))}
      </datalist>
      <datalist id="discord-val-dm">
        {(catalog.dms ?? []).map((d) => (
          <option key={d.id} value={d.name} />
        ))}
      </datalist>
    </div>
  );
}
