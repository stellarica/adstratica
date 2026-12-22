import type {
  DiscordAutocompleteCatalog,
  DiscordNormalizedMessage,
} from '../types/discord.js';

export const DISCORD_FILTER_FIELDS = [
  'author',
  'author_id',
  'channel',
  'guild',
  'thread',
  'date',
  'timestamp',
  'content',
  'has',
  'is',
  'reactions',
  'mentions',
] as const;

export type DiscordFilterField = (typeof DISCORD_FILTER_FIELDS)[number];

export const DISCORD_HAS_VALUES = [
  'attachment',
  'link',
  'embed',
  'reaction',
  'reply',
  'pin',
] as const;

export type DiscordHasValue = (typeof DISCORD_HAS_VALUES)[number];

export const DISCORD_IS_VALUES = ['bot', 'pinned', 'thread_starter'] as const;

export type DiscordIsValue = (typeof DISCORD_IS_VALUES)[number];

export type DiscordComparisonOperator =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'CONTAINS'
  | 'MATCHES';

export type DiscordFromScopeKind = 'all' | 'guild' | 'channel' | 'thread' | 'dm' | 'any';

export interface DiscordFromScope {
  kind: DiscordFromScopeKind;
  value: string;
}

export interface DiscordComparisonExpr {
  type: 'comparison';
  field: DiscordFilterField;
  operator: DiscordComparisonOperator;
  value: string | number | boolean;
}

export interface DiscordBetweenExpr {
  type: 'between';
  field: 'date' | 'timestamp';
  low: string | number;
  high: string | number;
}

export interface DiscordNotExpr {
  type: 'not';
  expr: DiscordExpr;
}

export interface DiscordLogicalExpr {
  type: 'logical';
  operator: 'AND' | 'OR';
  left: DiscordExpr;
  right: DiscordExpr;
}

export type DiscordExpr =
  | DiscordComparisonExpr
  | DiscordBetweenExpr
  | DiscordNotExpr
  | DiscordLogicalExpr;

export interface DiscordOrderByClause {
  field: 'timestamp';
  direction: 'ASC' | 'DESC';
}

export interface DiscordQueryAst {
  from: DiscordFromScope[];
  where: DiscordExpr | null;
  orderBy: DiscordOrderByClause | null;
  limit: number | null;
}

export interface DiscordGuiRuleCondition {
  id: string;
  kind: 'condition';
  field: DiscordFilterField;
  operator: DiscordComparisonOperator | 'BETWEEN';
  value: string;
  valueTo?: string;
  negated?: boolean;
}

export interface DiscordGuiRuleGroup {
  id: string;
  kind: 'group';
  combinator: 'AND' | 'OR';
  negated?: boolean;
  items: Array<DiscordGuiRuleCondition | DiscordGuiRuleGroup>;
}

export interface DiscordGuiFilterState {
  scopes: DiscordFromScope[];
  rootGroup: DiscordGuiRuleGroup;
  orderBy: DiscordOrderByClause | null;
  limit: number | null;
}

export interface DiscordCompletionItem {
  label: string;
  insertText: string;
  kind: 'keyword' | 'field' | 'operator' | 'value' | 'scope';
  detail?: string;
}

export interface DiscordCompletionResult {
  items: DiscordCompletionItem[];
  replaceStart: number;
  replaceEnd: number;
  context: string;
}

export class DiscordQueryDslError extends Error {
  readonly position: number;
  readonly code: string;

  constructor(message: string, position = 0, code = 'DSL_SYNTAX_ERROR') {
    super(message);
    this.name = 'DiscordQueryDslError';
    this.position = position;
    this.code = code;
  }
}

export type DiscordTokenType =
  | 'KEYWORD'
  | 'IDENT'
  | 'STRING'
  | 'NUMBER'
  | 'OPERATOR'
  | 'STAR'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'COLON'
  | 'EOF';

export interface DiscordToken {
  type: DiscordTokenType;
  value: string;
  raw: string;
  start: number;
  end: number;
}

const MAX_QUERY_LENGTH = 8192;
const MAX_AST_DEPTH = 32;
const MAX_LIMIT = 50_000;
const MAX_REGEX_LENGTH = 256;

const KEYWORDS = new Set([
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'BETWEEN',
  'CONTAINS',
  'MATCHES',
  'ORDER',
  'BY',
  'ASC',
  'DESC',
  'LIMIT',
]);

const FORBIDDEN_SQL_KEYWORDS = new Set([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'UNION',
  'EXEC',
  'EXECUTE',
  'PRAGMA',
  'ATTACH',
  'DETACH',
  'REPLACE',
  'VACUUM',
  'MERGE',
  'GRANT',
  'REVOKE',
  'INTO',
  'VALUES',
  'TABLE',
  'DATABASE',
  'SCHEMA',
]);

const FIELD_SET = new Set<string>(DISCORD_FILTER_FIELDS);
const HAS_VALUE_SET = new Set<string>(DISCORD_HAS_VALUES);
const IS_VALUE_SET = new Set<string>(DISCORD_IS_VALUES);

export const OPERATORS_BY_FIELD: Record<
  DiscordFilterField,
  ReadonlyArray<DiscordComparisonOperator | 'BETWEEN'>
> = {
  author: ['=', '!=', 'CONTAINS', 'MATCHES'],
  author_id: ['=', '!='],
  channel: ['=', '!=', 'CONTAINS', 'MATCHES'],
  guild: ['=', '!=', 'CONTAINS', 'MATCHES'],
  thread: ['=', '!=', 'CONTAINS', 'MATCHES'],
  date: ['>=', '<=', '>', '<', '=', '!=', 'BETWEEN'],
  timestamp: ['>=', '<=', '>', '<', '=', '!=', 'BETWEEN'],
  content: ['CONTAINS', 'MATCHES', '=', '!='],
  has: ['=', '!='],
  is: ['=', '!='],
  reactions: ['>=', '<=', '>', '<', '=', '!='],
  mentions: ['=', '!=', 'CONTAINS', 'MATCHES'],
};

const URL_REGEX = /https?:\/\/[^\s<>()]+/i;

interface RegexQuantifier {
  min: number;
  max: number | null; // null represents unbounded (Infinity)
  lazy: boolean;
}

type RegexAtom =
  | { kind: 'literal'; code: number }
  | { kind: 'shorthand'; code: string }
  | { kind: 'dot' }
  | { kind: 'charclass'; negated: boolean; body: string }
  | { kind: 'assertion' }
  | { kind: 'backref' }
  | {
      kind: 'group';
      groupKind: 'capturing' | 'non-capturing' | 'lookahead' | 'lookbehind';
      body: RegexDisjunction;
    };

interface RegexTerm {
  atom: RegexAtom;
  quantifier: RegexQuantifier | null;
}

type RegexSequence = RegexTerm[];

interface RegexDisjunction {
  alternatives: RegexSequence[];
}

interface CharSet {
  isAny: boolean;
  ascii: [number, number, number, number];
  hasNonAscii: boolean;
}

function emptyCharSet(): CharSet {
  return { isAny: false, ascii: [0, 0, 0, 0], hasNonAscii: false };
}

function anyCharSet(): CharSet {
  return { isAny: true, ascii: [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], hasNonAscii: true };
}

function addAsciiCode(cs: CharSet, code: number, caseInsensitive = true): void {
  if (code < 0 || code >= 128) {
    if (code >= 128) cs.hasNonAscii = true;
    return;
  }
  cs.ascii[code >>> 5] |= 1 << (code & 31);
  if (caseInsensitive) {
    if (code >= 65 && code <= 90) {
      const lower = code + 32;
      cs.ascii[lower >>> 5] |= 1 << (lower & 31);
    } else if (code >= 97 && code <= 122) {
      const upper = code - 32;
      cs.ascii[upper >>> 5] |= 1 << (upper & 31);
    }
  }
}

function addAsciiRange(cs: CharSet, start: number, end: number): void {
  const lo = Math.max(0, Math.min(start, end));
  const hi = Math.max(start, end);
  const asciiHi = Math.min(127, hi);
  for (let c = lo; c <= asciiHi; c += 1) {
    addAsciiCode(cs, c, true);
  }
  if (hi >= 128) {
    cs.hasNonAscii = true;
  }
}

function unionCharSets(a: CharSet, b: CharSet): CharSet {
  if (a.isAny || b.isAny) return anyCharSet();
  return {
    isAny: false,
    ascii: [
      a.ascii[0] | b.ascii[0],
      a.ascii[1] | b.ascii[1],
      a.ascii[2] | b.ascii[2],
      a.ascii[3] | b.ascii[3],
    ],
    hasNonAscii: a.hasNonAscii || b.hasNonAscii,
  };
}

function invertCharSet(cs: CharSet): CharSet {
  if (cs.isAny) {
    // Negated dot/unknown could still match non-ASCII or various chars; treat conservatively
    return anyCharSet();
  }
  return {
    isAny: false,
    ascii: [
      (~cs.ascii[0]) >>> 0,
      (~cs.ascii[1]) >>> 0,
      (~cs.ascii[2]) >>> 0,
      (~cs.ascii[3]) >>> 0,
    ],
    hasNonAscii: true,
  };
}

function charSetsOverlap(a: CharSet, b: CharSet): boolean {
  if (a.isAny || b.isAny) return true;
  if (
    ((a.ascii[0] & b.ascii[0]) |
      (a.ascii[1] & b.ascii[1]) |
      (a.ascii[2] & b.ascii[2]) |
      (a.ascii[3] & b.ascii[3])) !==
    0
  ) {
    return true;
  }
  return a.hasNonAscii && b.hasNonAscii;
}

function shorthandCharSet(code: string): CharSet {
  const cs = emptyCharSet();
  switch (code) {
    case 'd':
      addAsciiRange(cs, 48, 57);
      return cs;
    case 'D': {
      addAsciiRange(cs, 48, 57);
      return invertCharSet(cs);
    }
    case 'w':
      addAsciiRange(cs, 48, 57);
      addAsciiRange(cs, 65, 90);
      addAsciiRange(cs, 97, 122);
      addAsciiCode(cs, 95, false);
      return cs;
    case 'W': {
      addAsciiRange(cs, 48, 57);
      addAsciiRange(cs, 65, 90);
      addAsciiRange(cs, 97, 122);
      addAsciiCode(cs, 95, false);
      return invertCharSet(cs);
    }
    case 's':
      for (const ws of [9, 10, 11, 12, 13, 32]) {
        addAsciiCode(cs, ws, false);
      }
      cs.hasNonAscii = true;
      return cs;
    case 'S': {
      const s = emptyCharSet();
      for (const ws of [9, 10, 11, 12, 13, 32]) {
        addAsciiCode(s, ws, false);
      }
      return invertCharSet(s);
    }
    default:
      return anyCharSet();
  }
}

