import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { LatexCompileRequest, LatexCompileResponse } from '@adstratica/shared';

export type LatexEngine = 'pdflatex' | 'xelatex' | 'lualatex';
export type LatexOutputFormat = 'svg' | 'pdf' | 'png';

const FORBIDDEN_CARET_ESCAPE_PATTERN = /\^\^/;

const FORBIDDEN_EXPL3_PATTERN =
  /\\(?:use:c|cs:w|cs_[a-zA-Z0-9_:*]+|exp_args:[a-zA-Z]+|lua_[a-zA-Z0-9_:*]+|ior_[a-zA-Z0-9_:*]+|iow_[a-zA-Z0-9_:*]+|file_[a-zA-Z0-9_:*]+|sys_[a-zA-Z0-9_:*]+|shell_[a-zA-Z0-9_:*]+)(?![a-zA-Z:_])/;

const FORBIDDEN_TEX_MACROS = [
  'write\\s*18',
  'ShellEscape',
  'directlua',
  'latelua',
  'luaexec',
  'luadirect',
  'luacode',
  'luafunction',
  'luabytecode',
  'openin',
  'openout',
  'newwrite',
  'readline',
  'read',
  '@@input',
  '@input',
  '@nameuse',
  '@namedef',
  '@iffileexists',
  '@IfFileExists',
  'csname',
  'ifcsname',
  'catcode',
  'makeatletter',
  'makeatother',
  'scantokens',
  'ExplSyntaxOn',
  'ExplSyntaxOff',
  'ProvidesExplPackage',
  'ProvidesExplClass',
  'ProvidesExplFile',
  'ExecuteOptions',
  'UseName',
  'ExpandArgs',
  // etoolbox CS-synthesis/lookup/list macros (tcolorbox loads etoolbox internally)
  'csuse',
  'letcs',
  'cslet',
  'csletcs',
  'csdef',
  'csgdef',
  'csedef',
  'csxdef',
  'csappto',
  'cseappto',
  'csgappto',
  'csexappto',
  'csgadd',
  'csxappto',
  'csgpreto',
  'csepreto',
  'csxpreto',
  'ifcsdef',
  'ifcsundef',
  'ifcsstring',
  'ifcsdimen',
  'ifcslength',
  'ifcsboolexpr',
  'csmeaning',
  'csshow',
  'docsvlist',
  'forcsvlist',
  // TeX & package file I/O / embedding / execution macros
  'input',
  'include',
  'InputIfFileExists',
  'IfFileExists',
  'verbatiminput',
  'verbatimtabinput',
  'listinginput',
  'boxedverbatim',
  'verbatimwrite',
  'verbfilebox',
  'verbinput',
  'VerbatimInput',
  'BVerbatimInput',
  'LVerbatimInput',
  'SVerbatimInput',
  'VerbatimOut',
  'lstinputlisting',
  'import',
  'subimport',
  'includefrom',
  'subincludefrom',
  'inputfrom',
  'subinputfrom',
  'CatchFileDef',
  'CatchFileEdef',
  'CatchFileBetweenTags',
  'CatchFileBetweenDelims',
  'pgfplotstableread',
  'pgfplotstabletypeset',
  'pgfplotstablesave',
  'pgfplotstablegetelem',
  'csvautotabular',
  'csvautolongtable',
  'csvreader',
  'csvloop',
  'DTLloaddb',
  'DTLloadrawdb',
  'inputminted',
  'filecontents',
  'pdffiledump',
  'pdffilesize',
  'pdffilemoddate',
  'pdfmdfivesum',
  'pdfobj',
  'pdfximage',
  'pdfxform',
  'pdfextension',
  'saveimageresource',
  'XeTeXpicfile',
  'XeTeXpdffile',
  'embedfile',
  'embedfilefinish',
  'embedfileifobjectexists',
  'embeddedfile',
  'textattachfile',
  'attachfile',
  'notattachfile',
  'includepdf',
  'includepdfmerge',
  'tcbincludepdf',
  'incgraph',
  'pdfoverlaySetPDF',
  'LTXinputExample',
  'subfile',
  'subfileinclude',
  'openinputfile',
  'openoutputfile',
  'tcbinputlisting',
  'tcbverbatimwrite',
  'tcbwritetemp',
  'tcbusetemp',
  'tcbinputrecords',
  'tcbrecord',
  'tcbstartrecording',
  'tcbstoprecording',
  'usepgfkeyslibrary',
  'lst@BeginWriteFile',
  'lst@BeginAlsoWriteFile',
  'pgfplotstablesort',
  'pgfplotstabletranspose',
  'pgfplotstablecreatecol',
  'includestandalone',
  'externaldocument',
  'addbibresource',
  'addglobalbib',
  'addsectionbib',
  'readdef',
  'graphicspath',
  'DeclareGraphicsRule',
  'DeclareGraphicsExtensions',
  'special',
  'tikzexternalize',
  'tikzexternalenable',
];

const FORBIDDEN_TEX_PATTERN = new RegExp(
  `\\\\(?:${FORBIDDEN_TEX_MACROS.join('|')})(?![a-zA-Z])`,
);

const FORBIDDEN_ENV_PATTERN = new RegExp(
  `\\\\begin\\s*\\{\\s*(?:${FORBIDDEN_TEX_MACROS.join('|')}|filecontentsdef(?:macro)?|boxedverbatim|verbatimwrite|tcbverbatimwrite|tcbwritetemp)\\*?\\s*\\}`,
);

const FORBIDDEN_GLOBAL_CLASS_OPTIONS = new Set([
  'pro@cessing',
  'listings@core',
  'listings',
  'listingsutf8',
  'minted',
  'documentation',
  'external',
  'most',
  'all',
]);

const FORBIDDEN_PGFKEYS_EXACT = new Set([
  'tempfile',
  'savelowerto',
  'redirectlowerto',
  'saveto',
  'listing file',
  'graphics directory',
  'watermark graphics',
  'watermark graphics on',
  'watermark graphics app',
  'watermark graphics pre',
  'watermark graphics app on',
  'watermark graphics pre on',
  'frame style image',
  'frame style tile',
  'interior style image',
  'interior style tile',
  'title style image',
  'title style tile',
  'image comment',
  'tcbimage comment',
  'fill@image',
  'fill image',
  'fill image*',
  'fill plain image',
  'fill plain image*',
  'fill stretch image',
  'fill stretch image*',
  'fill overzoom image',
  'fill overzoom image*',
  'fill zoom image',
  'fill zoom image*',
  'fill shrink image',
  'fill shrink image*',
  'fill tile image',
  'fill tile image*',
  'plot graphics',
  'plot graphics/src',
  'plot graphics/includegraphics',
  'plot graphics/includegraphics cmd',
  'patch table',
  'patch table with point meta',
  'patch table with individual point meta',
  'xticklabels from table',
  'yticklabels from table',
  'zticklabels from table',
  'raw gnuplot',
  'translate gnuplot',
  'gnuplot writes logscale',
]);

const PGFKEYS_KV_VALUE_HANDLERS = new Set([
  '.style',
  '.estyle',
  '.add style',
  '.prefix style',
  '.append style',
  '.style args',
  '.style 2 args',
  '.style n args',
  '.expanded',
  '.expand once',
  '.expand twice',
  '.evaluated',
  '.list',
  '.try',
  '.retry',
  '.lastretry',
  '.default',
  '.initial',
  '.@cmd',
  '.@def',
]);

const PGFKEYS_NESTED_KV_KEYS = new Set([
  'frame style',
  'interior style',
  'title style',
  'boxed title style',
  'segmentation style',
  'subtitle style',
  'overlay',
  'underlay',
  'finish',
  'extras',
  'every box',
  'every axis',
  'every plot',
  'watermark@overlay',
  'watermark@overlay@on',
  'colorbar style',
  'ticklabel style',
  'xticklabel style',
  'yticklabel style',
  'zticklabel style',
  'legend style',
  'axis line style',
  'grid style',
  'major grid style',
  'minor grid style',
  'every node',
  'every path',
  'every picture',
  'IfBlankTF',
  'IfEmptyTF',
  'IfBooleanTF',
  'only',
  'alt',
  'temporal',
]);

const PGFKEYS_TCB_ENVS = new Set([
  'tcolorbox',
  'tcbraster',
  'tcbitemize',
  'tcboxeditemize',
  'tcbposter',
  'tcbverbatimwrite',
]);

const PGFKEYS_TIKZ_ENVS = new Set(['tikzpicture', 'scope']);

const PGFKEYS_PGFPLOTS_ENVS = new Set([
  'axis',
  'semilogxaxis',
  'semilogyaxis',
  'loglogaxis',
  'groupplot',
  'polaraxis',
  'ternaryaxis',
  'smithchart',
]);

const PGFKEYS_TCB_CMDS = new Set([
  'tcbox',
  'tcboxfit',
  'tcbhighmath',
  'tcboxmath',
  'tcbincludegraphics',
  'newtcolorbox',
  'renewtcolorbox',
  'DeclareTColorBox',
  'NewTColorBox',
  'RenewTColorBox',
  'ProvideTColorBox',
  'DeclareTotalTColorBox',
  'NewTotalTColorBox',
  'newtcbox',
  'renewtcbox',
  'DeclareTCBox',
  'NewTCBox',
  'tcbinputlisting',
]);

const PGFKEYS_TCB_DEF_CMDS = new Set([
  'newtcolorbox',
  'renewtcolorbox',
  'DeclareTColorBox',
  'NewTColorBox',
  'RenewTColorBox',
  'ProvideTColorBox',
  'DeclareTotalTColorBox',
  'NewTotalTColorBox',
  'newtcbox',
  'renewtcbox',
  'DeclareTCBox',
  'NewTCBox',
]);