function parseEscapeCode(pattern: string, posAfterBackslash: number): { code: number | null; shorthand: string | null; nextPos: number } {
  if (posAfterBackslash >= pattern.length) {
    return { code: null, shorthand: null, nextPos: posAfterBackslash };
  }
  const ch = pattern[posAfterBackslash];
  switch (ch) {
    case 'd':
    case 'D':
    case 'w':
    case 'W':
    case 's':
    case 'S':
      return { code: null, shorthand: ch, nextPos: posAfterBackslash + 1 };
    case 'p':
    case 'P': {
      if (pattern[posAfterBackslash + 1] === '{') {
        const close = pattern.indexOf('}', posAfterBackslash + 2);
        if (close !== -1) {
          return { code: null, shorthand: ch, nextPos: close + 1 };
        }
      }
      return { code: ch.charCodeAt(0), shorthand: null, nextPos: posAfterBackslash + 1 };
    }
    case 'n':
      return { code: 10, shorthand: null, nextPos: posAfterBackslash + 1 };
    case 'r':
      return { code: 13, shorthand: null, nextPos: posAfterBackslash + 1 };
    case 't':
      return { code: 9, shorthand: null, nextPos: posAfterBackslash + 1 };
    case 'f':
      return { code: 12, shorthand: null, nextPos: posAfterBackslash + 1 };
    case 'v':
      return { code: 11, shorthand: null, nextPos: posAfterBackslash + 1 };
    case '0':
      return { code: 0, shorthand: null, nextPos: posAfterBackslash + 1 };
    case 'x': {
      const hex = pattern.slice(posAfterBackslash + 1, posAfterBackslash + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { code: parseInt(hex, 16), shorthand: null, nextPos: posAfterBackslash + 3 };
      }
      return { code: 120, shorthand: null, nextPos: posAfterBackslash + 1 };
    }
    case 'u': {
      if (pattern[posAfterBackslash + 1] === '{') {
        const close = pattern.indexOf('}', posAfterBackslash + 2);
        if (close !== -1) {
          const hex = pattern.slice(posAfterBackslash + 2, close);
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            return { code: parseInt(hex, 16), shorthand: null, nextPos: close + 1 };
          }
        }
      }
      const hex4 = pattern.slice(posAfterBackslash + 1, posAfterBackslash + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
        return { code: parseInt(hex4, 16), shorthand: null, nextPos: posAfterBackslash + 5 };
      }
      return { code: 117, shorthand: null, nextPos: posAfterBackslash + 1 };
    }
    case 'c': {
      const ctrl = pattern[posAfterBackslash + 1];
      if (ctrl && /[a-zA-Z]/.test(ctrl)) {
        return { code: ctrl.toUpperCase().charCodeAt(0) & 31, shorthand: null, nextPos: posAfterBackslash + 2 };
      }
      return { code: 99, shorthand: null, nextPos: posAfterBackslash + 1 };
    }
    default:
      return { code: ch.charCodeAt(0), shorthand: null, nextPos: posAfterBackslash + 1 };
  }
}

function charClassToCharSet(negated: boolean, body: string): CharSet {
  let cs = emptyCharSet();
  let i = 0;

  const readClassItem = (): { code: number | null; shorthand: string | null } => {
    if (body[i] === '\\' && i + 1 < body.length) {
      const esc = parseEscapeCode(body, i + 1);
      i = esc.nextPos;
      return { code: esc.code, shorthand: esc.shorthand };
    }
    const code = body.charCodeAt(i);
    i += 1;
    return { code, shorthand: null };
  };

  while (i < body.length) {
    const first = readClassItem();
    if (first.shorthand) {
      cs = unionCharSets(cs, shorthandCharSet(first.shorthand));
      continue;
    }
    if (i < body.length && body[i] === '-' && i + 1 < body.length) {
      const dashPos = i;
      i += 1;
      const second = readClassItem();
      if (first.code !== null && second.code !== null && !second.shorthand) {
        addAsciiRange(cs, first.code, second.code);
        continue;
      }
      // Fallback: '-' treated literally if second is a shorthand
      if (first.code !== null) addAsciiCode(cs, first.code, true);
      i = dashPos + 1;
      addAsciiCode(cs, 45, false);
      continue;
    }
    if (first.code !== null) {
      addAsciiCode(cs, first.code, true);
    }
  }

  return negated ? invertCharSet(cs) : cs;
}

function parseRegexAst(pattern: string): RegexDisjunction {
  let pos = 0;
  const len = pattern.length;

  function parseQuantifier(): RegexQuantifier | null {
    if (pos >= len) return null;
    const ch = pattern[pos];
    let min = 0;
    let max: number | null = null;
    if (ch === '*') {
      pos += 1;
    } else if (ch === '+') {
      min = 1;
      pos += 1;
    } else if (ch === '?') {
      min = 0;
      max = 1;
      pos += 1;
    } else if (ch === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
      if (!m) return null;
      min = Number(m[1]);
      if (m[2] === undefined) {
        max = min;
      } else if (m[2] === '') {
        max = null;
      } else {
        max = Number(m[2]);
      }
      pos += m[0].length;
    } else {
      return null;
    }
    let lazy = false;
    if (pos < len && pattern[pos] === '?') {
      lazy = true;
      pos += 1;
    }
    return { min, max, lazy };
  }

  function parseAtom(): RegexAtom {
    const ch = pattern[pos];
    if (ch === '(') {
      pos += 1;
      let groupKind: 'capturing' | 'non-capturing' | 'lookahead' | 'lookbehind' = 'capturing';
      if (pattern.startsWith('?:', pos)) {
        pos += 2;
        groupKind = 'non-capturing';
      } else if (pattern.startsWith('?=', pos) || pattern.startsWith('?!', pos)) {
        pos += 2;
        groupKind = 'lookahead';
      } else if (pattern.startsWith('?<=', pos) || pattern.startsWith('?<!', pos)) {
        pos += 3;
        groupKind = 'lookbehind';
      } else if (pattern.startsWith('?<', pos)) {
        const endName = pattern.indexOf('>', pos + 2);
        pos = endName !== -1 ? endName + 1 : pos + 2;
        groupKind = 'capturing';
      } else if (pattern[pos] === '?') {
        const colon = pattern.indexOf(':', pos + 1);
        if (colon !== -1) {
          pos = colon + 1;
          groupKind = 'non-capturing';
        }
      }
      const body = parseDisjunction();
      if (pos < len && pattern[pos] === ')') {
        pos += 1;
      }
      return { kind: 'group', groupKind, body };
    }

    if (ch === '[') {
      pos += 1;
      let negated = false;
      if (pos < len && pattern[pos] === '^') {
        negated = true;
        pos += 1;
      }
      const bodyStart = pos;
      while (pos < len) {
        if (pattern[pos] === '\\' && pos + 1 < len) {
          pos += 2;
          continue;
        }
        if (pattern[pos] === ']') {
          break;
        }
        pos += 1;
      }
      const body = pattern.slice(bodyStart, pos);
      if (pos < len && pattern[pos] === ']') {
        pos += 1;
      }
      return { kind: 'charclass', negated, body };
    }

    if (ch === '\\') {
      pos += 1;
      if (pos >= len) {
        return { kind: 'literal', code: 92 };
      }
      const next = pattern[pos];
      if (next >= '1' && next <= '9') {
        while (pos < len && pattern[pos] >= '0' && pattern[pos] <= '9') pos += 1;
        return { kind: 'backref' };
      }
      if (next === 'k' && pattern[pos + 1] === '<') {
        const close = pattern.indexOf('>', pos + 2);
        pos = close !== -1 ? close + 1 : pos + 2;
        return { kind: 'backref' };
      }
      if (next === 'b' || next === 'B') {
        pos += 1;
        return { kind: 'assertion' };
      }
      const esc = parseEscapeCode(pattern, pos);
      pos = esc.nextPos;
      if (esc.shorthand) {
        return { kind: 'shorthand', code: esc.shorthand };
      }
      return { kind: 'literal', code: esc.code ?? next.charCodeAt(0) };
    }

    if (ch === '.') {
      pos += 1;
      return { kind: 'dot' };
    }
    if (ch === '^' || ch === '$') {
      pos += 1;
      return { kind: 'assertion' };
    }

    pos += 1;
    return { kind: 'literal', code: ch.charCodeAt(0) };
  }

  function parseSequence(): RegexSequence {
    const terms: RegexSequence = [];
    while (pos < len && pattern[pos] !== '|' && pattern[pos] !== ')') {
      const atom = parseAtom();
      const quantifier = parseQuantifier();
      terms.push({ atom, quantifier });
    }
    return terms;
  }

  function parseDisjunction(): RegexDisjunction {
    const alternatives: RegexSequence[] = [parseSequence()];
    while (pos < len && pattern[pos] === '|') {
      pos += 1;
      alternatives.push(parseSequence());
    }
    return { alternatives };
  }

  return parseDisjunction();
}

function isRepeatingQuantifier(q: RegexQuantifier | null): boolean {
  return q !== null && (q.max === null || q.max > 1);
}

function canMatchEmptyTerm(term: RegexTerm): boolean {
  if (term.quantifier !== null && term.quantifier.min === 0) return true;
  if (term.atom.kind === 'assertion') return true;
  if (term.atom.kind === 'group') {
    if (term.atom.groupKind === 'lookahead' || term.atom.groupKind === 'lookbehind') return true;
    return canMatchEmptyDisjunction(term.atom.body);
  }
  return false;
}

function canMatchEmptySequence(seq: RegexSequence): boolean {
  return seq.every(canMatchEmptyTerm);
}

function canMatchEmptyDisjunction(disj: RegexDisjunction): boolean {
  return disj.alternatives.some(canMatchEmptySequence);
}

function firstCharSetAtom(atom: RegexAtom): CharSet {
  switch (atom.kind) {
    case 'literal': {
      const cs = emptyCharSet();
      addAsciiCode(cs, atom.code, true);
      return cs;
    }
    case 'shorthand':
      return shorthandCharSet(atom.code);
    case 'charclass':
      return charClassToCharSet(atom.negated, atom.body);
    case 'dot':
      return anyCharSet();
    case 'assertion':
    case 'backref':
      return emptyCharSet();
    case 'group':
      if (atom.groupKind === 'lookahead' || atom.groupKind === 'lookbehind') {
        return emptyCharSet();
      }
      return firstCharSetDisjunction(atom.body);
  }
}

function firstCharSetSequence(seq: RegexSequence): CharSet {
  let cs = emptyCharSet();
  for (const term of seq) {
    if (term.quantifier !== null && term.quantifier.max === 0) {
      continue;
    }
    cs = unionCharSets(cs, firstCharSetAtom(term.atom));
    if (!canMatchEmptyTerm(term)) {
      break;
    }
  }
  return cs;
}

function firstCharSetDisjunction(disj: RegexDisjunction): CharSet {
  let cs = emptyCharSet();
  for (const alt of disj.alternatives) {
    cs = unionCharSets(cs, firstCharSetSequence(alt));
  }
  return cs;
}

function allCharSetAtom(atom: RegexAtom): CharSet {
  switch (atom.kind) {
    case 'literal': {
      const cs = emptyCharSet();
      addAsciiCode(cs, atom.code, true);
      return cs;
    }
    case 'shorthand':
      return shorthandCharSet(atom.code);
    case 'charclass':
      return charClassToCharSet(atom.negated, atom.body);
    case 'dot':
      return anyCharSet();
    case 'assertion':
    case 'backref':
      return emptyCharSet();
    case 'group':
      if (atom.groupKind === 'lookahead' || atom.groupKind === 'lookbehind') {
        return emptyCharSet();
      }
      return allCharSetDisjunction(atom.body);
  }
}

function allCharSetSequence(seq: RegexSequence): CharSet {
  let cs = emptyCharSet();
  for (const term of seq) {
    if (term.quantifier !== null && term.quantifier.max === 0) {
      continue;
    }
    cs = unionCharSets(cs, allCharSetAtom(term.atom));
  }
  return cs;
}

function allCharSetDisjunction(disj: RegexDisjunction): CharSet {
  let cs = emptyCharSet();
  for (const alt of disj.alternatives) {
    cs = unionCharSets(cs, allCharSetSequence(alt));
  }
  return cs;
}

interface LeadingChainEntry {
  charSet: CharSet;
  bridged: boolean;
}

interface TrailingChainEntry {
  charSet: CharSet;
  bridged: boolean;
  chainCount: number;
}

interface ChainCheckResult {
  leading: LeadingChainEntry[];
  trailing: TrailingChainEntry[];
}

function mergeLeadingEntries(entries: LeadingChainEntry[]): LeadingChainEntry[] {
  const byBridged = new Map<boolean, CharSet>();
  for (const e of entries) {
    const prev = byBridged.get(e.bridged);
    byBridged.set(e.bridged, prev ? unionCharSets(prev, e.charSet) : e.charSet);
  }
  const out: LeadingChainEntry[] = [];
  for (const [bridged, charSet] of byBridged.entries()) {
    out.push({ charSet, bridged });
  }
  return out;
}

function mergeTrailingEntries(entries: TrailingChainEntry[]): TrailingChainEntry[] {
  const map = new Map<string, TrailingChainEntry>();
  for (const e of entries) {
    const key = `${e.bridged ? 1 : 0}:${e.chainCount}`;
    const prev = map.get(key);
    if (prev) {
      prev.charSet = unionCharSets(prev.charSet, e.charSet);
    } else {
      map.set(key, { charSet: e.charSet, bridged: e.bridged, chainCount: e.chainCount });
    }
  }
  return Array.from(map.values());
}

function sequenceContainsAnyQuantifier(seq: RegexSequence): boolean {
  for (const term of seq) {
    if (term.quantifier !== null && !(term.quantifier.min === 1 && term.quantifier.max === 1)) {
      return true;
    }
    if (term.atom.kind === 'group' && disjunctionContainsAnyQuantifier(term.atom.body)) {
      return true;
    }
  }
  return false;
}

function disjunctionContainsAnyQuantifier(disj: RegexDisjunction): boolean {
  return disj.alternatives.some(sequenceContainsAnyQuantifier);
}

function analyzeAstSafety(ast: RegexDisjunction, position: number): void {
  function checkDisjunction(
    disj: RegexDisjunction,
    inRepeatingGroup: boolean,
    outerRepeatingFirst: CharSet | null,
  ): ChainCheckResult {
    if (inRepeatingGroup && disj.alternatives.length > 1) {
      const branchFirstSets: CharSet[] = [];
      for (const alt of disj.alternatives) {
        if (canMatchEmptySequence(alt) || sequenceContainsAnyQuantifier(alt)) {
          throw new DiscordQueryDslError(
            'Unsafe regex pattern (quantified alternation with quantifiers or empty matches is disallowed)',
            position,
            'UNSAFE_REGEX',
          );
        }
        branchFirstSets.push(firstCharSetSequence(alt));
      }
      for (let i = 0; i < branchFirstSets.length; i += 1) {
        for (let j = i + 1; j < branchFirstSets.length; j += 1) {
          if (charSetsOverlap(branchFirstSets[i], branchFirstSets[j])) {
            throw new DiscordQueryDslError(
              'Unsafe regex pattern (ambiguous quantified alternation is disallowed)',
              position,
              'UNSAFE_REGEX',
            );
          }
        }
      }
    }

    const allLeading: LeadingChainEntry[] = [];
    const allTrailing: TrailingChainEntry[] = [];

    for (const alt of disj.alternatives) {
      let activeTrailing: TrailingChainEntry[] = [];
      let prefixNonEmptyCharSet: CharSet | null = null;

      for (let idx = 0; idx < alt.length; idx += 1) {
        const term = alt[idx];

        if (term.atom.kind === 'backref') {
          throw new DiscordQueryDslError(
            'Unsafe regex pattern (backreferences are disallowed)',
            position,
            'UNSAFE_REGEX',
          );
        }

        if (inRepeatingGroup) {
          if (isRepeatingQuantifier(term.quantifier)) {
            throw new DiscordQueryDslError(
              'Unsafe regex pattern (nested quantifiers are disallowed)',
              position,
              'UNSAFE_REGEX',
            );
          }
          if (
            term.quantifier !== null &&
            term.quantifier.min === 0 &&
            term.atom.kind !== 'assertion'
          ) {
            const termFirst = firstCharSetAtom(term.atom);
            const rest = alt.slice(idx + 1);
            const restFirst = firstCharSetSequence(rest);
            if (
              charSetsOverlap(termFirst, restFirst) ||
              (canMatchEmptySequence(rest) &&
                outerRepeatingFirst !== null &&
                charSetsOverlap(termFirst, outerRepeatingFirst))
            ) {
              throw new DiscordQueryDslError(
                'Unsafe regex pattern (ambiguous optional quantifier inside repetition is disallowed)',
                position,
                'UNSAFE_REGEX',
              );
            }
          }
        }

        let termAll: CharSet;
        let termLead: LeadingChainEntry[] = [];
        let termTrail: TrailingChainEntry[] = [];

        if (term.atom.kind === 'group') {
          const termRepeats = isRepeatingQuantifier(term.quantifier);
          if (termRepeats && canMatchEmptyDisjunction(term.atom.body)) {
            throw new DiscordQueryDslError(
              'Unsafe regex pattern (repeating group that can match empty is disallowed)',
              position,
              'UNSAFE_REGEX',
            );
          }
          const nextInRepeating = inRepeatingGroup || termRepeats;
          const nextOuterFirst = inRepeatingGroup
            ? outerRepeatingFirst
            : termRepeats
              ? firstCharSetDisjunction(term.atom.body)
              : null;
          const bodyRes = checkDisjunction(term.atom.body, nextInRepeating, nextOuterFirst);

          if (term.atom.groupKind === 'lookahead' || term.atom.groupKind === 'lookbehind') {
            termAll = emptyCharSet();
          } else if (term.quantifier !== null && term.quantifier.max === 0) {
            termAll = emptyCharSet();
          } else if (termRepeats) {
            termAll = allCharSetDisjunction(term.atom.body);
            termLead = [{ charSet: termAll, bridged: false }];
            termTrail = [{ charSet: termAll, bridged: false, chainCount: 1 }];
          } else {
            termAll = allCharSetDisjunction(term.atom.body);
            termLead = bodyRes.leading;
            termTrail = bodyRes.trailing;
          }
        } else {
          if (term.quantifier !== null && term.quantifier.max === 0) {
            termAll = emptyCharSet();
          } else {
            termAll = allCharSetAtom(term.atom);
            if (isRepeatingQuantifier(term.quantifier)) {
              termLead = [{ charSet: termAll, bridged: false }];
              termTrail = [{ charSet: termAll, bridged: false, chainCount: 1 }];
            }
          }
        }

        let maxExtendedChain = 0;
        for (const prev of activeTrailing) {
          for (const lead of termLead) {
            if (charSetsOverlap(prev.charSet, lead.charSet)) {
              const isBridged = prev.bridged || lead.bridged;
              const nextCount = prev.chainCount + 1;
              if ((!isBridged && nextCount >= 2) || (isBridged && nextCount >= 3)) {
                throw new DiscordQueryDslError(
                  'Unsafe regex pattern (adjacent or chained overlapping quantifiers are disallowed)',
                  position,
                  'UNSAFE_REGEX',
                );
              }
              if (nextCount > maxExtendedChain) {
                maxExtendedChain = nextCount;
              }
            }
          }
        }

        for (const lead of termLead) {
          if (prefixNonEmptyCharSet === null) {
            allLeading.push(lead);
          } else if (charSetsOverlap(prefixNonEmptyCharSet, lead.charSet)) {
            allLeading.push({ charSet: lead.charSet, bridged: true });
          }
        }

        const nextTrailing: TrailingChainEntry[] = [];
        if (canMatchEmptyTerm(term)) {
          for (const prev of activeTrailing) {
            nextTrailing.push(prev);
          }
        } else {
          prefixNonEmptyCharSet = prefixNonEmptyCharSet
            ? unionCharSets(prefixNonEmptyCharSet, termAll)
            : termAll;
          for (const prev of activeTrailing) {
            if (charSetsOverlap(prev.charSet, termAll)) {
              nextTrailing.push({
                charSet: prev.charSet,
                bridged: true,
                chainCount: prev.chainCount,
              });
            }
          }
        }

        for (const t of termTrail) {
          nextTrailing.push({
            charSet: t.charSet,
            bridged: t.bridged,
            chainCount: Math.max(t.chainCount, maxExtendedChain),
          });
        }

        activeTrailing = mergeTrailingEntries(nextTrailing);
      }

      for (const entry of activeTrailing) {
        allTrailing.push(entry);
      }
    }

    return {
      leading: mergeLeadingEntries(allLeading),
      trailing: mergeTrailingEntries(allTrailing),
    };
  }

  checkDisjunction(ast, false, null);
}

/**
 * Checks a user-supplied regex pattern for excessive length or catastrophic backtracking hazards.
 */