const PGFKEYS_TIKZ_CMDS = new Set([
  'tikz',
  'draw',
  'path',
  'fill',
  'filldraw',
  'clip',
  'shade',
  'shadedraw',
  'node',
  'coordinate',
  'pic',
  'matrix',
  'graph',
  'plot',
]);

const PGFKEYS_PGFPLOTS_CMDS = new Set(['addplot', 'addplot3']);

const PGFKEYS_KEY_SETTER_CMDS = new Set([
  'pgfkeyssetvalue',
  'pgfkeyssetevalue',
  'pgfkeysaddvalue',
  'pgfkeyslet',
  'pgfkeysdef',
  'pgfkeysedef',
  'pgfkeysdefargs',
  'pgfkeysedefargs',
  'pgfkeysdefnargs',
  'pgfkeysedefnargs',
]);

const ALLOWED_TEX_CLASSES = new Set([
  'standalone',
  'article',
  'report',
  'book',
  'minimal',
  'amsart',
  'scrartcl',
]);

const ALLOWED_TEX_PACKAGES = new Set([
  // Core math & science
  'amsmath',
  'amssymb',
  'amsfonts',
  'amsthm',
  'mathtools',
  'bm',
  'siunitx',
  'physics',
  'cancel',
  'mhchem',
  'chemfig',
  'mathrsfs',
  'dsfont',
  'esint',
  'stmaryrd',
  'thmtools',
  'cases',
  'empheq',
  'braket',
  // Encoding, fonts & language
  'inputenc',
  'fontenc',
  'babel',
  'polyglossia',
  'lmodern',
  'fontspec',
  'unicode-math',
  'microtype',
  'setspace',
  'parskip',
  // Layout, tables, lists, colors & graphics
  'geometry',
  'xcolor',
  'color',
  'graphicx',
  'tikz',
  'pgf',
  'pgfplots',
  'array',
  'booktabs',
  'enumitem',
  'fancyhdr',
  'float',
  'caption',
  'subcaption',
  'ulem',
  'soul',
  'multirow',
  'multicol',
  'tabularx',
  'longtable',
  'wrapfig',
  'makecell',
  'diagbox',
  'colortbl',
  'pdflscape',
  'rotating',
  'titlesec',
  'tocloft',
  'hyperref',
  'url',
  'bookmark',
  'mdframed',
  'framed',
  // Code / boxes / diagrams
  'listings',
  'verbatim',
  'tcolorbox',
  'alltt',
  'circuitikz',
  'tikz-cd',
  'forest',
  'qtree',
  'algorithm2e',
  'algorithm',
  'algpseudocode',
  'algorithmic',
]);

const ALLOWED_TIKZ_LIBRARIES = new Set([
  'arrows',
  'arrows.meta',
  'automata',
  'backgrounds',
  'calc',
  'chains',
  'decorations',
  'decorations.markings',
  'decorations.pathmorphing',
  'decorations.pathreplacing',
  'decorations.shapes',
  'decorations.text',
  'er',
  'fadings',
  'fit',
  'intersections',
  'matrix',
  'mindmap',
  'patterns',
  'patterns.meta',
  'petri',
  'plotmarks',
  'plothandles',
  'positioning',
  'quotes',
  'scopes',
  'shadows',
  'shapes',
  'shapes.arrows',
  'shapes.callouts',
  'shapes.geometric',
  'shapes.misc',
  'shapes.multipart',
  'shapes.symbols',
  'snakes',
  'spy',
  'through',
  'topaths',
  'trees',
  'angles',
  '3d',
  'perspective',
  'bending',
  'datavisualization',
  'datavisualization.formats.functions',
  'fpu',
  'fixedpointarithmetic',
  'math',
  'shadings',
  'svg.path',
  'folding',
  'calendar',
]);

const ALLOWED_PGFPLOTS_LIBRARIES = new Set([
  'colormaps',
  'colorbrewer',
  'dateplot',
  'fillbetween',
  'groupplots',
  'patchplots',
  'polar',
  'smithchart',
  'statistics',
  'ternary',
  'units',
]);

const ALLOWED_TCB_LIBRARIES = new Set([
  'many',
  'theorems',
  'raster',
  'skins',
  'skins@jigsaw',
  'breakable',
  'magazine',
  'hooks',
  'fitting',
  'xparse',
  'vignette',
  'poster',
]);

const SAFE_IDENT_RE = /^[a-zA-Z0-9_-]+$/;
const SAFE_ASSET_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_LIB_NAME_RE = /^[a-zA-Z0-9._@-]+$/;

const PREAMBLE_DIRECTIVE_RE =
  /^\\(?:usepackage|newcommand|renewcommand|providecommand|DeclareMathOperator|usetikzlibrary|usepgflibrary|usepgfplotslibrary|tcbuselibrary|tikzset|geometry|definecolor|lstset|includeonly)\b/;

const MATH_ENV_ONLY_RE =
  /^\\begin\{(?:aligned|alignedat|gathered|split|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|cases|dcases|array)\*?\}/;

type TexLexState = 'N' | 'M' | 'S';
type TexToken =
  | { type: 'cs'; name: string; isWord: boolean }
  | { type: 'char'; value: string }
  | { type: 'space' }
  | { type: 'par' };

function isTexWordLetter(ch: string, atIsLetter: boolean): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (atIsLetter && ch === '@');
}

function consumeTexEol(str: string, pos: number): number {
  if (pos < str.length && str[pos] === '\r') {
    return str[pos + 1] === '\n' ? pos + 2 : pos + 1;
  }
  if (pos < str.length && str[pos] === '\n') {
    return pos + 1;
  }
  return pos;
}

function lexTex(input: string, atIsLetter: boolean): TexToken[] {
  const tokens: TexToken[] = [];
  let state: TexLexState = 'N';
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '\\') {
      if (i + 1 >= input.length) {
        tokens.push({ type: 'char', value: '\\' });
        state = 'M';
        i++;
        continue;
      }
      const next = input[i + 1]!;
      if (isTexWordLetter(next, atIsLetter)) {
        let end = i + 2;
        while (end < input.length && isTexWordLetter(input[end]!, atIsLetter)) {
          end++;
        }
        tokens.push({ type: 'cs', name: input.slice(i + 1, end), isWord: true });
        state = 'S';
        i = end;
        continue;
      }
      if (next === '\r' || next === '\n') {
        i = consumeTexEol(input, i + 1);
        tokens.push({ type: 'cs', name: '\n', isWord: false });
        state = 'N';
        continue;
      }
      tokens.push({ type: 'cs', name: next, isWord: false });
      state = next === ' ' || next === '\t' ? 'S' : 'M';
      i += 2;
      continue;
    }

    if (ch === '%') {
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') {
        i++;
      }
      i = consumeTexEol(input, i);
      state = 'N';
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      if (state === 'M') {
        tokens.push({ type: 'space' });
        state = 'S';
      }
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      i = consumeTexEol(input, i);
      if (state === 'N') {
        tokens.push({ type: 'par' });
      } else if (state === 'M') {
        tokens.push({ type: 'space' });
        state = 'N';
      } else {
        state = 'N';
      }
      continue;
    }

    tokens.push({ type: 'char', value: ch });
    state = 'M';
    i++;
  }

  return tokens;
}

function serializeTexTokens(tokens: TexToken[], atIsLetter: boolean): string {
  let out = '';
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;
    if (tok.type === 'cs') {
      if (tok.isWord) {
        out += `\\${tok.name}`;
        const next = tokens[idx + 1];
        if (next && next.type === 'char' && isTexWordLetter(next.value, atIsLetter || next.value === '@')) {
          out += ' ';
        }
      } else {
        out += tok.name === '\n' ? '\\ ' : `\\${tok.name}`;
      }
    } else if (tok.type === 'space') {
      out += ' ';
    } else if (tok.type === 'par') {
      out += '\n\n';
    } else {
      out += tok.value;
    }
  }
  return out;
}

function normalizeTex(input: string, atIsLetter: boolean): string {
  return serializeTexTokens(lexTex(input, atIsLetter), atIsLetter);
}

function stripTexCommentsConcat(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      let bs = 0;
      while (i + bs < text.length && text[i + bs] === '\\') {
        bs++;
      }
      out += text.slice(i, i + bs);
      i += bs;
      if (i < text.length && text[i] === '%' && bs % 2 === 1) {
        out += '%';
        i++;
      }
      continue;
    }
    if (ch === '%') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
        i++;
      }
      i = consumeTexEol(text, i);
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function skipWs(str: string, pos: number): number {
  while (
    pos < str.length &&
    (str[pos] === ' ' || str[pos] === '\t' || str[pos] === '\r' || str[pos] === '\n')
  ) {
    pos++;
  }
  return pos;
}