export function validateSafeRegex(pattern: string, position = 0): RegExp {
  if (pattern.length === 0) {
    throw new DiscordQueryDslError('MATCHES regex pattern cannot be empty', position, 'INVALID_REGEX');
  }
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new DiscordQueryDslError(
      `MATCHES regex exceeds maximum length of ${MAX_REGEX_LENGTH} characters`,
      position,
      'UNSAFE_REGEX',
    );
  }

  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, 'i');
  } catch (err) {
    throw new DiscordQueryDslError(
      `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
      position,
      'INVALID_REGEX',
    );
  }

  const ast = parseRegexAst(pattern);
  analyzeAstSafety(ast, position);
  return compiled;
}

export function tokenizeDiscordQuery(input: string): DiscordToken[] {
  if (typeof input !== 'string') {
    throw new DiscordQueryDslError('Query must be a string', 0, 'INVALID_INPUT');
  }
  if (input.length > MAX_QUERY_LENGTH) {
    throw new DiscordQueryDslError(
      `Query exceeds maximum length of ${MAX_QUERY_LENGTH} characters`,
      MAX_QUERY_LENGTH,
      'QUERY_TOO_LONG',
    );
  }

  const tokens: DiscordToken[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Reject SQL comment / statement termination injection tokens outright outside quotes
    if (ch === ';') {
      throw new DiscordQueryDslError(
        'Semicolons and multi-statement queries are not permitted',
        i,
        'INJECTION_BLOCKED',
      );
    }
    if (ch === '-' && input[i + 1] === '-') {
      throw new DiscordQueryDslError(
        'SQL comments (--) are not permitted in filter queries',
        i,
        'INJECTION_BLOCKED',
      );
    }
    if (ch === '/' && input[i + 1] === '*') {
      throw new DiscordQueryDslError(
        'Block comments (/* */) are not permitted in filter queries',
        i,
        'INJECTION_BLOCKED',
      );
    }

    // Punctuation
    if (ch === '*') {
      tokens.push({ type: 'STAR', value: '*', raw: '*', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', raw: '(', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', raw: ')', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',', raw: ',', start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'COLON', value: ':', raw: ':', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Two-char & one-char comparison operators
    const two = input.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '!=' || two === '<>') {
      const normalizedOp = two === '<>' ? '!=' : two;
      tokens.push({ type: 'OPERATOR', value: normalizedOp, raw: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (ch === '=' || ch === '>' || ch === '<') {
      tokens.push({ type: 'OPERATOR', value: ch, raw: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // Quoted strings ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let val = '';
      let closed = false;
      while (i < len) {
        const cur = input[i];
        if (cur === '\\' && i + 1 < len) {
          const next = input[i + 1];
          if (next === 'n') val += '\n';
          else if (next === 't') val += '\t';
          else if (next === 'r') val += '\r';
          else if (next === '\\' || next === quote) val += next;
          else val += `\\${next}`;
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (quote === "'" && input[i + 1] === "'") {
            // SQL-style escaped single quote
            val += "'";
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        val += cur;
        i += 1;
      }
      if (!closed) {
        throw new DiscordQueryDslError('Unterminated string literal', start, 'UNTERMINATED_STRING');
      }
      tokens.push({
        type: 'STRING',
        value: val,
        raw: input.slice(start, i),
        start,
        end: i,
      });
      continue;
    }

    // ISO date/timestamp bare literal (e.g. 2026-03-01 or 2026-03-01T12:30:00Z)
    const isoMatch = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/i.exec(
      input.slice(i),
    );
    if (isoMatch) {
      const raw = isoMatch[0];
      tokens.push({
        type: 'STRING',
        value: raw,
        raw,
        start: i,
        end: i + raw.length,
      });
      i += raw.length;
      continue;
    }

    // Numbers (integers or floats) — note Discord snowflakes are 17-20 digit integers; preserve precision as STRING if > 15 digits
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9]/.test(input[i])) i += 1;
      if (input[i] === '.' && /[0-9]/.test(input[i + 1] ?? '')) {
        i += 1;
        while (i < len && /[0-9]/.test(input[i])) i += 1;
      }
      const raw = input.slice(start, i);
      if (raw.length >= 16 && !raw.includes('.')) {
        // Discord snowflake ID — keep exact digits as string token
        tokens.push({ type: 'IDENT', value: raw, raw, start, end: i });
      } else {
        tokens.push({ type: 'NUMBER', value: raw, raw, start, end: i });
      }
      continue;
    }

    // Identifiers / keywords / #channel / @user
    if (/[A-Za-z_#@]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_.\-#@]/.test(input[i])) {
        i += 1;
      }
      const raw = input.slice(start, i);
      const upper = raw.toUpperCase();
      if (FORBIDDEN_SQL_KEYWORDS.has(upper)) {
        throw new DiscordQueryDslError(
          `Forbidden SQL keyword '${raw}' is not allowed in filter queries`,
          start,
          'INJECTION_BLOCKED',
        );
      }
      if (KEYWORDS.has(upper)) {
        tokens.push({ type: 'KEYWORD', value: upper, raw, start, end: i });
      } else {
        tokens.push({ type: 'IDENT', value: raw, raw, start, end: i });
      }
      continue;
    }

    throw new DiscordQueryDslError(`Unexpected character '${ch}'`, i, 'UNEXPECTED_CHAR');
  }

  tokens.push({ type: 'EOF', value: '', raw: '', start: len, end: len });
  return tokens;
}

class Parser {
  private readonly tokens: DiscordToken[];
  private pos = 0;

  constructor(tokens: DiscordToken[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): DiscordToken {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private advance(): DiscordToken {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) {
      this.pos += 1;
    }
    return tok;
  }

  private matchKeyword(kw: string): boolean {
    const tok = this.peek();
    if (tok.type === 'KEYWORD' && tok.value === kw) {
      this.advance();
      return true;
    }
    return false;
  }

  private expectKeyword(kw: string): DiscordToken {
    const tok = this.peek();
    if (tok.type === 'KEYWORD' && tok.value === kw) {
      return this.advance();
    }
    throw new DiscordQueryDslError(
      `Expected keyword '${kw}', got '${tok.raw || 'end of query'}'`,
      tok.start,
    );
  }

  parseQuery(): DiscordQueryAst {
    let from: DiscordFromScope[] = [{ kind: 'all', value: '*' }];
    let where: DiscordExpr | null = null;
    let orderBy: DiscordOrderByClause | null = null;
    let limit: number | null = null;

    if (this.peek().type === 'EOF') {
      return { from, where, orderBy, limit };
    }

    if (this.matchKeyword('FROM')) {
      from = this.parseFromList();
    }

    if (this.matchKeyword('WHERE')) {
      where = this.parseOr(0);
    } else if (
      this.peek().type !== 'EOF' &&
      !(this.peek().type === 'KEYWORD' && (this.peek().value === 'ORDER' || this.peek().value === 'LIMIT'))
    ) {
      // Allow bare filter expression without leading WHERE when no FROM clause was given
      if (from.length === 1 && from[0].kind === 'all' && this.pos === 0) {
        where = this.parseOr(0);
      } else {
        const tok = this.peek();
        throw new DiscordQueryDslError(
          `Expected WHERE, ORDER BY, LIMIT, or end of query, got '${tok.raw}'`,
          tok.start,
        );
      }
    }

    if (this.matchKeyword('ORDER')) {
      this.expectKeyword('BY');
      const fieldTok = this.advance();
      const fieldName = fieldTok.value.toLowerCase();
      if (fieldName !== 'timestamp' && fieldName !== 'date') {
        throw new DiscordQueryDslError(
          `ORDER BY only supports 'timestamp', got '${fieldTok.raw || 'end of query'}'`,
          fieldTok.start,
        );
      }
      let direction: 'ASC' | 'DESC' = 'DESC';
      if (this.matchKeyword('ASC')) {
        direction = 'ASC';
      } else if (this.matchKeyword('DESC')) {
        direction = 'DESC';
      }
      orderBy = { field: 'timestamp', direction };
    }

    if (this.matchKeyword('LIMIT')) {
      const limTok = this.peek();
      if (limTok.type !== 'NUMBER' || !/^\d+$/.test(limTok.value)) {
        throw new DiscordQueryDslError(
          `LIMIT requires a positive integer, got '${limTok.raw || 'end of query'}'`,
          limTok.start,
        );
      }
      this.advance();
      const n = Number(limTok.value);
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
        throw new DiscordQueryDslError(
          `LIMIT must be an integer between 1 and ${MAX_LIMIT}`,
          limTok.start,
        );
      }
      limit = n;
    }

    if (this.peek().type !== 'EOF') {
      const tok = this.peek();
      throw new DiscordQueryDslError(`Unexpected token '${tok.raw}'`, tok.start);
    }

    return { from, where, orderBy, limit };
  }

  private parseFromList(): DiscordFromScope[] {
    const scopes: DiscordFromScope[] = [];
    scopes.push(this.parseFromScope());
    while (this.peek().type === 'COMMA') {
      this.advance();
      scopes.push(this.parseFromScope());
    }
    return scopes;
  }

  private parseFromScope(): DiscordFromScope {
    const tok = this.peek();
    if (tok.type === 'STAR') {
      this.advance();
      return { kind: 'all', value: '*' };
    }

    if (tok.type === 'IDENT' && this.peek(1).type === 'COLON') {
      const prefix = tok.value.toLowerCase();
      if (
        prefix !== 'guild' &&
        prefix !== 'server' &&
        prefix !== 'channel' &&
        prefix !== 'thread' &&
        prefix !== 'dm'
      ) {
        throw new DiscordQueryDslError(
          `Unknown FROM scope prefix '${tok.raw}'. Use guild:, channel:, thread:, or dm:`,
          tok.start,
        );
      }
      this.advance(); // prefix
      this.advance(); // ':'
      const valTok = this.peek();
      if (
        valTok.type !== 'STRING' &&
        valTok.type !== 'IDENT' &&
        valTok.type !== 'NUMBER' &&
        valTok.type !== 'STAR'
      ) {
        throw new DiscordQueryDslError(
          `Expected scope value after '${prefix}:'`,
          valTok.start,
        );
      }
      this.advance();
      const normalizedKind: DiscordFromScopeKind =
        prefix === 'server' ? 'guild' : (prefix as DiscordFromScopeKind);
      return {
        kind: normalizedKind,
        value: valTok.value.replace(/^#/, ''),
      };
    }

    if (tok.type === 'IDENT') {
      this.advance();
      if (tok.value.toLowerCase() === 'dms' || tok.value.toLowerCase() === 'dm') {
        return { kind: 'dm', value: '*' };
      }
      if (tok.value.startsWith('#')) {
        return { kind: 'channel', value: tok.value.slice(1) };
      }
      return { kind: 'any', value: tok.value };
    }

    if (tok.type === 'STRING') {
      this.advance();
      if (tok.value.startsWith('#')) {
        return { kind: 'channel', value: tok.value.slice(1) };
      }
      return { kind: 'any', value: tok.value };
    }

    throw new DiscordQueryDslError(
      `Expected FROM scope (*, #channel, guild:..., channel:..., thread:..., dm:...), got '${tok.raw || 'end of query'}'`,
      tok.start,
    );
  }

  private parseOr(depth: number): DiscordExpr {
    if (depth > MAX_AST_DEPTH) {
      throw new DiscordQueryDslError('Filter expression nesting exceeds maximum depth', this.peek().start);
    }
    let left = this.parseAnd(depth + 1);
    while (this.matchKeyword('OR')) {
      const right = this.parseAnd(depth + 1);
      left = { type: 'logical', operator: 'OR', left, right };
    }
    return left;
  }

  private parseAnd(depth: number): DiscordExpr {
    if (depth > MAX_AST_DEPTH) {
      throw new DiscordQueryDslError('Filter expression nesting exceeds maximum depth', this.peek().start);
    }
    let left = this.parseNot(depth + 1);
    while (this.matchKeyword('AND')) {
      const right = this.parseNot(depth + 1);
      left = { type: 'logical', operator: 'AND', left, right };
    }
    return left;
  }

  private parseNot(depth: number): DiscordExpr {
    if (depth > MAX_AST_DEPTH) {
      throw new DiscordQueryDslError('Filter expression nesting exceeds maximum depth', this.peek().start);
    }
    if (this.matchKeyword('NOT')) {
      return { type: 'not', expr: this.parseNot(depth + 1) };
    }
    return this.parsePrimary(depth + 1);
  }

  private parsePrimary(depth: number): DiscordExpr {
    if (this.peek().type === 'LPAREN') {
      const open = this.advance();
      const inner = this.parseOr(depth + 1);
      if (this.peek().type !== 'RPAREN') {
        throw new DiscordQueryDslError(
          `Expected ')' to close '(' at position ${open.start}`,
          this.peek().start,
        );
      }
      this.advance();
      return inner;
    }

    return this.parseCondition();
  }

  private parseCondition(): DiscordExpr {
    const fieldTok = this.peek();
    if (fieldTok.type !== 'IDENT') {
      throw new DiscordQueryDslError(
        `Expected filter field name, got '${fieldTok.raw || 'end of query'}'`,
        fieldTok.start,
      );
    }
    const fieldLower = fieldTok.value.toLowerCase();
    if (!FIELD_SET.has(fieldLower)) {
      throw new DiscordQueryDslError(
        `Unknown filter field '${fieldTok.raw}'. Supported fields: ${DISCORD_FILTER_FIELDS.join(', ')}`,
        fieldTok.start,
        'UNKNOWN_FIELD',
      );
    }
    const field = fieldLower as DiscordFilterField;
    this.advance();

    // Shorthand colon syntax: has:attachment, is:bot, author:alice
    if (this.peek().type === 'COLON') {
      this.advance();
      const valTok = this.parseValueForField(field, '=');
      return {
        type: 'comparison',
        field,
        operator: '=',
        value: valTok,
      };
    }

    // BETWEEN clause for date/timestamp
    if (this.matchKeyword('BETWEEN')) {
      if (field !== 'date' && field !== 'timestamp') {
        throw new DiscordQueryDslError(
          `BETWEEN is only supported on 'date' or 'timestamp' fields`,
          fieldTok.start,
        );
      }
      const low = this.parseTemporalValue();
      this.expectKeyword('AND');
      const high = this.parseTemporalValue();
      return {
        type: 'between',
        field,
        low,
        high,
      };
    }

    // Standard operators (=, !=, >, >=, <, <=, CONTAINS, MATCHES)
    const opTok = this.peek();
    let operator: DiscordComparisonOperator;
    if (opTok.type === 'OPERATOR') {
      operator = opTok.value as DiscordComparisonOperator;
      this.advance();
    } else if (opTok.type === 'KEYWORD' && (opTok.value === 'CONTAINS' || opTok.value === 'MATCHES')) {
      operator = opTok.value;
      this.advance();
    } else {
      throw new DiscordQueryDslError(
        `Expected operator after field '${field}', got '${opTok.raw || 'end of query'}'`,
        opTok.start,
      );
    }

    const allowedOps = OPERATORS_BY_FIELD[field];
    if (!allowedOps.includes(operator)) {
      throw new DiscordQueryDslError(
        `Operator '${operator}' is not supported for field '${field}'. Allowed: ${allowedOps.join(', ')}`,
        opTok.start,
        'INVALID_OPERATOR',
      );
    }

    const val = this.parseValueForField(field, operator);
    return {
      type: 'comparison',
      field,
      operator,
      value: val,
    };
  }

  private parseTemporalValue(): string | number {
    const tok = this.peek();
    if (tok.type === 'STRING') {
      this.advance();
      if (parseTemporalBounds(tok.value) === null) {
        throw new DiscordQueryDslError(
          `Invalid date/timestamp value '${tok.value}'`,
          tok.start,
          'INVALID_DATE',
        );
      }
      return tok.value;
    }
    if (tok.type === 'NUMBER') {
      this.advance();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new DiscordQueryDslError(`Invalid numeric timestamp '${tok.raw}'`, tok.start);
      }
      return num;
    }
    throw new DiscordQueryDslError(
      `Expected ISO date string or timestamp number, got '${tok.raw || 'end of query'}'`,
      tok.start,
    );
  }

  private parseValueForField(
    field: DiscordFilterField,
    operator: DiscordComparisonOperator,
  ): string | number | boolean {
    const tok = this.peek();

    if (field === 'date' || field === 'timestamp') {
      return this.parseTemporalValue();
    }

    if (field === 'reactions') {
      if (tok.type !== 'NUMBER' || !/^\d+$/.test(tok.value)) {
        throw new DiscordQueryDslError(
          `Field 'reactions' requires a non-negative integer, got '${tok.raw || 'end of query'}'`,
          tok.start,
        );
      }
      this.advance();
      return Number(tok.value);
    }

    if (field === 'has') {
      if (tok.type !== 'STRING' && tok.type !== 'IDENT') {
        throw new DiscordQueryDslError(
          `Field 'has' expects one of: ${DISCORD_HAS_VALUES.join(', ')}`,
          tok.start,
        );
      }
      this.advance();
      const norm = tok.value.toLowerCase();
      if (!HAS_VALUE_SET.has(norm)) {
        throw new DiscordQueryDslError(
          `Invalid value '${tok.value}' for 'has'. Supported: ${DISCORD_HAS_VALUES.join(', ')}`,
          tok.start,
          'INVALID_VALUE',
        );
      }
      return norm;
    }

    if (field === 'is') {
      if (tok.type !== 'STRING' && tok.type !== 'IDENT') {
        throw new DiscordQueryDslError(
          `Field 'is' expects one of: ${DISCORD_IS_VALUES.join(', ')}`,
          tok.start,
        );
      }
      this.advance();
      const norm = tok.value.toLowerCase();
      if (!IS_VALUE_SET.has(norm)) {
        throw new DiscordQueryDslError(
          `Invalid value '${tok.value}' for 'is'. Supported: ${DISCORD_IS_VALUES.join(', ')}`,
          tok.start,
          'INVALID_VALUE',
        );
      }
      return norm;
    }

    if (tok.type === 'STRING' || tok.type === 'IDENT' || tok.type === 'NUMBER') {
      this.advance();
      const strVal = tok.value;
      if (operator === 'MATCHES') {
        validateSafeRegex(strVal, tok.start);
      }
      return strVal;
    }

    throw new DiscordQueryDslError(
      `Expected value for field '${field}', got '${tok.raw || 'end of query'}'`,
      tok.start,
    );
  }
}