function skipBalanced(str: string, pos: number, openChar: string, closeChar: string): number {
  if (pos >= str.length || str[pos] !== openChar) return -1;
  let depth = 0;
  let i = pos;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{' && openChar === '[') {
      const endBrace = skipBalanced(str, i, '{', '}');
      if (endBrace !== -1) {
        i = endBrace;
        continue;
      }
    }
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

function splitTopLevel(str: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < str.length) {
    const ch = str[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
    } else if (depth === 0 && ch === sep) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  parts.push(str.slice(start));
  return parts;
}

function findTopLevelEq(str: string): number {
  let depth = 0;
  let i = 0;
  while (i < str.length) {
    const ch = str[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
    } else if (depth === 0 && ch === '=') {
      return i;
    }
    i++;
  }
  return -1;
}

function stripOuterBraces(str: string): string {
  let cur = str.trim();
  while (cur.startsWith('{') && cur.endsWith('}')) {
    const end = skipBalanced(cur, 0, '{', '}');
    if (end !== cur.length) break;
    cur = cur.slice(1, -1).trim();
  }
  return cur;
}

function stripInlineBraces(str: string): string {
  let out = '';
  let i = 0;
  while (i < str.length) {
    const ch = str[i]!;
    if (ch === '\\') {
      out += str.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch !== '{' && ch !== '}') {
      out += ch;
    }
    i++;
  }
  return out.replace(/[ \t\r\n]+/g, ' ').trim();
}

function normalizePgfPath(pathText: string): string[] {
  const unwrapped = stripOuterBraces(pathText);
  return splitTopLevel(unwrapped, '/')
    .map((seg) => stripInlineBraces(seg))
    .filter((seg) => seg.length > 0);
}

function extractTopLevelBracedGroups(str: string): string[] {
  const groups: string[] = [];
  let i = 0;
  while (i < str.length) {
    if (str[i] === '\\') {
      i += 2;
      continue;
    }
    if (str[i] === '{') {
      const end = skipBalanced(str, i, '{', '}');
      if (end !== -1) {
        groups.push(str.slice(i + 1, end - 1));
        i = end;
        continue;
      }
    }
    i++;
  }
  return groups;
}

function validateClassOptions(optGroups: string[], directiveName: string): string | null {
  for (const group of optGroups) {
    const items = splitTopLevel(group, ',');
    for (const rawItem of items) {
      const trimmed = rawItem.trim();
      if (!trimmed) continue;
      const fullNorm = stripInlineBraces(stripOuterBraces(trimmed));
      if (FORBIDDEN_GLOBAL_CLASS_OPTIONS.has(fullNorm)) {
        return `Forbidden global option in \\${directiveName}: ${trimmed}`;
      }
      const eqIdx = findTopLevelEq(trimmed);
      if (eqIdx !== -1) {
        const keyNorm = stripInlineBraces(stripOuterBraces(trimmed.slice(0, eqIdx)));
        if (FORBIDDEN_GLOBAL_CLASS_OPTIONS.has(keyNorm)) {
          return `Forbidden global option in \\${directiveName}: ${trimmed}`;
        }
      }
    }
  }
  return null;
}

function validateSinglePgfkeyTarget(
  targetRaw: string,
  currentPath: string[],
  hasEq: boolean,
  treatBareRecordAsForbidden: boolean,
): { err: string | null; basePath: string[]; handlers: string[]; leafKey: string } {
  const unwrapped = stripOuterBraces(targetRaw);
  const isAbsolute = unwrapped.startsWith('/');
  const rawSegments = splitTopLevel(unwrapped, '/').map((seg) => stripInlineBraces(seg));
  const cleanSegments = rawSegments.filter((seg) => seg.length > 0);

  if (cleanSegments.length === 0) {
    return { err: null, basePath: [], handlers: [], leafKey: '' };
  }

  const handlers: string[] = [];
  const keySegments = [...cleanSegments];
  while (keySegments.length > 0 && keySegments[keySegments.length - 1]!.startsWith('.')) {
    handlers.unshift(keySegments.pop()!);
  }

  const basePath = isAbsolute ? keySegments : [...currentPath, ...keySegments];
  const leafKey = keySegments.length > 0 ? keySegments[keySegments.length - 1]! : '';

  if (basePath[0] === 'handlers') {
    return {
      err: `Forbidden pgfkeys handler path: /${basePath.join('/')}`,
      basePath,
      handlers,
      leafKey,
    };
  }

  if (basePath.length >= 2 && basePath[0] === 'utils' && basePath[1] === 'exec') {
    return {
      err: 'Forbidden pgfkeys option: /utils/exec',
      basePath,
      handlers,
      leafKey,
    };
  }

  if (
    (basePath[0] === 'tcb' && basePath[1] === 'library' && basePath.length >= 3) ||
    (basePath[0] === 'library' && basePath.length >= 2)
  ) {
    const libName = basePath[0] === 'tcb' ? basePath[2]! : basePath[1]!;
    if (!ALLOWED_TCB_LIBRARIES.has(libName)) {
      return {
        err: `Forbidden tcolorbox library in pgfkeys: ${libName}`,
        basePath,
        handlers,
        leafKey,
      };
    }
  }

  for (const seg of basePath) {
    if (FORBIDDEN_PGFKEYS_EXACT.has(seg)) {
      return {
        err: `Forbidden pgfkeys option: ${seg}`,
        basePath,
        handlers,
        leafKey,
      };
    }
  }

  if (leafKey === 'record') {
    const isTcbPath = basePath.length >= 2 && basePath[0] === 'tcb' && basePath[1] === 'record';
    if (isTcbPath || hasEq || handlers.length > 0 || treatBareRecordAsForbidden) {
      return {
        err: 'Forbidden pgfkeys option: record',
        basePath,
        handlers,
        leafKey,
      };
    }
  }

  return { err: null, basePath, handlers, leafKey };
}

function validatePgfkeysKvList(
  kvText: string,
  initialPath: string[],
  depth = 0,
  treatBareAsDirectKey = false,
): string | null {
  if (depth > 16) {
    return 'Nesting depth limit exceeded in pgfkeys options';
  }

  let currentPath = [...initialPath];
  const entries = splitTopLevel(kvText, ',');

  for (const rawEntry of entries) {
    const trimmedEntry = rawEntry.trim();
    if (!trimmedEntry) continue;

    const eqIdx = findTopLevelEq(trimmedEntry);
    const hasEq = eqIdx !== -1;
    const rawKey = hasEq ? trimmedEntry.slice(0, eqIdx) : trimmedEntry;
    const rawVal = hasEq ? trimmedEntry.slice(eqIdx + 1).trim() : undefined;

    const checked = validateSinglePgfkeyTarget(rawKey, currentPath, hasEq, treatBareAsDirectKey);
    if (checked.err) return checked.err;

    if (checked.handlers.length > 0 && checked.handlers[checked.handlers.length - 1] === '.cd') {
      currentPath = checked.basePath;
      continue;
    }

    if (rawVal !== undefined) {
      if (checked.handlers.includes('.forward to') || checked.handlers.includes('.link')) {
        const fwdCheck = validateSinglePgfkeyTarget(rawVal, currentPath, true, true);
        if (fwdCheck.err) return fwdCheck.err;
      }

      const shouldRecurseKv =
        checked.handlers.some((h) => PGFKEYS_KV_VALUE_HANDLERS.has(h)) ||
        PGFKEYS_NESTED_KV_KEYS.has(checked.leafKey);

      if (shouldRecurseKv) {
        const childPath =
          checked.leafKey === 'frame style' ||
          checked.leafKey === 'interior style' ||
          checked.leafKey === 'title style' ||
          checked.leafKey === 'boxed title style' ||
          checked.leafKey === 'segmentation style'
            ? ['tikz']
            : currentPath;
        const bracedGroups = extractTopLevelBracedGroups(rawVal);
        if (bracedGroups.length > 0) {
          for (const grp of bracedGroups) {
            const nestedErr = validatePgfkeysKvList(grp, childPath, depth + 1, false);
            if (nestedErr) return nestedErr;
          }
        } else {
          const nestedErr = validatePgfkeysKvList(rawVal, childPath, depth + 1, false);
          if (nestedErr) return nestedErr;
        }
      }
    }
  }

  return null;
}

function inferPgfkeysPathBeforeBracket(text: string, bracketPos: number): string[] {
  let pos = bracketPos;
  while (pos > 0) {
    while (
      pos > 0 &&
      (text[pos - 1] === ' ' ||
        text[pos - 1] === '\t' ||
        text[pos - 1] === '\r' ||
        text[pos - 1] === '\n')
    ) {
      pos--;
    }
    if (pos > 0 && text[pos - 1] === ']') {
      // Skip earlier sibling [...] option group
      let depth = 0;
      let j = pos - 1;
      while (j >= 0) {
        if (text[j] === ']' && (j === 0 || text[j - 1] !== '\\')) {
          depth++;
        } else if (text[j] === '[' && (j === 0 || text[j - 1] !== '\\')) {
          depth--;
          if (depth === 0) {
            pos = j;
            break;
          }
        }
        j--;
      }
      if (depth !== 0) break;
      continue;
    }
    if (pos > 0 && text[pos - 1] === '*') {
      pos--;
      continue;
    }
    break;
  }

  const prefix = text.slice(Math.max(0, pos - 96), pos);
  const beginMatch = /\\begin\s*\{\s*([a-zA-Z0-9_*@-]+)\s*\}$/.exec(prefix);
  if (beginMatch) {
    const env = beginMatch[1]!.replace(/\*$/, '');
    if (PGFKEYS_TCB_ENVS.has(env)) return ['tcb'];
    if (PGFKEYS_TIKZ_ENVS.has(env)) return ['tikz'];
    if (PGFKEYS_PGFPLOTS_ENVS.has(env)) return ['pgfplots'];
    return [];
  }

  const cmdMatch = /\\([a-zA-Z@]+)$/.exec(prefix);
  if (cmdMatch) {
    const cmd = cmdMatch[1]!;
    if (PGFKEYS_TCB_CMDS.has(cmd)) return ['tcb'];
    if (PGFKEYS_TIKZ_CMDS.has(cmd)) return ['tikz'];
    if (PGFKEYS_PGFPLOTS_CMDS.has(cmd)) return ['pgfplots'];
  }

  return [];
}

interface ParsedTexInvocation {
  ok: boolean;
  optionalArgs: string[];
  arg: string;
  endPos: number;
  reason?: string;
}

function parseTexCommandInvocation(str: string, cmdEndPos: number): ParsedTexInvocation {
  let pos = skipWs(str, cmdEndPos);
  if (pos < str.length && str[pos] === '*') {
    pos = skipWs(str, pos + 1);
  }
  const optionalArgs: string[] = [];
  while (pos < str.length && str[pos] === '[') {
    const endOpt = skipBalanced(str, pos, '[', ']');
    if (endOpt === -1) {
      return {
        ok: false,
        optionalArgs,
        arg: '',
        endPos: pos,
        reason: 'Unbalanced optional argument [...]',
      };
    }
    optionalArgs.push(str.slice(pos + 1, endOpt - 1));
    pos = skipWs(str, endOpt);
  }
  if (pos >= str.length || str[pos] !== '{') {
    return {
      ok: false,
      optionalArgs,
      arg: '',
      endPos: pos,
      reason: 'Missing braced argument {...}',
    };
  }
  const endBrace = skipBalanced(str, pos, '{', '}');
  if (endBrace === -1) {
    return {
      ok: false,
      optionalArgs,
      arg: '',
      endPos: pos,
      reason: 'Unbalanced braced argument {...}',
    };
  }
  return {
    ok: true,
    optionalArgs,
    arg: str.slice(pos + 1, endBrace - 1),
    endPos: endBrace,
  };
}

function validatePlotSourceAfterCommand(str: string, cmdEndPos: number, isAddplot: boolean): string | null {
  let pos = cmdEndPos;
  if (isAddplot && pos < str.length && str[pos] === '3') {
    pos++;
  }
  pos = skipWs(str, pos);
  if (isAddplot && pos < str.length && str[pos] === '+') {
    pos = skipWs(str, pos + 1);
  }
  while (pos < str.length && str[pos] === '[') {
    const endOpt = skipBalanced(str, pos, '[', ']');
    if (endOpt === -1) {
      return 'Malformed plot options [...]';
    }
    pos = skipWs(str, endOpt);
  }
  if (isAddplot && str.startsWith('plot', pos)) {
    pos = skipWs(str, pos + 4);
    while (pos < str.length && str[pos] === '[') {
      const endOpt = skipBalanced(str, pos, '[', ']');
      if (endOpt === -1) {
        return 'Malformed plot options [...]';
      }
      pos = skipWs(str, endOpt);
    }
  }
  const rest = str.slice(pos);
  const badPlotSource = /^(table|file|function|graphics|shell|gnuplot)(?![a-zA-Z0-9_.-])/.exec(rest);
  if (badPlotSource) {
    return `Forbidden plot external source: ${badPlotSource[1]}`;
  }
  return null;
}

function scanSingleTexVariant(text: string): string | null {
  if (FORBIDDEN_CARET_ESCAPE_PATTERN.test(text)) {
    return 'Forbidden TeX caret escape (^^) detected';
  }
  const expl3Match = FORBIDDEN_EXPL3_PATTERN.exec(text);
  if (expl3Match) {
    return `Forbidden LaTeX3 primitive detected: ${expl3Match[0]}`;
  }
  const primMatch = FORBIDDEN_TEX_PATTERN.exec(text);
  if (primMatch) {
    return `Forbidden TeX primitive detected: ${primMatch[0]}`;
  }
  const envMatch = FORBIDDEN_ENV_PATTERN.exec(text);
  if (envMatch) {
    return `Forbidden TeX environment detected: ${envMatch[0]}`;
  }

  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') {
      if (i + 1 >= text.length) break;
      const nextCh = text[i + 1]!;
      if (!/[a-zA-Z@]/.test(nextCh)) {
        // 1-char control symbol (e.g. \\, \%, \{)
        i += 2;
        continue;
      }
      let end = i + 1;
      while (end < text.length && /[a-zA-Z@]/.test(text[end]!)) {
        end++;
      }
      const cmd = text.slice(i + 1, end);

      if (cmd === 'usepackage' || cmd === 'RequirePackage' || cmd === 'RequirePackageWithOptions') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} directive: ${inv.reason}`;
        }
        const pkgs = inv.arg.split(',').map((s) => s.trim());
        if (pkgs.length === 0 || pkgs.some((p) => !p)) {
          return `Empty package name in \\${cmd}`;
        }
        for (const pkg of pkgs) {
          if (!SAFE_IDENT_RE.test(pkg)) {
            return `Forbidden package name in \\${cmd}: ${pkg}`;
          }
          if (!ALLOWED_TEX_PACKAGES.has(pkg)) {
            return `Package ${pkg}.sty is not permitted or not installed`;
          }
          if (pkg === 'tcolorbox' && inv.optionalArgs.length > 0) {
            for (const optGroup of inv.optionalArgs) {
              const opts = optGroup
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
              for (const opt of opts) {
                if (!SAFE_LIB_NAME_RE.test(opt) || !ALLOWED_TCB_LIBRARIES.has(opt)) {
                  return `Forbidden tcolorbox package option: ${opt}`;
                }
              }
            }
          }
        }
        i = end;
        continue;
      }

      if (cmd === 'PassOptionsToPackage' || cmd === 'PassOptionsToClass') {
        const inv1 = parseTexCommandInvocation(text, end);
        if (!inv1.ok || inv1.optionalArgs.length > 0) {
          return `Forbidden or malformed \\${cmd} directive: ${inv1.reason ?? 'Unexpected optional argument'}`;
        }
        const pos2 = skipWs(text, inv1.endPos);
        if (pos2 >= text.length || text[pos2] !== '{') {
          return `Forbidden or malformed \\${cmd} directive: Missing target braced argument {...}`;
        }
        const end2 = skipBalanced(text, pos2, '{', '}');
        if (end2 === -1) {
          return `Forbidden or malformed \\${cmd} directive: Unbalanced target braced argument {...}`;
        }
        const targets = text
          .slice(pos2 + 1, end2 - 1)
          .split(',')
          .map((s) => s.trim());
        if (targets.length === 0 || targets.some((t) => !t)) {
          return `Empty target in \\${cmd}`;
        }
        if (cmd === 'PassOptionsToClass') {
          for (const cls of targets) {
            if (!SAFE_IDENT_RE.test(cls) || !ALLOWED_TEX_CLASSES.has(cls)) {
              return `Document class ${cls} is not permitted`;
            }
          }
          const clsOptErr = validateClassOptions([inv1.arg], cmd);
          if (clsOptErr) return clsOptErr;
        } else {
          for (const pkg of targets) {
            if (!SAFE_IDENT_RE.test(pkg)) {
              return `Forbidden package name in \\${cmd}: ${pkg}`;
            }
            if (!ALLOWED_TEX_PACKAGES.has(pkg)) {
              return `Package ${pkg}.sty is not permitted or not installed`;
            }
            if (pkg === 'tcolorbox') {
              const opts = inv1.arg
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
              for (const opt of opts) {
                if (!SAFE_LIB_NAME_RE.test(opt) || !ALLOWED_TCB_LIBRARIES.has(opt)) {
                  return `Forbidden tcolorbox package option: ${opt}`;
                }
              }
            }
          }
        }
        i = end;
        continue;
      }

      if (cmd === 'documentclass' || cmd === 'LoadClass' || cmd === 'LoadClassWithOptions') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} directive: ${inv.reason}`;
        }
        const cls = inv.arg.trim();
        if (!SAFE_IDENT_RE.test(cls) || !ALLOWED_TEX_CLASSES.has(cls)) {
          return `Document class ${cls} is not permitted`;
        }
        const clsOptErr = validateClassOptions(inv.optionalArgs, cmd);
        if (clsOptErr) return clsOptErr;
        i = end;
        continue;
      }

      if (cmd === 'usetikzlibrary' || cmd === 'usepgflibrary') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} directive: ${inv.reason}`;
        }
        const libs = inv.arg.split(',').map((s) => s.trim());
        if (libs.length === 0 || libs.some((l) => !l)) {
          return `Empty library name in \\${cmd}`;
        }
        for (const lib of libs) {
          if (!SAFE_LIB_NAME_RE.test(lib) || !ALLOWED_TIKZ_LIBRARIES.has(lib)) {
            return `Forbidden TikZ/PGF library: ${lib}`;
          }
        }
        i = end;
        continue;
      }

      if (cmd === 'usepgfplotslibrary') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} directive: ${inv.reason}`;
        }
        const libs = inv.arg.split(',').map((s) => s.trim());
        if (libs.length === 0 || libs.some((l) => !l)) {
          return `Empty library name in \\${cmd}`;
        }
        for (const lib of libs) {
          if (!SAFE_LIB_NAME_RE.test(lib) || !ALLOWED_PGFPLOTS_LIBRARIES.has(lib)) {
            return `Forbidden pgfplots library: ${lib}`;
          }
        }
        i = end;
        continue;
      }

      if (cmd === 'tcbuselibrary') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} directive: ${inv.reason}`;
        }
        const libs = inv.arg.split(',').map((s) => s.trim());
        if (libs.length === 0 || libs.some((l) => !l)) {
          return `Empty library name in \\${cmd}`;
        }
        for (const lib of libs) {
          if (!SAFE_LIB_NAME_RE.test(lib) || !ALLOWED_TCB_LIBRARIES.has(lib)) {
            return `Forbidden tcolorbox library: ${lib}`;
          }
        }
        const pgfErr = validatePgfkeysKvList(inv.arg, ['tcb', 'library']);
        if (pgfErr) return pgfErr;
        i = end;
        continue;
      }

      if (cmd === 'includegraphics' || cmd === 'pgfimage' || cmd === 'tcbincludegraphics') {
        const inv = parseTexCommandInvocation(text, end);
        if (!inv.ok) {
          return `Forbidden or malformed \\${cmd} invocation: ${inv.reason}`;
        }
        const asset = inv.arg.trim();
        if (!asset || !SAFE_ASSET_NAME_RE.test(asset) || asset.includes('..')) {
          return `Forbidden external asset path in \\${cmd}: ${asset}`;
        }
        i = end;
        continue;
      }

      if (cmd === 'pgfdeclareimage' || cmd === 'pgfdeclaremask') {
        const inv1 = parseTexCommandInvocation(text, end);
        if (!inv1.ok) {
          return `Forbidden or malformed \\${cmd} invocation: ${inv1.reason}`;
        }
        const pos2 = skipWs(text, inv1.endPos);
        if (pos2 >= text.length || text[pos2] !== '{') {
          return `Forbidden or malformed \\${cmd} invocation: Missing second braced argument {...}`;
        }
        const end2 = skipBalanced(text, pos2, '{', '}');
        if (end2 === -1) {
          return `Forbidden or malformed \\${cmd} invocation: Unbalanced second braced argument {...}`;
        }
        const asset = text.slice(pos2 + 1, end2 - 1).trim();
        if (!asset || !SAFE_ASSET_NAME_RE.test(asset) || asset.includes('..')) {
          return `Forbidden external asset path in \\${cmd}: ${asset}`;
        }
        i = end;
        continue;
      }

      if (
        cmd === 'pgfkeys' ||
        cmd === 'pgfkeysalso' ||
        cmd === 'pgfkeysfiltered' ||
        cmd === 'pgfkeysalsofiltered' ||
        cmd === 'tcbset' ||
        cmd === 'tcbsetforeverylayer' ||
        cmd === 'tikzset' ||
        cmd === 'pgfplotsset' ||
        cmd === 'pgfset'
      ) {
        const inv = parseTexCommandInvocation(text, end);
        if (inv.ok) {
          const initialPath =
            cmd === 'tcbset' || cmd === 'tcbsetforeverylayer'
              ? ['tcb']
              : cmd === 'tikzset'
                ? ['tikz']
                : cmd === 'pgfplotsset'
                  ? ['pgfplots']
                  : cmd === 'pgfset'
                    ? ['pgf']
                    : [];
          const pgfErr = validatePgfkeysKvList(inv.arg, initialPath);
          if (pgfErr) return pgfErr;
        }
        i = end;
        continue;
      }

      if (cmd === 'pgfqkeys' || cmd === 'pgfqkeysalso' || cmd === 'pgfqkeysfiltered') {
        const inv1 = parseTexCommandInvocation(text, end);
        if (inv1.ok) {
          const pos2 = skipWs(text, inv1.endPos);
          if (pos2 < text.length && text[pos2] === '{') {
            const end2 = skipBalanced(text, pos2, '{', '}');
            if (end2 !== -1) {
              const kvText = text.slice(pos2 + 1, end2 - 1);
              const pgfErr = validatePgfkeysKvList(kvText, normalizePgfPath(inv1.arg));
              if (pgfErr) return pgfErr;
            }
          }
        }
        i = end;
        continue;
      }

      if (PGFKEYS_KEY_SETTER_CMDS.has(cmd)) {
        const inv1 = parseTexCommandInvocation(text, end);
        if (inv1.ok) {
          const pgfErr = validatePgfkeysKvList(inv1.arg, [], 0, true);
          if (pgfErr) return pgfErr;
        }
        i = end;
        continue;
      }

      if (PGFKEYS_TCB_DEF_CMDS.has(cmd)) {
        const inv1 = parseTexCommandInvocation(text, end);
        if (inv1.ok) {
          let pos = skipWs(text, inv1.endPos);
          while (pos < text.length && text[pos] === '[') {
            const endOpt = skipBalanced(text, pos, '[', ']');
            if (endOpt === -1) break;
            pos = skipWs(text, endOpt);
          }
          while (pos < text.length && text[pos] === '{') {
            const endArg = skipBalanced(text, pos, '{', '}');
            if (endArg === -1) break;
            const bracedVal = text.slice(pos + 1, endArg - 1);
            const pgfErr = validatePgfkeysKvList(bracedVal, ['tcb']);
            if (pgfErr) return pgfErr;
            pos = skipWs(text, endArg);
          }
        }
        i = end;
        continue;
      }

      if (cmd === 'addplot' || cmd === 'plot') {
        const plotErr = validatePlotSourceAfterCommand(text, end, cmd === 'addplot');
        if (plotErr) return plotErr;
      }

      i = end;
      continue;
    }

    if (text[i] === '[') {
      const endOpt = skipBalanced(text, i, '[', ']');
      if (endOpt !== -1) {
        const optContent = text.slice(i + 1, endOpt - 1);
        const inferredPath = inferPgfkeysPathBeforeBracket(text, i);
        const pgfErr = validatePgfkeysKvList(optContent, inferredPath);
        if (pgfErr) return pgfErr;
      }
      i++;
      continue;
    }

    // Check unescaped TikZ `plot [opts] file|function|gnuplot|shell|table|graphics`
    if (
      text.startsWith('plot', i) &&
      (i === 0 || !/[a-zA-Z\\@]/.test(text[i - 1]!))
    ) {
      const plotErr = validatePlotSourceAfterCommand(text, i + 4, false);
      if (plotErr) return plotErr;
      i += 4;
      continue;
    }

    i++;
  }

  return null;
}

export function detectForbiddenTexPrimitive(text: string): string | null {
  const variants = new Set([
    text,
    normalizeTex(text, false),
    normalizeTex(text, true),
    stripTexCommentsConcat(text),
  ]);
  for (const variant of variants) {
    const err = scanSingleTexVariant(variant);
    if (err) return err;
  }
  return null;
}

export function buildTexDocument(preamble: string, rawBody: string): string {
  const trimmedBody = rawBody.trim();
  if (/\\documentclass(?:\[|\{)/.test(trimmedBody)) {
    return trimmedBody;
  }

  const preambleLines: string[] = [];
  if (preamble.trim()) {
    preambleLines.push(preamble.trim());
  }

  let bodyContent = trimmedBody;
  if (!/\\begin\{document\}/.test(trimmedBody)) {
    const lines = trimmedBody.split(/\r?\n/);
    const extractedBodyLines: string[] = [];
    let inLeadingPreamble = true;

    for (const line of lines) {
      const stripped = line.trim();
      if (inLeadingPreamble && (stripped === '' || stripped.startsWith('%') || PREAMBLE_DIRECTIVE_RE.test(stripped))) {
        if (PREAMBLE_DIRECTIVE_RE.test(stripped)) {
          preambleLines.push(line);
        } else if (extractedBodyLines.length > 0 || stripped.startsWith('%')) {
          // keep comments inside preamble if before body
          if (stripped.startsWith('%')) {
            preambleLines.push(line);
          }
        }
      } else {
        inLeadingPreamble = false;
        extractedBodyLines.push(line);
      }
    }
    bodyContent = extractedBodyLines.join('\n').trim();
  }

  if (/\\begin\{document\}/.test(bodyContent)) {
    return [
      '\\documentclass[preview,border=4pt]{standalone}',
      ...preambleLines,
      bodyContent,
    ].join('\n');
  }

  if (MATH_ENV_ONLY_RE.test(bodyContent)) {
    bodyContent = `$\\displaystyle\n${bodyContent}\n$`;
  }

  return [
    '\\documentclass[preview,border=4pt]{standalone}',
    ...preambleLines,
    '\\begin{document}',
    bodyContent,
    '\\end{document}',
    '',
  ].join('\n');
}

function runProcessWithTimeout(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalStdout = 0;
    let totalStderr = 0;
    const maxLogBytes = 256 * 1024;
    let timedOut = false;
    let settled = false;

    const killGroup = () => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (totalStdout < maxLogBytes) {
        const slice = chunk.subarray(0, maxLogBytes - totalStdout);
        stdoutChunks.push(slice);
        totalStdout += slice.length;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (totalStderr < maxLogBytes) {
        const slice = chunk.subarray(0, maxLogBytes - totalStderr);
        stderrChunks.push(slice);
        totalStderr += slice.length;
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: -1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim(),
        timedOut,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      });
    });
  });
}

export function buildLuaGuardScript(sandboxWorkDir: string): string {
  const escapedWorkDir = JSON.stringify(sandboxWorkDir);
  return `do
  local work_dir = ${escapedWorkDir}
  local ro_prefixes = {
    "/usr/share/texmf-dist/",
    "/usr/share/texmf/",
    "/usr/share/texlive/",
    "/usr/share/fonts/",
    "/var/lib/texmf/",
    "/etc/texmf/",
    "/etc/fonts/",
    "/var/cache/fontconfig/",
    "/usr/lib/",
  }

  local function is_read_mode(mode)
    if mode == nil then return true end
    local m = tostring(mode)
    return m == "r" or m == "rb"
  end

  local function is_safe_path(p, mode)
    if type(p) ~= "string" or p == "" then return false end
    if p:find("\\0", 1, true) then return false end
    if p == ".." or p:match("^%.%.[/\\\\]") or p:match("[/\\\\]%.%.[/\\\\]") or p:match("[/\\\\]%.%.$") then
      return false
    end
    if not p:match("^/") and not p:match("^~") and not p:match("^[a-zA-Z]:") then
      return true
    end
    local wd_prefix = work_dir:gsub("/+$", "") .. "/"
    if p == work_dir or p:sub(1, #wd_prefix) == wd_prefix then
      return true
    end
    if is_read_mode(mode) then
      for _, prefix in ipairs(ro_prefixes) do
        if p:sub(1, #prefix) == prefix then
          return true
        end
      end
    end
    return false
  end

  local orig_io_open = io.open
  if orig_io_open then
    io.open = function(p, mode)
      if not is_safe_path(p, mode) then
        return nil, "sandbox: read denied"
      end
      return orig_io_open(p, mode)
    end
  end

  local orig_io_lines = io.lines
  if orig_io_lines then
    io.lines = function(p, ...)
      if p ~= nil and not is_safe_path(p, "r") then
        error("sandbox: io.lines denied")
      end
      return orig_io_lines(p, ...)
    end
  end

  local orig_loadfile = loadfile
  if orig_loadfile then
    loadfile = function(p, ...)
      if p ~= nil and not is_safe_path(p, "r") then
        return nil, "sandbox: loadfile denied"
      end
      return orig_loadfile(p, ...)
    end
  end

  local orig_dofile = dofile
  if orig_dofile then
    dofile = function(p)
      if p ~= nil and not is_safe_path(p, "r") then
        error("sandbox: dofile denied")
      end
      return orig_dofile(p)
    end
  end

  io.saved_lines = nil
  local err_mt = io.stderr and getmetatable(io.stderr)
  if type(err_mt) == "table" then
    err_mt.saved_lines = nil
  end
  io.popen = nil
  io.tmpfile = nil
  io.output = nil
  io.input = nil

  if type(os) == "table" then
    os.execute = nil
    os.remove = nil
    os.rename = nil
    os.tmpname = nil
    os.getenv = nil
    os.setenv = nil
    os.exit = nil
    os.spawn = nil
    os.exec = nil
    os.kpsepopen = nil
  end

  lfs = nil
  debug = nil
  ffi = nil
  if type(package) == "table" then
    package.loadlib = nil
    package.cpath = ""
    if type(package.loaded) == "table" then
      package.loaded.lfs = nil
      package.loaded.debug = nil
      package.loaded.ffi = nil
    end
    if type(package.preload) == "table" then
      package.preload.lfs = nil
      package.preload.debug = nil
      package.preload.ffi = nil
    end
  end
end
`;
}

function findDocumentClassEnd(texSource: string): number | null {
  let i = 0;
  while (i < texSource.length) {
    const ch = texSource[i]!;
    if (ch === '%') {
      while (i < texSource.length && texSource[i] !== '\n' && texSource[i] !== '\r') {
        i++;
      }
      i = consumeTexEol(texSource, i);
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < texSource.length && !/[a-zA-Z@]/.test(texSource[i + 1]!)) {
        i += 2;
        continue;
      }
      let end = i + 1;
      while (end < texSource.length && /[a-zA-Z@]/.test(texSource[end]!)) {
        end++;
      }
      if (texSource.slice(i + 1, end) === 'documentclass') {
        const inv = parseTexCommandInvocation(texSource, end);
        if (inv.ok) return inv.endPos;
        return null;
      }
      i = end;
      continue;
    }
    i++;
  }
  return null;
}

function buildRuntimeTexGuard(): string {
  return [
    '\\makeatletter',
    '\\def\\adstratica@default@tempfile{\\jobname.tcbtemp}%',
    '\\def\\adstratica@check@tcb@saveto#1{%',
    '  \\def\\adstratica@tmp{#1}%',
    '  \\ifx\\adstratica@tmp\\@empty',
    '    \\let\\kvtcb@saveupperto\\@empty',
    '  \\else',
    '    \\PackageError{adstratica}{Forbidden tcolorbox key: saveto}{}%',
    '  \\fi',
    '}%',
    '\\def\\adstratica@check@tcb@savelowerto#1{%',
    '  \\def\\adstratica@tmp{#1}%',
    '  \\ifx\\adstratica@tmp\\@empty',
    '    \\tcb@redirectlowertofalse',
    '    \\let\\kvtcb@savelowerto\\@empty',
    '  \\else',
    '    \\PackageError{adstratica}{Forbidden tcolorbox key: savelowerto}{}%',
    '  \\fi',
    '}%',
    '\\def\\adstratica@check@tcb@tempfile#1{%',
    '  \\def\\adstratica@tmp{#1}%',
    '  \\ifx\\adstratica@tmp\\adstratica@default@tempfile',
    '    \\def\\kvtcb@tempfile{#1}%',
    '  \\else',
    '    \\PackageError{adstratica}{Forbidden tcolorbox key: tempfile}{}%',
    '  \\fi',
    '}%',
    '\\def\\adstratica@check@tcb@graphicsdir#1{%',
    '  \\def\\adstratica@tmp{#1}%',
    '  \\ifx\\adstratica@tmp\\@empty',
    '    \\let\\kvtcb@graphics@directory\\@empty',
    '  \\else',
    '    \\PackageError{adstratica}{Forbidden tcolorbox key: graphics directory}{}%',
    '  \\fi',
    '}%',
    '\\def\\adstratica@tcb@badlib#1{%',
    '  \\PackageError{adstratica}{Forbidden tcolorbox library: #1}{}%',
    '}%',
    '\\def\\adstratica@tcb@load@library#1#2{%',
    '  \\edef\\adstratica@curlib{#1}%',
    '  \\def\\adstratica@bad@a{minted}\\ifx\\adstratica@curlib\\adstratica@bad@a\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@b{external}\\ifx\\adstratica@curlib\\adstratica@bad@b\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@c{listings}\\ifx\\adstratica@curlib\\adstratica@bad@c\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@d{listingsutf8}\\ifx\\adstratica@curlib\\adstratica@bad@d\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@e{listings@core}\\ifx\\adstratica@curlib\\adstratica@bad@e\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@f{documentation}\\ifx\\adstratica@curlib\\adstratica@bad@f\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@g{pro@cessing}\\ifx\\adstratica@curlib\\adstratica@bad@g\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@h{most}\\ifx\\adstratica@curlib\\adstratica@bad@h\\adstratica@tcb@badlib{#1}\\fi',
    '  \\def\\adstratica@bad@i{all}\\ifx\\adstratica@curlib\\adstratica@bad@i\\adstratica@tcb@badlib{#1}\\fi',
    '  \\adstratica@orig@tcb@load@library{#1}{#2}%',
    '  \\adstratica@guard@tcb@all',
    '}%',
    '\\def\\adstratica@guard@tcb@all{%',
    '  \\@ifundefined{pgfkeys}{}{%',
    '    \\pgfkeys{%',
    '      /tcb/saveto/.code={\\adstratica@check@tcb@saveto{##1}},%',
    '      /tcb/saveto/.code={\\adstratica@check@tcb@saveto{##1}},%',
    '      /tcb/savelowerto/.code={\\adstratica@check@tcb@savelowerto{##1}},%',
    '      /tcb/tempfile/.code={\\adstratica@check@tcb@tempfile{##1}},%',
    '      /tcb/graphics directory/.code={\\adstratica@check@tcb@graphicsdir{##1}},%',
    '      /tcb/redirectlowerto/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: redirectlowerto}{}},%',
    '      /tcb/record/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: record}{}},%',
    '      /tcb/listing file/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: listing file}{}},%',
    '      /tcb/watermark graphics/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics}{}},%',
    '      /tcb/watermark graphics on/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics on}{}},%',
    '      /tcb/watermark graphics app/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics app}{}},%',
    '      /tcb/watermark graphics pre/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics pre}{}},%',
    '      /tcb/watermark graphics app on/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics app on}{}},%',
    '      /tcb/watermark graphics pre on/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: watermark graphics pre on}{}},%',
    '      /tcb/frame style image/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: frame style image}{}},%',
    '      /tcb/frame style tile/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: frame style tile}{}},%',
    '      /tcb/interior style image/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: interior style image}{}},%',
    '      /tcb/interior style tile/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: interior style tile}{}},%',
    '      /tcb/title style image/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: title style image}{}},%',
    '      /tcb/title style tile/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: title style tile}{}},%',
    '      /tcb/image comment/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: image comment}{}},%',
    '      /tcb/tcbimage comment/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: tcbimage comment}{}},%',
    '      /tcb/fill image/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: fill image}{}},%',
    '      /tcb/fill image*/.code={\\PackageError{adstratica}{Forbidden tcolorbox key: fill image*}{}},%',
    '      /tcb/library/minted/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: minted}{}},%',
    '      /tcb/library/external/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: external}{}},%',
    '      /tcb/library/listings/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: listings}{}},%',
    '      /tcb/library/listingsutf8/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: listingsutf8}{}},%',
    '      /tcb/library/listings@core/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: listings@core}{}},%',
    '      /tcb/library/documentation/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: documentation}{}},%',
    '      /tcb/library/pro@cessing/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: pro@cessing}{}},%',
    '      /tcb/library/most/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: most}{}},%',
    '      /tcb/library/all/.code={\\PackageError{adstratica}{Forbidden tcolorbox library: all}{}}%',
    '    }%',
    '  }%',
    '  \\@ifundefined{tcbverbatimwrite}{}{\\def\\tcbverbatimwrite{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbverbatimwrite}{}}}%',
    '  \\@ifundefined{tcb@lowerverbatim}{}{\\def\\tcb@lowerverbatim{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcb@lowerverbatim}{}}}%',
    '  \\@ifundefined{tcb@upperverbatim}{}{\\def\\tcb@upperverbatim{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcb@upperverbatim}{}}}%',
    '  \\@ifundefined{tcbwritetemp}{}{\\def\\tcbwritetemp{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbwritetemp}{}}}%',
    '  \\@ifundefined{tcbusetemp}{}{\\def\\tcbusetemp{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbusetemp}{}}}%',
    '  \\@ifundefined{tcbstartrecording}{}{\\def\\tcbstartrecording{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbstartrecording}{}}}%',
    '  \\@ifundefined{tcbstoprecording}{}{\\def\\tcbstoprecording{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbstoprecording}{}}}%',
    '  \\@ifundefined{tcbinputrecords}{}{\\def\\tcbinputrecords{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbinputrecords}{}}}%',
    '  \\@ifundefined{tcbinputlisting}{}{\\def\\tcbinputlisting{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbinputlisting}{}}}%',
    '  \\@ifundefined{tcbincludegraphics}{}{\\def\\tcbincludegraphics{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbincludegraphics}{}}}%',
    '  \\@ifundefined{tcbincludepdf}{}{\\def\\tcbincludepdf{\\PackageError{adstratica}{Forbidden tcolorbox macro: tcbincludepdf}{}}}%',
    '}%',
    '\\def\\adstratica@guard@tikzfill{%',
    '  \\@ifundefined{pgfkeys}{}{%',
    '    \\pgfkeys{%',
    '      /tikz/fill plain image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill plain image}{}},%',
    '      /tikz/fill plain image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill plain image*}{}},%',
    '      /tikz/fill stretch image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill stretch image}{}},%',
    '      /tikz/fill stretch image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill stretch image*}{}},%',
    '      /tikz/fill overzoom image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill overzoom image}{}},%',
    '      /tikz/fill overzoom image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill overzoom image*}{}},%',
    '      /tikz/fill zoom image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill zoom image}{}},%',
    '      /tikz/fill zoom image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill zoom image*}{}},%',
    '      /tikz/fill shrink image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill shrink image}{}},%',
    '      /tikz/fill shrink image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill shrink image*}{}},%',
    '      /tikz/fill tile image/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill tile image}{}},%',
    '      /tikz/fill tile image*/.code={\\PackageError{adstratica}{Forbidden tikzfill key: fill tile image*}{}}%',
    '    }%',
    '  }%',
    '}%',
    '\\def\\adstratica@guard@tikz{%',
    '  \\@ifundefined{pgfkeys}{}{%',
    '    \\pgfkeys{/tikz/raw gnuplot/.code={\\PackageError{adstratica}{Forbidden tikz key: raw gnuplot}{}}}%',
    '  }%',
    '  \\@ifundefined{tikz@plot@file}{}{\\def\\tikz@plot@file{\\PackageError{adstratica}{Forbidden TikZ plot source: file}{}}}%',
    '  \\@ifundefined{tikz@plot@function}{}{\\def\\tikz@plot@function{\\PackageError{adstratica}{Forbidden TikZ plot source: function}{}}}%',
    '  \\@ifundefined{pgfplotxyfile}{}{\\def\\pgfplotxyfile{\\PackageError{adstratica}{Forbidden plot source: file}{}}}%',
    '  \\@ifundefined{pgfplotgnuplot}{}{\\def\\pgfplotgnuplot{\\PackageError{adstratica}{Forbidden plot source: gnuplot}{}}}%',
    '}%',
    '\\def\\adstratica@guard@pgfplots{%',
    '  \\adstratica@guard@tikz',
    '  \\@ifundefined{pgfkeys}{}{%',
    '    \\pgfkeys{%',
    '      /pgfplots/patch table/.code={\\PackageError{adstratica}{Forbidden pgfplots key: patch table}{}},%',
    '      /pgfplots/patch table with point meta/.code={\\PackageError{adstratica}{Forbidden pgfplots key: patch table with point meta}{}},%',
    '      /pgfplots/patch table with individual point meta/.code={\\PackageError{adstratica}{Forbidden pgfplots key: patch table with individual point meta}{}},%',
    '      /pgfplots/xticklabels from table/.code={\\PackageError{adstratica}{Forbidden pgfplots key: xticklabels from table}{}},%',
    '      /pgfplots/yticklabels from table/.code={\\PackageError{adstratica}{Forbidden pgfplots key: yticklabels from table}{}},%',
    '      /pgfplots/zticklabels from table/.code={\\PackageError{adstratica}{Forbidden pgfplots key: zticklabels from table}{}},%',
    '      /pgfplots/plot graphics/.code={\\PackageError{adstratica}{Forbidden pgfplots key: plot graphics}{}},%',
    '      /pgfplots/plot graphics/src/.code={\\PackageError{adstratica}{Forbidden pgfplots key: plot graphics/src}{}},%',
    '      /pgfplots/plot graphics/includegraphics/.code={\\PackageError{adstratica}{Forbidden pgfplots key: plot graphics/includegraphics}{}},%',
    '      /pgfplots/plot graphics/includegraphics cmd/.code={\\PackageError{adstratica}{Forbidden pgfplots key: plot graphics/includegraphics cmd}{}},%',
    '      /pgfplots/raw gnuplot/.code={\\PackageError{adstratica}{Forbidden pgfplots key: raw gnuplot}{}},%',
    '      /pgfplots/translate gnuplot/.code={\\PackageError{adstratica}{Forbidden pgfplots key: translate gnuplot}{}},%',
    '      /pgfplots/gnuplot writes logscale/.code={\\PackageError{adstratica}{Forbidden pgfplots key: gnuplot writes logscale}{}}%',
    '    }%',
    '  }%',
    '  \\@ifundefined{pgfplots@addplotimpl@table}{}{\\def\\pgfplots@addplotimpl@table{\\PackageError{adstratica}{Forbidden pgfplots plot source: table}{}}}%',
    '  \\@ifundefined{pgfplots@addplotimpl@file}{}{\\def\\pgfplots@addplotimpl@file{\\PackageError{adstratica}{Forbidden pgfplots plot source: file}{}}}%',
    '  \\@ifundefined{pgfplots@addplotimpl@graphics}{}{\\def\\pgfplots@addplotimpl@graphics{\\PackageError{adstratica}{Forbidden pgfplots plot source: graphics}{}}}%',
    '  \\@ifundefined{pgfplots@addplotimpl@shell}{}{\\def\\pgfplots@addplotimpl@shell{\\PackageError{adstratica}{Forbidden pgfplots plot source: shell}{}}}%',
    '  \\@ifundefined{pgfplots@addplotimpl@gnuplot}{}{\\def\\pgfplots@addplotimpl@gnuplot{\\PackageError{adstratica}{Forbidden pgfplots plot source: gnuplot}{}}}%',
    '  \\@ifundefined{pgfplots@addplotimpl@function}{}{\\def\\pgfplots@addplotimpl@function{\\PackageError{adstratica}{Forbidden pgfplots plot source: function}{}}}%',
    '  \\@ifundefined{pgfplotstableread}{}{\\def\\pgfplotstableread{\\PackageError{adstratica}{Forbidden pgfplots macro: pgfplotstableread}{}}}%',
    '  \\@ifundefined{pgfplotstablesort}{}{\\def\\pgfplotstablesort{\\PackageError{adstratica}{Forbidden pgfplots macro: pgfplotstablesort}{}}}%',
    '  \\@ifundefined{pgfplotstabletranspose}{}{\\def\\pgfplotstabletranspose{\\PackageError{adstratica}{Forbidden pgfplots macro: pgfplotstabletranspose}{}}}%',
    '  \\@ifundefined{pgfplotstablecreatecol}{}{\\def\\pgfplotstablecreatecol{\\PackageError{adstratica}{Forbidden pgfplots macro: pgfplotstablecreatecol}{}}}%',
    '}%',
    '\\def\\adstratica@guard@listings{%',
    '  \\@ifundefined{lst@BeginWriteFile}{}{\\def\\lst@BeginWriteFile{\\PackageError{adstratica}{Forbidden listings macro: lst@BeginWriteFile}{}}}%',
    '  \\@ifundefined{lst@BeginAlsoWriteFile}{}{\\def\\lst@BeginAlsoWriteFile{\\PackageError{adstratica}{Forbidden listings macro: lst@BeginAlsoWriteFile}{}}}%',
    '  \\@ifundefined{lstinputlisting}{}{\\def\\lstinputlisting{\\PackageError{adstratica}{Forbidden listings macro: lstinputlisting}{}}}%',
    '}%',
    '\\AddToHook{package/minted/before}{\\PackageError{adstratica}{Forbidden package: minted}{}}%',
    '\\AddToHook{package/tikz/after}{\\adstratica@guard@tikz}%',
    '\\AddToHook{package/tikzfill.image/after}{\\adstratica@guard@tikzfill}%',
    '\\AddToHook{package/pgfplots/after}{\\adstratica@guard@pgfplots}%',
    '\\AddToHook{package/listings/after}{\\adstratica@guard@listings}%',
    '\\AddToHook{package/tcolorbox/after}{%',
    '  \\@ifundefined{tcb@load@library}{}{%',
    '    \\let\\adstratica@orig@tcb@load@library\\tcb@load@library',
    '    \\let\\tcb@load@library\\adstratica@tcb@load@library',
    '  }%',
    '  \\adstratica@guard@tcb@all',
    '}%',
    '\\AddToHook{begindocument/before}{%',
    '  \\adstratica@guard@tikz',
    '  \\adstratica@guard@tikzfill',
    '  \\adstratica@guard@pgfplots',
    '  \\adstratica@guard@listings',
    '  \\adstratica@guard@tcb@all',
    '}%',
    '\\makeatother',
  ].join('\n');
}

function injectRuntimeTexGuard(texSource: string): string {
  const guardBlock = buildRuntimeTexGuard();
  const docClassEnd = findDocumentClassEnd(texSource);
  if (docClassEnd !== null) {
    return `${texSource.slice(0, docClassEnd)}\n${guardBlock}${texSource.slice(docClassEnd)}`;
  }
  return `${guardBlock}\n${texSource}`;
}

function injectLuaGuard(texSource: string): string {
  const docClassEnd = findDocumentClassEnd(texSource);
  if (docClassEnd !== null) {
    return `${texSource.slice(0, docClassEnd)}\n\\directlua{dofile("luaguard.lua")}${texSource.slice(docClassEnd)}`;
  }
  return `\\directlua{dofile("luaguard.lua")}\n${texSource}`;
}

function buildTexCommand(
  engine: LatexEngine,
  workDir: string,
  texmfVarDir: string,
  useBwrap: boolean,
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const engineBin = `/usr/bin/${engine}`;
  const engineArgs =
    engine === 'lualatex'
      ? ['--no-shell-escape', '--safer', '-interaction=nonstopmode', '-halt-on-error', 'doc.tex']
      : ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', 'doc.tex'];

  const baseEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: workDir,
    TEXMFVAR: texmfVarDir,
    openin_any: 'p',
    openout_any: 'p',
    shell_escape: 'f',
  };

  if (!useBwrap) {
    return { command: engineBin, args: engineArgs, env: baseEnv };
  }

  const bwrapArgs: string[] = [
    '--unshare-all',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', '/work',
    '--setenv', 'TEXMFVAR', '/work/.texmf-var',
    '--setenv', 'openin_any', 'p',
    '--setenv', 'openout_any', 'p',
    '--setenv', 'shell_escape', 'f',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind-try', '/etc/texmf', '/etc/texmf',
    '--ro-bind-try', '/var/lib/texmf', '/var/lib/texmf',
    '--ro-bind-try', '/etc/fonts', '/etc/fonts',
    '--ro-bind-try', '/var/cache/fontconfig', '/var/cache/fontconfig',
    '--ro-bind-try', '/etc/paperspecs', '/etc/paperspecs',
    '--ro-bind-try', '/etc/papersize', '/etc/papersize',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib', '/lib64',
    '--proc', '/proc',
    '--dev', '/dev',
    '--size', '67108864', '--tmpfs', '/tmp',
    '--bind', workDir, '/work',
    '--chdir', '/work',
    '--',
    '/usr/bin/prlimit',
    '--fsize=67108864',
    '--',
    engineBin,
    ...engineArgs,
  ];

  return { command: '/usr/bin/bwrap', args: bwrapArgs, env: baseEnv };
}

export async function compileLatex(
  db: DatabaseSync,
  req: LatexCompileRequest,
  options?: { timeoutMs?: number },
): Promise<{ statusCode: number; result: LatexCompileResponse }> {
  const engine: LatexEngine = req.engine ?? 'pdflatex';
  const preamble = req.preamble ?? '';
  const body = (req.body ?? req.source ?? '').trim();
  const outputFormat: LatexOutputFormat = req.outputFormat ?? 'svg';

  if (!body) {
    return {
      statusCode: 400,
      result: {
        ok: false,
        outputBase64: null,
        mimeType: 'text/plain',
        log: 'LaTeX body/source is required',
        error: 'LaTeX body/source is required',
        code: 'EMPTY_LATEX_SOURCE',
      },
    };
  }

  const forbidden = detectForbiddenTexPrimitive(`${preamble}\n${body}`);
  if (forbidden) {
    return {
      statusCode: 422,
      result: {
        ok: false,
        outputBase64: null,
        mimeType: 'text/plain',
        log: forbidden,
        error: forbidden,
        code: 'FORBIDDEN_TEX_PRIMITIVE',
      },
    };
  }

  const useBwrap = process.env.ADSTRATICA_TEX_USE_BWRAP !== '0' && fs.existsSync('/usr/bin/bwrap');
  const cacheKey = crypto
    .createHash('sha256')
    .update(
      `v4\0${engine}\0${useBwrap ? 'bwrap=1' : 'bwrap=0'}\0${preamble}\0${body}\0${outputFormat}`,
      'utf8',
    )
    .digest('hex');

  const cachedRow = db
    .prepare(
      `SELECT mime_type, artifact_base64, log
       FROM mindspace_latex_cache
       WHERE cache_key = ?`,
    )
    .get(cacheKey) as { mime_type: string; artifact_base64: string; log: string } | undefined;

  if (cachedRow) {
    const svg =
      outputFormat === 'svg'
        ? Buffer.from(cachedRow.artifact_base64, 'base64').toString('utf8')
        : null;
    return {
      statusCode: 200,
      result: {
        ok: true,
        svg,
        dataBase64: cachedRow.artifact_base64,
        pdfBase64: outputFormat === 'pdf' ? cachedRow.artifact_base64 : null,
        pngBase64: outputFormat === 'png' ? cachedRow.artifact_base64 : null,
        outputBase64: cachedRow.artifact_base64,
        mimeType: cachedRow.mime_type,
        log: cachedRow.log,
        cached: true,
      },
    };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-tex-'));
  fs.chmodSync(workDir, 0o700);
  const texmfVarDir = path.join(workDir, '.texmf-var');
  fs.mkdirSync(texmfVarDir, { recursive: true });
  try {
    let texSource = buildTexDocument(preamble, body);
    texSource = injectRuntimeTexGuard(texSource);
    if (engine === 'lualatex') {
      fs.writeFileSync(
        path.join(workDir, 'luaguard.lua'),
        buildLuaGuardScript(useBwrap ? '/work' : workDir),
        'utf8',
      );
      texSource = injectLuaGuard(texSource);
    }
    fs.writeFileSync(path.join(workDir, 'doc.tex'), texSource, 'utf8');

    const timeoutMs = options?.timeoutMs ?? (engine === 'lualatex' ? 22_000 : 10_000);
    const cmd = buildTexCommand(engine, workDir, texmfVarDir, useBwrap);

    const compileRun = await runProcessWithTimeout(cmd.command, cmd.args, {
      cwd: workDir,
      env: cmd.env,
      timeoutMs,
    });

    const logPath = path.join(workDir, 'doc.log');
    const fullTexLog = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, 'utf8')
      : [compileRun.stdout, compileRun.stderr].filter(Boolean).join('\n');
    const texLog = fullTexLog.slice(0, 32_768);

    if (compileRun.timedOut) {
      return {
        statusCode: 408,
        result: {
          ok: false,
          outputBase64: null,
          mimeType: 'text/plain',
          log: texLog || 'LaTeX compilation timed out',
          error: 'LaTeX compilation timed out',
          code: 'LATEX_TIMEOUT',
        },
      };
    }

    const pdfPath = path.join(workDir, 'doc.pdf');
    if (compileRun.exitCode !== 0 || !fs.existsSync(pdfPath)) {
      const runtimeGuardBlocked = fullTexLog.includes('Package adstratica Error:');
      return {
        statusCode: 422,
        result: {
          ok: false,
          outputBase64: null,
          mimeType: 'text/plain',
          log: texLog || compileRun.stderr || 'LaTeX compilation failed',
          error: runtimeGuardBlocked
            ? 'Forbidden TeX primitive or key blocked by runtime guard'
            : 'LaTeX compilation failed',
          code: runtimeGuardBlocked ? 'FORBIDDEN_TEX_PRIMITIVE' : 'LATEX_COMPILE_ERROR',
        },
      };
    }

    let artifactBuffer: Buffer;
    let mimeType: string;
    let svgText: string | null = null;

    if (outputFormat === 'pdf') {
      artifactBuffer = fs.readFileSync(pdfPath);
      mimeType = 'application/pdf';
    } else if (outputFormat === 'png') {
      const pngBase = path.join(workDir, 'doc_out');
      const conv = await runProcessWithTimeout(
        '/usr/bin/pdftocairo',
        ['-png', '-singlefile', '-r', '150', pdfPath, pngBase],
        { cwd: workDir, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 },
      );
      const pngPath = `${pngBase}.png`;
      if (conv.exitCode !== 0 || !fs.existsSync(pngPath)) {
        return {
          statusCode: 422,
          result: {
            ok: false,
            outputBase64: null,
            mimeType: 'text/plain',
            log: `${texLog}\n${conv.stderr}`.trim(),
            error: 'Failed to convert PDF to PNG',
            code: 'LATEX_CONVERT_ERROR',
          },
        };
      }
      artifactBuffer = fs.readFileSync(pngPath);
      mimeType = 'image/png';
    } else {
      const svgPath = path.join(workDir, 'doc.svg');
      const conv = await runProcessWithTimeout(
        '/usr/bin/pdftocairo',
        ['-svg', pdfPath, svgPath],
        { cwd: workDir, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 },
      );
      if (conv.exitCode !== 0 || !fs.existsSync(svgPath)) {
        return {
          statusCode: 422,
          result: {
            ok: false,
            outputBase64: null,
            mimeType: 'text/plain',
            log: `${texLog}\n${conv.stderr}`.trim(),
            error: 'Failed to convert PDF to SVG',
            code: 'LATEX_CONVERT_ERROR',
          },
        };
      }
      svgText = fs.readFileSync(svgPath, 'utf8');
      artifactBuffer = Buffer.from(svgText, 'utf8');
      mimeType = 'image/svg+xml';
    }

    const artifactBase64 = artifactBuffer.toString('base64');

    db.prepare(
      `INSERT OR REPLACE INTO mindspace_latex_cache
         (cache_key, engine, output_format, mime_type, artifact_base64, log, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(cacheKey, engine, outputFormat, mimeType, artifactBase64, texLog, Date.now());

    return {
      statusCode: 200,
      result: {
        ok: true,
        svg: svgText,
        dataBase64: artifactBase64,
        pdfBase64: outputFormat === 'pdf' ? artifactBase64 : null,
        pngBase64: outputFormat === 'png' ? artifactBase64 : null,
        outputBase64: artifactBase64,
        mimeType,
        log: texLog,
        cached: false,
      },
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