export function parseDiscordQuery(query: string): DiscordQueryAst {
  const tokens = tokenizeDiscordQuery(query);
  const parser = new Parser(tokens);
  return parser.parseQuery();
}

export function tryParseDiscordQuery(
  query: string,
): { ok: true; ast: DiscordQueryAst } | { ok: false; error: string; position: number; code: string } {
  try {
    return { ok: true, ast: parseDiscordQuery(query) };
  } catch (err) {
    if (err instanceof DiscordQueryDslError) {
      return { ok: false, error: err.message, position: err.position, code: err.code };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      position: 0,
      code: 'DSL_ERROR',
    };
  }
}

interface TemporalBounds {
  startMs: number;
  endMs: number;
}

function parseTemporalBounds(value: string | number): TemporalBounds | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Heuristic: < 1e12 treated as epoch seconds, otherwise epoch ms
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    return { startMs: ms, endMs: ms };
  }
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Date-only YYYY-MM-DD covers the entire UTC day [00:00:00.000, 23:59:59.999]
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const startMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
    const check = new Date(startMs);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    const endMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999);
    return { startMs, endMs };
  }

  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return { startMs: parsed, endMs: parsed };
}

function normalizeMsgTimestampMs(msg: DiscordNormalizedMessage): number {
  if (typeof msg.timestampMs === 'number' && Number.isFinite(msg.timestampMs)) {
    return msg.timestampMs;
  }
  if (msg.timestamp) {
    const parsed = Date.parse(msg.timestamp);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function matchStringOp(
  candidates: Array<string | null | undefined>,
  operator: DiscordComparisonOperator,
  target: string,
): boolean {
  const nonEmpty = candidates.filter((c): c is string => typeof c === 'string' && c.length > 0);
  if (operator === '=') {
    const needle = target.toLowerCase();
    return nonEmpty.some((c) => c.toLowerCase() === needle);
  }
  if (operator === '!=') {
    const needle = target.toLowerCase();
    return !nonEmpty.some((c) => c.toLowerCase() === needle);
  }
  if (operator === 'CONTAINS') {
    const needle = target.toLowerCase();
    return nonEmpty.some((c) => c.toLowerCase().includes(needle));
  }
  if (operator === 'MATCHES') {
    const re = validateSafeRegex(target);
    return nonEmpty.some((c) => re.test(c));
  }
  return false;
}

function matchesFromScopes(scopes: DiscordFromScope[], msg: DiscordNormalizedMessage): boolean {
  if (scopes.length === 0 || scopes.some((s) => s.kind === 'all')) {
    return true;
  }

  for (const scope of scopes) {
    const target = scope.value.toLowerCase();
    if (scope.kind === 'guild') {
      if (
        (msg.guildId && msg.guildId.toLowerCase() === target) ||
        (msg.guildName && msg.guildName.toLowerCase() === target)
      ) {
        return true;
      }
    } else if (scope.kind === 'channel') {
      const cleanChannel = (msg.channelName ?? '').replace(/^#/, '').toLowerCase();
      if (msg.channelId.toLowerCase() === target || (cleanChannel && cleanChannel === target)) {
        return true;
      }
    } else if (scope.kind === 'thread') {
      if (
        (msg.threadId && msg.threadId.toLowerCase() === target) ||
        (msg.threadName && msg.threadName.toLowerCase() === target)
      ) {
        return true;
      }
    } else if (scope.kind === 'dm') {
      const isDm = Boolean(msg.isDm || !msg.guildId);
      if (!isDm) continue;
      if (target === '*') return true;
      if (
        msg.channelId.toLowerCase() === target ||
        (msg.channelName && msg.channelName.toLowerCase() === target) ||
        msg.authorUsername.toLowerCase() === target ||
        (msg.authorDisplayName && msg.authorDisplayName.toLowerCase() === target)
      ) {
        return true;
      }
    } else if (scope.kind === 'any') {
      const cleanChannel = (msg.channelName ?? '').replace(/^#/, '').toLowerCase();
      if (
        (msg.guildId && msg.guildId.toLowerCase() === target) ||
        (msg.guildName && msg.guildName.toLowerCase() === target) ||
        msg.channelId.toLowerCase() === target ||
        (cleanChannel && cleanChannel === target) ||
        (msg.threadId && msg.threadId.toLowerCase() === target) ||
        (msg.threadName && msg.threadName.toLowerCase() === target)
      ) {
        return true;
      }
    }
  }
  return false;
}

function evaluateHas(msg: DiscordNormalizedMessage, feature: string): boolean {
  switch (feature) {
    case 'attachment':
      return (msg.attachments?.length ?? 0) > 0;
    case 'link':
      return URL_REGEX.test(msg.content || '') || (msg.embeds?.some((e) => Boolean(e.url)) ?? false);
    case 'embed':
      return (msg.embeds?.length ?? 0) > 0;
    case 'reaction':
      return (msg.reactions?.reduce((sum, r) => sum + Math.max(0, r.count || 0), 0) ?? 0) > 0;
    case 'reply':
      return Boolean(msg.replyToMessageId);
    case 'pin':
      return Boolean(msg.pinned);
    default:
      return false;
  }
}

function evaluateIs(msg: DiscordNormalizedMessage, trait: string): boolean {
  switch (trait) {
    case 'bot':
      return Boolean(msg.authorIsBot);
    case 'pinned':
      return Boolean(msg.pinned);
    case 'thread_starter':
      return Boolean(msg.isThreadStarter);
    default:
      return false;
  }
}

function evaluateExpr(expr: DiscordExpr, msg: DiscordNormalizedMessage): boolean {
  if (expr.type === 'logical') {
    if (expr.operator === 'AND') {
      return evaluateExpr(expr.left, msg) && evaluateExpr(expr.right, msg);
    }
    return evaluateExpr(expr.left, msg) || evaluateExpr(expr.right, msg);
  }
  if (expr.type === 'not') {
    return !evaluateExpr(expr.expr, msg);
  }
  if (expr.type === 'between') {
    const ts = normalizeMsgTimestampMs(msg);
    const low = parseTemporalBounds(expr.low);
    const high = parseTemporalBounds(expr.high);
    if (!low || !high) return false;
    return ts >= low.startMs && ts <= high.endMs;
  }

  // Comparison expression
  const { field, operator, value } = expr;
  switch (field) {
    case 'author': {
      const target = String(value).replace(/^@/, '');
      return matchStringOp(
        [msg.authorUsername, msg.authorDisplayName, msg.authorNickname, msg.authorId],
        operator,
        target,
      );
    }
    case 'author_id': {
      return matchStringOp([msg.authorId], operator, String(value));
    }
    case 'channel': {
      const target = String(value).replace(/^#/, '');
      return matchStringOp(
        [msg.channelName?.replace(/^#/, ''), msg.channelId],
        operator,
        target,
      );
    }
    case 'guild': {
      return matchStringOp([msg.guildName, msg.guildId], operator, String(value));
    }
    case 'thread': {
      return matchStringOp([msg.threadName, msg.threadId], operator, String(value));
    }
    case 'content': {
      return matchStringOp([msg.content ?? ''], operator, String(value));
    }
    case 'mentions': {
      const target = String(value).replace(/^@/, '');
      const mentionStrings: string[] = [];
      for (const m of msg.mentions ?? []) {
        if (m.id) mentionStrings.push(m.id);
        if (m.username) mentionStrings.push(m.username);
        if (m.displayName) mentionStrings.push(m.displayName);
      }
      // Also detect literal @handle mentions in content
      const atMatches = (msg.content || '').match(/@([A-Za-z0-9_.-]+)/g);
      if (atMatches) {
        for (const m of atMatches) mentionStrings.push(m.slice(1));
      }
      return matchStringOp(mentionStrings, operator, target);
    }
    case 'has': {
      const present = evaluateHas(msg, String(value).toLowerCase());
      return operator === '=' ? present : !present;
    }
    case 'is': {
      const present = evaluateIs(msg, String(value).toLowerCase());
      return operator === '=' ? present : !present;
    }
    case 'reactions': {
      const total =
        msg.reactions?.reduce((sum, r) => sum + Math.max(0, Number(r.count) || 0), 0) ?? 0;
      const target = Number(value);
      switch (operator) {
        case '=':
          return total === target;
        case '!=':
          return total !== target;
        case '>':
          return total > target;
        case '>=':
          return total >= target;
        case '<':
          return total < target;
        case '<=':
          return total <= target;
        default:
          return false;
      }
    }
    case 'date':
    case 'timestamp': {
      const ts = normalizeMsgTimestampMs(msg);
      const bounds = parseTemporalBounds(value as string | number);
      if (!bounds) return false;
      switch (operator) {
        case '=':
          return ts >= bounds.startMs && ts <= bounds.endMs;
        case '!=':
          return ts < bounds.startMs || ts > bounds.endMs;
        case '>=':
          return ts >= bounds.startMs;
        case '<=':
          return ts <= bounds.endMs;
        case '>':
          return ts > bounds.endMs;
        case '<':
          return ts < bounds.startMs;
        default:
          return false;
      }
    }
    default:
      return false;
  }
}

export function matchesDiscordMessage(
  astOrQuery: DiscordQueryAst | string,
  msg: DiscordNormalizedMessage,
): boolean {
  const ast = typeof astOrQuery === 'string' ? parseDiscordQuery(astOrQuery) : astOrQuery;
  if (!matchesFromScopes(ast.from, msg)) {
    return false;
  }
  if (!ast.where) {
    return true;
  }
  return evaluateExpr(ast.where, msg);
}

export function evaluateDiscordQuery(
  astOrQuery: DiscordQueryAst | string,
  messages: readonly DiscordNormalizedMessage[],
): DiscordNormalizedMessage[] {
  const ast = typeof astOrQuery === 'string' ? parseDiscordQuery(astOrQuery) : astOrQuery;
  let filtered = messages.filter((msg) => matchesDiscordMessage(ast, msg));
  if (ast.orderBy) {
    const dir = ast.orderBy.direction === 'ASC' ? 1 : -1;
    filtered = [...filtered].sort(
      (a, b) => (normalizeMsgTimestampMs(a) - normalizeMsgTimestampMs(b)) * dir,
    );
  }
  if (ast.limit !== null) {
    filtered = filtered.slice(0, ast.limit);
  }
  return filtered;
}

function quoteString(val: string): string {
  const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `'${escaped}'`;
}

function formatScope(scope: DiscordFromScope): string {
  if (scope.kind === 'all') return '*';
  const safeIdent = /^[A-Za-z0-9_.-]+$/.test(scope.value);
  const formattedVal = safeIdent ? scope.value : quoteString(scope.value);
  if (scope.kind === 'dm' && scope.value === '*') return 'dm:*';
  if (scope.kind === 'any') return formattedVal;
  return `${scope.kind}:${formattedVal}`;
}

function formatExpr(expr: DiscordExpr, parentPrec = 0): string {
  if (expr.type === 'comparison') {
    const valStr =
      typeof expr.value === 'number'
        ? String(expr.value)
        : quoteString(String(expr.value));
    return `${expr.field} ${expr.operator} ${valStr}`;
  }
  if (expr.type === 'between') {
    const lowStr = typeof expr.low === 'number' ? String(expr.low) : quoteString(expr.low);
    const highStr = typeof expr.high === 'number' ? String(expr.high) : quoteString(expr.high);
    return `${expr.field} BETWEEN ${lowStr} AND ${highStr}`;
  }
  if (expr.type === 'not') {
    const inner = formatExpr(expr.expr, 3);
    const wrapped = expr.expr.type === 'logical' ? `(${inner})` : inner;
    return `NOT ${wrapped}`;
  }
  // logical
  const prec = expr.operator === 'AND' ? 2 : 1;
  const leftStr = formatExpr(expr.left, prec);
  const rightStr = formatExpr(expr.right, prec);
  const combined = `${leftStr} ${expr.operator} ${rightStr}`;
  return prec < parentPrec ? `(${combined})` : combined;
}

export function formatDiscordQuery(ast: DiscordQueryAst): string {
  const parts: string[] = [];
  const scopes = ast.from.length > 0 ? ast.from : [{ kind: 'all' as const, value: '*' }];
  parts.push(`FROM ${scopes.map(formatScope).join(', ')}`);
  if (ast.where) {
    parts.push(`WHERE ${formatExpr(ast.where, 0)}`);
  }
  if (ast.orderBy) {
    parts.push(`ORDER BY ${ast.orderBy.field} ${ast.orderBy.direction}`);
  }
  if (ast.limit !== null) {
    parts.push(`LIMIT ${ast.limit}`);
  }
  return parts.join(' ');
}

// ==================== Bidirectional GUI Rule Tree <-> AST ====================

let guiIdCounter = 0;
function nextGuiId(prefix: string): string {
  guiIdCounter += 1;
  return `${prefix}_${guiIdCounter}`;
}

function exprToGuiNode(expr: DiscordExpr): DiscordGuiRuleCondition | DiscordGuiRuleGroup {
  if (expr.type === 'comparison') {
    return {
      id: nextGuiId('cond'),
      kind: 'condition',
      field: expr.field,
      operator: expr.operator,
      value: String(expr.value),
    };
  }
  if (expr.type === 'between') {
    return {
      id: nextGuiId('cond'),
      kind: 'condition',
      field: expr.field,
      operator: 'BETWEEN',
      value: String(expr.low),
      valueTo: String(expr.high),
    };
  }
  if (expr.type === 'not') {
    const inner = exprToGuiNode(expr.expr);
    return { ...inner, negated: !inner.negated };
  }
  // Flatten consecutive same-operator logical expressions into a single GUI group
  const items: Array<DiscordGuiRuleCondition | DiscordGuiRuleGroup> = [];
  const collect = (node: DiscordExpr, op: 'AND' | 'OR') => {
    if (node.type === 'logical' && node.operator === op) {
      collect(node.left, op);
      collect(node.right, op);
    } else {
      items.push(exprToGuiNode(node));
    }
  };
  collect(expr, expr.operator);
  return {
    id: nextGuiId('grp'),
    kind: 'group',
    combinator: expr.operator,
    items,
  };
}

export function astToGuiFilter(ast: DiscordQueryAst): DiscordGuiFilterState {
  guiIdCounter = 0;
  let rootGroup: DiscordGuiRuleGroup;
  if (!ast.where) {
    rootGroup = {
      id: nextGuiId('grp'),
      kind: 'group',
      combinator: 'AND',
      items: [],
    };
  } else {
    const rootNode = exprToGuiNode(ast.where);
    if (rootNode.kind === 'group') {
      rootGroup = rootNode;
    } else {
      rootGroup = {
        id: nextGuiId('grp'),
        kind: 'group',
        combinator: 'AND',
        items: [rootNode],
      };
    }
  }
  return {
    scopes: ast.from.length > 0 ? ast.from.map((s) => ({ ...s })) : [{ kind: 'all', value: '*' }],
    rootGroup,
    orderBy: ast.orderBy ? { ...ast.orderBy } : null,
    limit: ast.limit,
  };
}

function guiConditionToExpr(cond: DiscordGuiRuleCondition): DiscordExpr | null {
  const trimmedVal = cond.value.trim();
  if (!trimmedVal) return null;

  let baseExpr: DiscordExpr;
  if (cond.operator === 'BETWEEN') {
    if (cond.field !== 'date' && cond.field !== 'timestamp') {
      throw new DiscordQueryDslError('BETWEEN is only valid for date or timestamp');
    }
    const trimmedTo = (cond.valueTo ?? '').trim();
    if (!trimmedTo) return null;
    baseExpr = {
      type: 'between',
      field: cond.field,
      low: /^\d+$/.test(trimmedVal) ? Number(trimmedVal) : trimmedVal,
      high: /^\d+$/.test(trimmedTo) ? Number(trimmedTo) : trimmedTo,
    };
  } else {
    const val: string | number =
      cond.field === 'reactions' ? Number(trimmedVal) || 0 : trimmedVal;
    baseExpr = {
      type: 'comparison',
      field: cond.field,
      operator: cond.operator,
      value: val,
    };
  }

  return cond.negated ? { type: 'not', expr: baseExpr } : baseExpr;
}

function guiGroupToExpr(group: DiscordGuiRuleGroup): DiscordExpr | null {
  const childExprs: DiscordExpr[] = [];
  for (const item of group.items) {
    const expr = item.kind === 'group' ? guiGroupToExpr(item) : guiConditionToExpr(item);
    if (expr) childExprs.push(expr);
  }
  if (childExprs.length === 0) return null;
  let combined = childExprs[0];
  for (let i = 1; i < childExprs.length; i += 1) {
    combined = {
      type: 'logical',
      operator: group.combinator,
      left: combined,
      right: childExprs[i],
    };
  }
  return group.negated ? { type: 'not', expr: combined } : combined;
}

export function guiFilterToAst(gui: DiscordGuiFilterState): DiscordQueryAst {
  const scopes: DiscordFromScope[] =
    gui.scopes.length > 0 ? gui.scopes.map((s) => ({ ...s })) : [{ kind: 'all', value: '*' }];
  return {
    from: scopes,
    where: guiGroupToExpr(gui.rootGroup),
    orderBy: gui.orderBy ? { ...gui.orderBy } : null,
    limit: gui.limit !== null && gui.limit > 0 ? Math.min(MAX_LIMIT, Math.floor(gui.limit)) : null,
  };
}

export function guiFilterToQuery(gui: DiscordGuiFilterState): string {
  return formatDiscordQuery(guiFilterToAst(gui));
}

export function queryToGuiFilter(
  query: string,
):
  | { ok: true; gui: DiscordGuiFilterState; ast: DiscordQueryAst }
  | { ok: false; error: string; position: number; code: string } {
  const res = tryParseDiscordQuery(query);
  if (!res.ok) {
    return { ok: false, error: res.error, position: res.position, code: res.code };
  }
  return {
    ok: true,
    ast: res.ast,
    gui: astToGuiFilter(res.ast),
  };
}

// ==================== Cursor-Aware Autocomplete Engine ====================

interface RawScanToken {
  text: string;
  upper: string;
  start: number;
  end: number;
  isString: boolean;
}

function scanPartialTokens(prefix: string): RawScanToken[] {
  const out: RawScanToken[] = [];
  let i = 0;
  const len = prefix.length;
  while (i < len) {
    if (/\s/.test(prefix[i])) {
      i += 1;
      continue;
    }
    const ch = prefix[i];
    if (ch === "'" || ch === '"') {
      const start = i;
      const q = ch;
      i += 1;
      while (i < len) {
        if (prefix[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (prefix[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      const text = prefix.slice(start, i);
      out.push({ text, upper: text.toUpperCase(), start, end: i, isString: true });
      continue;
    }
    const two = prefix.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '!=' || two === '<>') {
      out.push({ text: two, upper: two, start: i, end: i + 2, isString: false });
      i += 2;
      continue;
    }
    if ('(),*:=><'.includes(ch)) {
      out.push({ text: ch, upper: ch, start: i, end: i + 1, isString: false });
      i += 1;
      continue;
    }
    const start = i;
    while (i < len && !/[\s(),*:=><'"]/.test(prefix[i])) {
      i += 1;
    }
    const text = prefix.slice(start, i);
    out.push({ text, upper: text.toUpperCase(), start, end: i, isString: false });
  }
  return out;
}

function formatDateIsoOffset(daysDelta: number): string {
  const d = new Date(Date.now() + daysDelta * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function filterCompletions(
  items: DiscordCompletionItem[],
  typedPrefix: string,
): DiscordCompletionItem[] {
  const needle = typedPrefix.replace(/^['"]/, '').toLowerCase();
  if (!needle) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      item.insertText.toLowerCase().includes(needle),
  );
}

function buildScopeSuggestions(catalog?: DiscordAutocompleteCatalog): DiscordCompletionItem[] {
  const items: DiscordCompletionItem[] = [
    { label: '*', insertText: '*', kind: 'scope', detail: 'All servers, channels & DMs' },
    { label: 'guild:', insertText: 'guild:', kind: 'scope', detail: 'Filter by server' },
    { label: 'channel:', insertText: 'channel:', kind: 'scope', detail: 'Filter by channel' },
    { label: 'thread:', insertText: 'thread:', kind: 'scope', detail: 'Filter by thread' },
    { label: 'dm:*', insertText: 'dm:*', kind: 'scope', detail: 'All Direct Messages' },
  ];
  for (const g of catalog?.guilds ?? []) {
    const insert = /^[A-Za-z0-9_.-]+$/.test(g.name) ? `guild:${g.name}` : `guild:${quoteString(g.name)}`;
    items.push({ label: `guild:${g.name}`, insertText: insert, kind: 'scope', detail: `Server (${g.id})` });
  }
  for (const c of catalog?.channels ?? []) {
    const clean = c.name.replace(/^#/, '');
    const insert = /^[A-Za-z0-9_.-]+$/.test(clean) ? `channel:${clean}` : `channel:${quoteString(clean)}`;
    items.push({ label: `#${clean}`, insertText: insert, kind: 'scope', detail: `Channel (${c.id})` });
  }
  for (const t of catalog?.threads ?? []) {
    const insert = /^[A-Za-z0-9_.-]+$/.test(t.name) ? `thread:${t.name}` : `thread:${quoteString(t.name)}`;
    items.push({ label: `thread:${t.name}`, insertText: insert, kind: 'scope', detail: `Thread (${t.id})` });
  }
  for (const dm of catalog?.dms ?? []) {
    const insert = /^[A-Za-z0-9_.-]+$/.test(dm.name) ? `dm:${dm.name}` : `dm:${quoteString(dm.name)}`;
    items.push({ label: `dm:${dm.name}`, insertText: insert, kind: 'scope', detail: `DM (${dm.id})` });
  }
  return items;
}

function buildFieldValueSuggestions(
  field: DiscordFilterField,
  catalog?: DiscordAutocompleteCatalog,
): DiscordCompletionItem[] {
  if (field === 'has') {
    return DISCORD_HAS_VALUES.map((v) => ({
      label: v,
      insertText: quoteString(v),
      kind: 'value',
      detail: `Message has ${v}`,
    }));
  }
  if (field === 'is') {
    return DISCORD_IS_VALUES.map((v) => ({
      label: v,
      insertText: quoteString(v),
      kind: 'value',
      detail: `Message is ${v}`,
    }));
  }
  if (field === 'date' || field === 'timestamp') {
    const today = formatDateIsoOffset(0);
    const weekAgo = formatDateIsoOffset(-7);
    const monthAgo = formatDateIsoOffset(-30);
    return [
      { label: `${today} (today)`, insertText: quoteString(today), kind: 'value', detail: 'Today (UTC)' },
      { label: `${weekAgo} (7d ago)`, insertText: quoteString(weekAgo), kind: 'value', detail: '7 days ago' },
      { label: `${monthAgo} (30d ago)`, insertText: quoteString(monthAgo), kind: 'value', detail: '30 days ago' },
    ];
  }
  if (field === 'reactions') {
    return ['1', '3', '5', '10'].map((n) => ({
      label: n,
      insertText: n,
      kind: 'value',
      detail: `At least ${n} reactions`,
    }));
  }
  if (field === 'author' || field === 'mentions') {
    return (catalog?.users ?? []).map((u) => ({
      label: u.displayName ? `${u.displayName} (@${u.username})` : `@${u.username}`,
      insertText: quoteString(u.username),
      kind: 'value',
      detail: `User ID ${u.id}`,
    }));
  }
  if (field === 'author_id') {
    return (catalog?.users ?? []).map((u) => ({
      label: `${u.username} (${u.id})`,
      insertText: quoteString(u.id),
      kind: 'value',
      detail: u.displayName || u.username,
    }));
  }
  if (field === 'channel') {
    return (catalog?.channels ?? []).map((c) => ({
      label: `#${c.name.replace(/^#/, '')}`,
      insertText: quoteString(c.name.replace(/^#/, '')),
      kind: 'value',
      detail: `Channel ID ${c.id}`,
    }));
  }
  if (field === 'guild') {
    return (catalog?.guilds ?? []).map((g) => ({
      label: g.name,
      insertText: quoteString(g.name),
      kind: 'value',
      detail: `Server ID ${g.id}`,
    }));
  }
  if (field === 'thread') {
    return (catalog?.threads ?? []).map((t) => ({
      label: t.name,
      insertText: quoteString(t.name),
      kind: 'value',
      detail: `Thread ID ${t.id}`,
    }));
  }
  return [];
}

const FIELD_COMPLETIONS: DiscordCompletionItem[] = [
  { label: 'author', insertText: 'author ', kind: 'field', detail: 'Username, display name, or nickname' },
  { label: 'author_id', insertText: 'author_id ', kind: 'field', detail: 'Discord user snowflake ID' },
  { label: 'channel', insertText: 'channel ', kind: 'field', detail: 'Channel name or ID' },
  { label: 'guild', insertText: 'guild ', kind: 'field', detail: 'Server name or ID' },
  { label: 'thread', insertText: 'thread ', kind: 'field', detail: 'Thread name or ID' },
  { label: 'date', insertText: 'date ', kind: 'field', detail: 'ISO date (YYYY-MM-DD)' },
  { label: 'timestamp', insertText: 'timestamp ', kind: 'field', detail: 'ISO timestamp or epoch ms' },
  { label: 'content', insertText: 'content ', kind: 'field', detail: 'Message text (CONTAINS / MATCHES / =)' },
  { label: 'has', insertText: 'has ', kind: 'field', detail: 'attachment, link, embed, reaction, reply, pin' },
  { label: 'is', insertText: 'is ', kind: 'field', detail: 'bot, pinned, thread_starter' },
  { label: 'reactions', insertText: 'reactions ', kind: 'field', detail: 'Total reaction count' },
  { label: 'mentions', insertText: 'mentions ', kind: 'field', detail: 'Mentioned user or @handle' },
  { label: 'NOT', insertText: 'NOT ', kind: 'keyword', detail: 'Negate condition' },
];

export function getDiscordQueryCompletions(
  query: string,
  cursorOffset: number,
  catalog?: DiscordAutocompleteCatalog,
): DiscordCompletionResult {
  const safeCursor = Math.max(0, Math.min(cursorOffset, query.length));
  const prefix = query.slice(0, safeCursor);
  const tokens = scanPartialTokens(prefix);
  const endsWithSpace = prefix.length === 0 || /\s$/.test(prefix);

  // Determine active partial token being typed vs completed previous tokens
  let activeToken: RawScanToken | null = null;
  let completed: RawScanToken[] = tokens;
  if (!endsWithSpace && tokens.length > 0) {
    const last = tokens[tokens.length - 1];
    // Keep punctuation delimiters like '(' or ':' as completed context unless typing scope prefix
    if (last.text !== '(' && last.text !== ',' && last.text !== ':') {
      activeToken = last;
      completed = tokens.slice(0, -1);
    }
  }

  const replaceStart = activeToken ? activeToken.start : safeCursor;
  const replaceEnd = safeCursor;
  const typed = activeToken ? activeToken.text : '';

  const finish = (context: string, candidates: DiscordCompletionItem[]): DiscordCompletionResult => ({
    items: filterCompletions(candidates, typed),
    replaceStart,
    replaceEnd,
    context,
  });

  if (completed.length === 0) {
    return finish('start', [
      { label: 'FROM', insertText: 'FROM ', kind: 'keyword', detail: 'Select Discord source scope' },
      { label: 'WHERE', insertText: 'WHERE ', kind: 'keyword', detail: 'Filter messages' },
      ...FIELD_COMPLETIONS,
    ]);
  }

  const prev = completed[completed.length - 1];
  const prev2 = completed.length >= 2 ? completed[completed.length - 2] : null;
  const prev3 = completed.length >= 3 ? completed[completed.length - 3] : null;

  // Check if we're inside a specific clause
  let lastClause: 'FROM' | 'WHERE' | 'ORDER' | 'LIMIT' | null = null;
  for (const t of completed) {
    if (t.upper === 'FROM' || t.upper === 'WHERE' || t.upper === 'ORDER' || t.upper === 'LIMIT') {
      lastClause = t.upper;
    }
  }

  // ORDER BY completion
  if (prev.upper === 'ORDER') {
    return finish('order_by', [{ label: 'BY', insertText: 'BY ', kind: 'keyword', detail: 'Sort results' }]);
  }
  if (prev.upper === 'BY' && prev2?.upper === 'ORDER') {
    return finish('order_field', [
      { label: 'timestamp', insertText: 'timestamp ', kind: 'field', detail: 'Order by message timestamp' },
    ]);
  }
  if (
    lastClause === 'ORDER' &&
    (prev.text.toLowerCase() === 'timestamp' || prev.text.toLowerCase() === 'date') &&
    prev2?.upper === 'BY'
  ) {
    return finish('order_direction', [
      { label: 'DESC', insertText: 'DESC', kind: 'keyword', detail: 'Newest first' },
      { label: 'ASC', insertText: 'ASC', kind: 'keyword', detail: 'Oldest first' },
    ]);
  }
  if (lastClause === 'ORDER' && (prev.upper === 'ASC' || prev.upper === 'DESC')) {
    return finish('post_order', [
      { label: 'LIMIT', insertText: 'LIMIT ', kind: 'keyword', detail: 'Cap matched messages' },
    ]);
  }

  // LIMIT values
  if (prev.upper === 'LIMIT') {
    return finish(
      'limit_value',
      ['25', '50', '100', '250', '500', '1000'].map((n) => ({
        label: n,
        insertText: n,
        kind: 'value',
        detail: `Max ${n} messages`,
      })),
    );
  }

  // FROM clause scope completion
  if (lastClause === 'FROM') {
    if (prev.upper === 'FROM' || prev.text === ',') {
      return finish('from_scope', buildScopeSuggestions(catalog));
    }
    if (prev.text === ':' && prev2) {
      const kind = prev2.text.toLowerCase();
      if (kind === 'guild' || kind === 'server') {
        return finish(
          'from_guild_value',
          (catalog?.guilds ?? []).map((g) => ({
            label: g.name,
            insertText: /^[A-Za-z0-9_.-]+$/.test(g.name) ? g.name : quoteString(g.name),
            kind: 'scope',
            detail: g.id,
          })),
        );
      }
      if (kind === 'channel') {
        return finish(
          'from_channel_value',
          (catalog?.channels ?? []).map((c) => {
            const clean = c.name.replace(/^#/, '');
            return {
              label: `#${clean}`,
              insertText: /^[A-Za-z0-9_.-]+$/.test(clean) ? clean : quoteString(clean),
              kind: 'scope',
              detail: c.id,
            };
          }),
        );
      }
      if (kind === 'thread') {
        return finish(
          'from_thread_value',
          (catalog?.threads ?? []).map((t) => ({
            label: t.name,
            insertText: /^[A-Za-z0-9_.-]+$/.test(t.name) ? t.name : quoteString(t.name),
            kind: 'scope',
            detail: t.id,
          })),
        );
      }
      if (kind === 'dm') {
        return finish('from_dm_value', [
          { label: '*', insertText: '*', kind: 'scope', detail: 'All DMs' },
          ...(catalog?.dms ?? []).map((d) => ({
            label: d.name,
            insertText: /^[A-Za-z0-9_.-]+$/.test(d.name) ? d.name : quoteString(d.name),
            kind: 'scope' as const,
            detail: d.id,
          })),
        ]);
      }
    }
    return finish('post_from', [
      { label: 'WHERE', insertText: 'WHERE ', kind: 'keyword', detail: 'Add filter conditions' },
      { label: 'ORDER BY', insertText: 'ORDER BY timestamp DESC', kind: 'keyword', detail: 'Sort messages' },
      { label: 'LIMIT', insertText: 'LIMIT ', kind: 'keyword', detail: 'Limit message count' },
    ]);
  }

  // Inside WHERE clause (or bare condition)
  // After WHERE, AND, OR, NOT, or '(' -> expect field
  if (
    prev.upper === 'WHERE' ||
    prev.upper === 'OR' ||
    prev.upper === 'NOT' ||
    prev.text === '(' ||
    (prev.upper === 'AND' && prev3?.upper !== 'BETWEEN')
  ) {
    return finish('where_field', FIELD_COMPLETIONS);
  }

  // Inside BETWEEN <low> AND <high>
  if (prev.upper === 'BETWEEN' && prev2 && FIELD_SET.has(prev2.text.toLowerCase())) {
    return finish('between_low', buildFieldValueSuggestions('date', catalog));
  }
  if (prev2?.upper === 'BETWEEN') {
    return finish('between_and', [{ label: 'AND', insertText: 'AND ', kind: 'keyword', detail: 'Upper date bound' }]);
  }
  if (prev.upper === 'AND' && prev3?.upper === 'BETWEEN') {
    return finish('between_high', buildFieldValueSuggestions('date', catalog));
  }

  // After a field name -> suggest valid operators
  const prevLower = prev.text.toLowerCase();
  if (FIELD_SET.has(prevLower)) {
    const field = prevLower as DiscordFilterField;
    return finish(
      'where_operator',
      OPERATORS_BY_FIELD[field].map((op) => ({
        label: op,
        insertText: `${op} `,
        kind: 'operator',
        detail: `Operator for ${field}`,
      })),
    );
  }

  // After field + colon shorthand (e.g. has:)
  if (prev.text === ':' && prev2 && FIELD_SET.has(prev2.text.toLowerCase())) {
    const field = prev2.text.toLowerCase() as DiscordFilterField;
    return finish(
      'where_value',
      buildFieldValueSuggestions(field, catalog).map((i) => ({
        ...i,
        insertText: i.label.split(' ')[0],
      })),
    );
  }

  // After field + operator -> suggest contextual values
  const isOp =
    prev.upper === 'CONTAINS' ||
    prev.upper === 'MATCHES' ||
    ['=', '!=', '<>', '>', '>=', '<', '<='].includes(prev.text);
  if (isOp && prev2 && FIELD_SET.has(prev2.text.toLowerCase())) {
    const field = prev2.text.toLowerCase() as DiscordFilterField;
    return finish('where_value', buildFieldValueSuggestions(field, catalog));
  }

  // After a complete condition -> combinators and trailing clauses
  return finish('post_condition', [
    { label: 'AND', insertText: 'AND ', kind: 'keyword', detail: 'Both conditions must match' },
    { label: 'OR', insertText: 'OR ', kind: 'keyword', detail: 'Either condition may match' },
    { label: 'ORDER BY', insertText: 'ORDER BY timestamp DESC', kind: 'keyword', detail: 'Sort results' },
    { label: 'LIMIT', insertText: 'LIMIT ', kind: 'keyword', detail: 'Cap matched messages' },
  ]);
}
