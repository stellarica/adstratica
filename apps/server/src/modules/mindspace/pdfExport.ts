import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import katex from 'katex';
import { Marked } from 'marked';
import type {
  FloatingZNote,
  MindspaceEdge,
  MindspaceNode,
  PdfExportRequest,
  VectorStroke,
} from '@adstratica/shared';
import {
  ADSTRATICA_DIAGRAM_FENCE,
  parseDiagramJson,
  renderDiagramToSvgString,
} from '@adstratica/shared';
import type { VaultService } from '../../vault/syncService.js';
import { resolveServerConfig } from '../../config.js';
import { compileLatex } from './latex.js';
import { detectManimSceneName, resolveManimPosterSnapshot } from './manim.js';
import { MindspaceError, type MindspaceService } from './service.js';

const require = createRequire(import.meta.url);

let cachedKatexCss: string | null = null;
function loadLocalKatexCss(): string {
  if (cachedKatexCss !== null) return cachedKatexCss;
  try {
    const cssPath = require.resolve('katex/dist/katex.min.css');
    const fontsDir = path.join(path.dirname(cssPath), 'fonts');
    let css = fs.readFileSync(cssPath, 'utf8');
    // Strip .woff and .ttf fallback URLs so Chromium never attempts file: font loads under font-src data:
    css = css.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\(["'][^"']+["']\)/g, '');
    css = css.replace(/url\(fonts\/([^)]+\.woff2)\)/g, (_m, filename: string) => {
      const fontPath = path.join(fontsDir, path.basename(filename));
      try {
        const b64 = fs.readFileSync(fontPath).toString('base64');
        return `url(data:font/woff2;base64,${b64})`;
      } catch {
        return 'url(data:font/woff2;base64,)';
      }
    });
    cachedKatexCss = css;
  } catch {
    cachedKatexCss = '';
  }
  return cachedKatexCss;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  colon: ':',
  tab: '\t',
  newline: '\n',
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '';
      }
      return String.fromCodePoint(cp);
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '';
      }
      return String.fromCodePoint(cp);
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => {
      return NAMED_HTML_ENTITIES[name.toLowerCase()] ?? full;
    });
}

function sanitizeHref(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const decoded = decodeHtmlEntities(raw).trim();
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '');
  if (!compact || compact.startsWith('//')) return null;
  if (compact.startsWith('#')) {
    return decoded.replace(/[\u0000-\u001f\u007f]+/g, '');
  }
  if (/^(?:https?|mailto):/i.test(compact)) {
    return decoded.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  }
  return null;
}

function sanitizeImageSrc(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = decodeHtmlEntities(raw).replace(/[\u0000-\u0020\u007f]+/g, '');
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
    return cleaned;
  }
  return null;
}

const JSON_CANVAS_PRESET_COLORS: Record<string, string> = {
  '1': '#ef4444',
  '2': '#f97316',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#06b6d4',
  '6': '#a855f7',
};

function sanitizeCssColor(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (JSON_CANVAS_PRESET_COLORS[trimmed]) {
    return JSON_CANVAS_PRESET_COLORS[trimmed];
  }
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-zA-Z]{1,24}$/.test(trimmed)) {
    return trimmed;
  }
  if (
    /^rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (
    /^hsla?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return fallback;
}

const ALLOWED_HTML_TAGS = new Set([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'u',
  'sub',
  'sup',
  'kbd',
  'mark',
  'small',
  'a',
  'img',
  'input',
]);

const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'input']);
const DROP_CONTENT_HTML_TAGS = new Set([
  'script',
  'style',
  'svg',
  'math',
  'noscript',
  'template',
  'title',
  'xmp',
  'textarea',
]);

function sanitizeHtmlAllowlist(html: string): string {
  const len = html.length;
  let i = 0;
  const out: string[] = [];

  while (i < len) {
    const ch = html[i]!;
    if (ch !== '<') {
      out.push(ch);
      i++;
      continue;
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Declaration / PI <!...> or <?...>
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </tag...>
    if (html[i + 1] === '/') {
      const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/.exec(html.slice(i));
      if (!closeMatch) {
        out.push('&lt;');
        i++;
        continue;
      }
      const tag = closeMatch[1]!.toLowerCase();
      const gt = html.indexOf('>', i + closeMatch[0].length);
      i = gt === -1 ? len : gt + 1;
      if (ALLOWED_HTML_TAGS.has(tag) && !VOID_HTML_TAGS.has(tag)) {
        out.push(`</${tag}>`);
      }
      continue;
    }

    // Opening tag <tag ...>
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/.exec(html.slice(i));
    if (!openMatch) {
      out.push('&lt;');
      i++;
      continue;
    }

    const tag = openMatch[1]!.toLowerCase();
    let pos = i + openMatch[0].length;
    const attrs = new Map<string, string>();

    while (pos < len) {
      // HTML5 treats whitespace and '/' outside quotes as attribute separators
      while (pos < len && (html[pos] === ' ' || html[pos] === '\t' || html[pos] === '\n' || html[pos] === '\r' || html[pos] === '\f' || html[pos] === '/')) {
        pos++;
      }
      if (pos >= len) break;
      if (html[pos] === '>') {
        pos++;
        break;
      }

      const nameStart = pos;
      while (
        pos < len &&
        html[pos] !== '=' &&
        html[pos] !== '/' &&
        html[pos] !== '>' &&
        html[pos] !== ' ' &&
        html[pos] !== '\t' &&
        html[pos] !== '\n' &&
        html[pos] !== '\r' &&
        html[pos] !== '\f'
      ) {
        pos++;
      }
      const attrName = html.slice(nameStart, pos).toLowerCase();

      while (pos < len && (html[pos] === ' ' || html[pos] === '\t' || html[pos] === '\n' || html[pos] === '\r' || html[pos] === '\f')) {
        pos++;
      }

      let attrVal = '';
      if (pos < len && html[pos] === '=') {
        pos++;
        while (pos < len && (html[pos] === ' ' || html[pos] === '\t' || html[pos] === '\n' || html[pos] === '\r' || html[pos] === '\f')) {
          pos++;
        }
        if (pos < len && (html[pos] === '"' || html[pos] === "'")) {
          const quote = html[pos]!;
          pos++;
          const valStart = pos;
          while (pos < len && html[pos] !== quote) {
            pos++;
          }
          attrVal = html.slice(valStart, pos);
          if (pos < len && html[pos] === quote) {
            pos++;
          }
        } else {
          const valStart = pos;
          while (
            pos < len &&
            html[pos] !== '>' &&
            html[pos] !== ' ' &&
            html[pos] !== '\t' &&
            html[pos] !== '\n' &&
            html[pos] !== '\r' &&
            html[pos] !== '\f'
          ) {
            pos++;
          }
          attrVal = html.slice(valStart, pos);
        }
      }

      if (attrName && !attrs.has(attrName)) {
        attrs.set(attrName, attrVal);
      }
    }

    i = pos;

    if (DROP_CONTENT_HTML_TAGS.has(tag)) {
      const closeRe = new RegExp(`</${tag}(?=[\\s/>]|$)`, 'i');
      const rest = html.slice(i);
      const cm = closeRe.exec(rest);
      if (!cm) {
        i = len;
      } else {
        const gt = html.indexOf('>', i + cm.index + cm[0].length);
        i = gt === -1 ? len : gt + 1;
      }
      continue;
    }

    if (!ALLOWED_HTML_TAGS.has(tag)) {
      continue;
    }

    if (tag === 'img') {
      const safeSrc = sanitizeImageSrc(attrs.get('src'));
      if (!safeSrc) continue;
      const parts = [`src="${escapeHtml(safeSrc)}"`];
      if (attrs.has('alt')) parts.push(`alt="${escapeHtml(decodeHtmlEntities(attrs.get('alt') ?? ''))}"`);
      if (attrs.has('title')) parts.push(`title="${escapeHtml(decodeHtmlEntities(attrs.get('title') ?? ''))}"`);
      out.push(`<img ${parts.join(' ')}>`);
      continue;
    }

    if (tag === 'input') {
      const typeVal = decodeHtmlEntities(attrs.get('type') ?? '').trim().toLowerCase();
      if (typeVal !== 'checkbox') continue;
      const checked = attrs.has('checked') ? ' checked' : '';
      out.push(`<input type="checkbox" disabled${checked}>`);
      continue;
    }

    if (tag === 'a') {
      const parts: string[] = [];
      const safeHref = sanitizeHref(attrs.get('href'));
      if (safeHref) parts.push(`href="${escapeHtml(safeHref)}"`);
      if (attrs.has('title')) parts.push(`title="${escapeHtml(decodeHtmlEntities(attrs.get('title') ?? ''))}"`);
      out.push(parts.length > 0 ? `<a ${parts.join(' ')}>` : '<a>');
      continue;
    }

    if (tag === 'th' || tag === 'td') {
      const parts: string[] = [];
      const colspan = attrs.get('colspan')?.trim() ?? '';
      const rowspan = attrs.get('rowspan')?.trim() ?? '';
      const align = attrs.get('align')?.trim().toLowerCase() ?? '';
      if (/^[1-9]\d{0,1}$/.test(colspan)) parts.push(`colspan="${colspan}"`);
      if (/^[1-9]\d{0,1}$/.test(rowspan)) parts.push(`rowspan="${rowspan}"`);
      if (/^(?:left|center|right)$/.test(align)) parts.push(`align="${align}"`);
      out.push(parts.length > 0 ? `<${tag} ${parts.join(' ')}>` : `<${tag}>`);
      continue;
    }

    if (tag === 'ol') {
      const start = attrs.get('start')?.trim() ?? '';
      out.push(/^-?\d{1,4}$/.test(start) ? `<ol start="${start}">` : '<ol>');
      continue;
    }

    if (tag === 'code') {
      const cls = attrs.get('class') ?? '';
      const safeTokens = cls
        .split(/\s+/)
        .filter((tok) => /^language-[a-zA-Z0-9_+-]{1,32}$/.test(tok));
      out.push(safeTokens.length > 0 ? `<code class="${safeTokens.join(' ')}">` : '<code>');
      continue;
    }

    out.push(`<${tag}>`);
  }

  return out.join('');
}

const pdfMarked = new Marked({
  gfm: true,
  breaks: true,
  async: false,
  renderer: {
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safeHref = sanitizeHref(href);
      if (!safeHref) {
        return `<span>${text}</span>`;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(safeHref)}"${titleAttr}>${text}</a>`;
    },
    image({ href, title, text }) {
      const safeSrc = sanitizeImageSrc(href);
      if (!safeSrc) {
        return '';
      }
      const altAttr = ` alt="${escapeHtml(text ?? '')}"`;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(safeSrc)}"${altAttr}${titleAttr} />`;
    },
    html({ text }) {
      return sanitizeHtmlAllowlist(text);
    },
  },
});

function renderManimSnapshotHtml(
  dataDir: string,
  opts: { code: string; cacheKey?: string | null; sceneName?: string | null },
): string {
  const trimmedCode = opts.code.replace(/\r?\n$/, '');
  const snapshot =
    resolveManimPosterSnapshot(dataDir, { cacheKey: opts.cacheKey, code: trimmedCode }) ??
    (trimmedCode !== opts.code
      ? resolveManimPosterSnapshot(dataDir, { cacheKey: null, code: opts.code })
      : null);
  const sceneLabel =
    snapshot?.sceneName || opts.sceneName || detectManimSceneName(trimmedCode) || 'Manim Scene';

  if (snapshot && /^[A-Za-z0-9+/=]+$/.test(snapshot.pngBase64)) {
    return `<div class="manim-pdf-card">
      <div class="manim-pdf-caption">Manim Animation Snapshot · ${escapeHtml(sceneLabel)} (${escapeHtml(snapshot.quality)}/${escapeHtml(snapshot.format)})</div>
      <img src="data:image/png;base64,${snapshot.pngBase64}" alt="Manim snapshot: ${escapeHtml(sceneLabel)}" />
    </div>`;
  }

  return `<div class="code-card"><div class="code-lang">manim · ${escapeHtml(sceneLabel)} (not yet rendered)</div><pre><code>${escapeHtml(trimmedCode)}</code></pre></div>`;
}

async function renderMarkdownSafeForPdf(
  db: DatabaseSync,
  markdown: string,
  dataDir: string,
): Promise<string> {
  const placeholders: Array<{ token: string; html: string }> = [];
  let idx = 0;
  const makeToken = (prefix: string) => `XADS${prefix}${idx++}X${crypto.randomBytes(8).toString('hex')}X`;

  // 1. Extract fenced code blocks (NEVER execute code!)
  let working = markdown.replace(
    /(`{3,})([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\1/g,
    (_m, _fence: string, langRaw: string, codeRaw: string) => {
      const lang = (langRaw || 'text').trim().toLowerCase();
      const token = makeToken('CODE');
      if (lang === 'latex-live' || lang === 'tex') {
        // Placeholder resolved below using read-only TeX Live typesetting
        placeholders.push({ token, html: `__LATEX_LIVE__:${codeRaw}` });
      } else if (lang === 'manim') {
        // Never execute Manim during PDF export; embed cached poster PNG snapshot if available
        placeholders.push({
          token,
          html: renderManimSnapshotHtml(dataDir, { code: codeRaw }),
        });
      } else if (lang === ADSTRATICA_DIAGRAM_FENCE) {
        const parsed = parseDiagramJson(codeRaw);
        if (parsed.ok) {
          const svg = renderDiagramToSvgString(parsed.doc);
          const diagHtml = `<div class="adstratica-diagram-pdf"><div class="adstratica-diagram-caption">${escapeHtml(parsed.doc.title)}</div>${svg}</div>`;
          placeholders.push({ token, html: diagHtml });
        } else {
          const codeHtml = `<div class="code-card"><div class="code-lang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(codeRaw.replace(/\n$/, ''))}</code></pre></div>`;
          placeholders.push({ token, html: codeHtml });
        }
      } else {
        const codeHtml = `<div class="code-card"><div class="code-lang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(codeRaw.replace(/\n$/, ''))}</code></pre></div>`;
        placeholders.push({ token, html: codeHtml });
      }
      return `\n\n${token}\n\n`;
    },
  );

  // Resolve any latex-live placeholders via cache or safe TeX Live SVG
  for (const item of placeholders) {
    if (item.html.startsWith('__LATEX_LIVE__:')) {
      const texBody = item.html.slice('__LATEX_LIVE__:'.length);
      try {
        const compiled = await compileLatex(db, {
          engine: 'pdflatex',
          body: texBody,
          outputFormat: 'svg',
        });
        if (compiled.result.ok && (compiled.result.outputBase64 || compiled.result.svg)) {
          const b64 =
            compiled.result.outputBase64 ??
            (compiled.result.svg ? Buffer.from(compiled.result.svg, 'utf8').toString('base64') : '');
          if (b64 && /^[A-Za-z0-9+/=]+$/.test(b64)) {
            item.html = `<div class="texlive-svg"><img src="data:image/svg+xml;base64,${b64}" alt="TeX Live output" /></div>`;
          } else {
            item.html = `<pre class="code-card"><code>${escapeHtml(texBody)}</code></pre>`;
          }
        } else {
          item.html = `<pre class="code-card"><code>${escapeHtml(texBody)}</code></pre>`;
        }
      } catch {
        item.html = `<pre class="code-card"><code>${escapeHtml(texBody)}</code></pre>`;
      }
    }
  }

  // 2. Extract inline code spans so $ inside `...` is untouched
  working = working.replace(/`([^`\n]+)`/g, (_m, codeSpan: string) => {
    const token = makeToken('INLINE');
    placeholders.push({ token, html: `<code>${escapeHtml(codeSpan)}</code>` });
    return token;
  });

  // 3. Extract display math $$...$$
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    const token = makeToken('MATHD');
    const rendered = katex.renderToString(expr.trim(), {
      displayMode: true,
      throwOnError: false,
      strict: false,
      trust: false,
    });
    placeholders.push({ token, html: `<div class="math-display">${rendered}</div>` });
    return `\n\n${token}\n\n`;
  });

  // 4. Extract inline math $...$ (avoid false positives on currency like "$450.000 y $500.000")
  working = working.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\\|\s)\$(?!\d)/g, (_m, expr: string) => {
    const token = makeToken('MATHI');
    const rendered = katex.renderToString(expr.trim(), {
      displayMode: false,
      throwOnError: false,
      strict: false,
      trust: false,
    });
    placeholders.push({ token, html: rendered });
    return token;
  });

  // 5. Render [[Wikilinks]]
  working = working.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => {
    const label = (alias ?? target).trim();
    const token = makeToken('WIKI');
    placeholders.push({ token, html: `<span class="wikilink">${escapeHtml(label)}</span>` });
    return token;
  });

  let html = sanitizeHtmlAllowlist(pdfMarked.parse(working) as string);

  for (const item of placeholders) {
    html = html.split(item.token).join(item.html);
  }

  return html;
}

function renderLayerDiagramSvg(
  nodes: MindspaceNode[],
  edges: MindspaceEdge[],
  drawings: VectorStroke[],
): string {
  if (nodes.length === 0 && drawings.length === 0) {
    return '';
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    if (
      Number.isFinite(n.x) &&
      Number.isFinite(n.y) &&
      Number.isFinite(n.width) &&
      Number.isFinite(n.height)
    ) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
  }
  for (const d of drawings) {
    for (const p of d.points) {
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    minX = 0;
    minY = 0;
    maxX = 800;
    maxY = 400;
  }

  const pad = 40;
  const vx = minX - pad;
  const vy = minY - pad;
  const vw = Math.max(200, maxX - minX + pad * 2);
  const vh = Math.max(120, maxY - minY + pad * 2);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  const edgeSvgs = edges
    .map((e) => {
      const from = nodeById.get(e.fromNode);
      const to = nodeById.get(e.toNode);
      if (!from || !to) return '';
      const x1 = from.x + from.width / 2;
      const y1 = from.y + from.height / 2;
      const x2 = to.x + to.width / 2;
      const y2 = to.y + to.height / 2;
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
        return '';
      }
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const strokeColor = sanitizeCssColor(e.color, '#64748b');
      return `
        <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${escapeHtml(strokeColor)}" stroke-width="2" marker-end="url(#arrow)" />
        ${e.label ? `<text x="${mx}" y="${my - 6}" font-size="11" fill="#334155" text-anchor="middle">${escapeHtml(e.label)}</text>` : ''}
      `;
    })
    .join('');

  const nodeSvgs = nodes
    .map((n) => {
      if (
        !Number.isFinite(n.x) ||
        !Number.isFinite(n.y) ||
        !Number.isFinite(n.width) ||
        !Number.isFinite(n.height)
      ) {
        return '';
      }
      const cal = n.calendarEvent;
      const diag = n.diagramDoc;
      const title = (
        cal?.title ||
        diag?.title ||
        n.label ||
        n.file ||
        n.text.split('\n')[0] ||
        n.id
      )
        .replace(/^#+\s*/, '')
        .slice(0, 38);
      if (n.extra?.adstraticaKind === 'manim') {
        const stroke = sanitizeCssColor(n.color, '#7c3aed');
        const sceneMeta =
          (typeof n.extra?.manimSceneName === 'string' && n.extra.manimSceneName) ||
          detectManimSceneName(n.text) ||
          'Manim Scene';
        return `
        <rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="#f5f3ff" stroke="${escapeHtml(stroke)}" stroke-width="1.8" />
        <text x="${n.x + 12}" y="${n.y + 18}" font-size="9" font-weight="700" fill="#6d28d9">[MANIM] ANIMATION</text>
        <text x="${n.x + 12}" y="${n.y + 34}" font-size="12" font-weight="600" fill="#0f172a">${escapeHtml(title)}</text>
        ${n.height >= 56 ? `<text x="${n.x + 12}" y="${n.y + 50}" font-size="10" fill="#475569">${escapeHtml(sceneMeta.slice(0, 38))}</text>` : ''}
      `;
      }
      if (diag || n.extra?.adstraticaKind === 'diagram') {
        const stroke = sanitizeCssColor(n.color, '#0891b2');
        const meta = diag
          ? `${diag.nodes.length} shapes · ${diag.connectors.length} connectors`
          : 'IT Diagram';
        return `
        <rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="#ecfeff" stroke="${escapeHtml(stroke)}" stroke-width="1.8" />
        <text x="${n.x + 12}" y="${n.y + 18}" font-size="9" font-weight="700" fill="#0e7490">[DIAGRAM] IT ARCHITECTURE</text>
        <text x="${n.x + 12}" y="${n.y + 34}" font-size="12" font-weight="600" fill="#0f172a">${escapeHtml(title)}</text>
        ${n.height >= 56 ? `<text x="${n.x + 12}" y="${n.y + 50}" font-size="10" fill="#475569">${escapeHtml(meta)}</text>` : ''}
      `;
      }
      if (cal) {
        const stroke = cal.isArchived
          ? '#94a3b8'
          : sanitizeCssColor(cal.colorHex ?? n.color, '#4f46e5');
        const fill = cal.isArchived ? '#f1f5f9' : '#eef2ff';
        const dash = cal.isArchived ? ' stroke-dasharray="4 3"' : '';
        const dateMeta = [
          cal.startDateIso,
          cal.isAllDay
            ? 'All day'
            : cal.startTimeText
              ? `${cal.startTimeText}${cal.endTimeText ? `-${cal.endTimeText}` : ''}`
              : '',
          cal.completed ? 'DONE' : '',
        ]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 42);
        return `
        <rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="${fill}" stroke="${escapeHtml(stroke)}" stroke-width="1.8"${dash} />
        <text x="${n.x + 12}" y="${n.y + 18}" font-size="9" font-weight="700" fill="#4338ca">[CAL] ${escapeHtml(cal.badgeLabel.slice(0, 32))}</text>
        <text x="${n.x + 12}" y="${n.y + 34}" font-size="12" font-weight="600" fill="#0f172a">${escapeHtml(title)}</text>
        ${n.height >= 56 && dateMeta ? `<text x="${n.x + 12}" y="${n.y + 50}" font-size="10" fill="#475569">${escapeHtml(dateMeta)}</text>` : ''}
      `;
      }
      return `
        <rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5" />
        <text x="${n.x + 12}" y="${n.y + 24}" font-size="12" font-weight="600" fill="#0f172a">${escapeHtml(title)}</text>
      `;
    })
    .join('');

  const strokeSvgs = drawings
    .map((d) => {
      const validPoints = d.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (validPoints.length === 0) return '';
      const pts = validPoints.map((p) => `${p.x},${p.y}`).join(' ');
      const strokeColor = sanitizeCssColor(d.color, '#0f172a');
      const strokeWidth = Number.isFinite(d.width) && d.width > 0 ? d.width : 2;
      const strokeOpacity =
        d.opacity !== undefined && Number.isFinite(d.opacity)
          ? Math.max(0, Math.min(1, d.opacity))
          : 1;
      return `<polyline points="${pts}" fill="none" stroke="${escapeHtml(strokeColor)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" opacity="${strokeOpacity}" />`;
    })
    .join('');

  return `
    <div class="diagram-wrap">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" class="layer-svg">
        <defs>
          <marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
            <path d="M0,0 L0,6 L9,3 z" fill="#64748b" />
          </marker>
        </defs>
        ${edgeSvgs}
        ${nodeSvgs}
        ${strokeSvgs}
      </svg>
    </div>
  `;
}

function runChromiumPrintToPdf(htmlPath: string, pdfPath: string, userDataDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      '/usr/bin/chromium',
      [
        '--headless',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--proxy-server=http://127.0.0.1:0',
        `--user-data-dir=${userDataDir}`,
        '--no-pdf-header-footer',
        `--print-to-pdf=${pdfPath}`,
        pathToFileURL(htmlPath).href,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      },
    );

    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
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
      if (!settled) {
        settled = true;
        reject(new Error('Chromium PDF export timed out'));
      }
    }, 20_000);

    child.stderr?.on('data', (c: Buffer) => stderrChunks.push(c));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(pdfPath)) {
        reject(
          new Error(
            `Chromium exited with code ${code}: ${Buffer.concat(stderrChunks).toString('utf8').slice(0, 1000)}`,
          ),
        );
        return;
      }
      resolve();
    });
  });
}

export async function buildMindspaceExportHtml(
  db: DatabaseSync,
  service: MindspaceService,
  vaultService: VaultService,
  req: PdfExportRequest,
  options?: { dataDir?: string },
): Promise<string> {
  const dataDir = options?.dataDir ?? resolveServerConfig().dataDir;
  const rawMode = req.mode ?? req.scope ?? 'layer';
  const mode = rawMode === 'multi_layer' ? 'multi-layer' : rawMode;
  const selectedIds = req.objectIds ?? req.nodeIds ?? [];

  if (mode === 'selection' && selectedIds.length === 0) {
    throw new MindspaceError(
      400,
      'Selection export requires at least one selected object',
      'EMPTY_SELECTION',
    );
  }

  let targetLayerIds =
    mode === 'multi-layer'
      ? (req.layerIds && req.layerIds.length > 0 ? req.layerIds : req.layerId ? [req.layerId] : [])
      : req.layerId
        ? [req.layerId]
        : req.layerIds ?? [];

  if (targetLayerIds.length === 0 && mode === 'selection') {
    const inferred = new Set<string>();
    for (const objId of selectedIds) {
      const n = service.getNode(objId);
      if (n) inferred.add(n.layerId);
      const z = service.getZNote(objId);
      if (z) inferred.add(z.layerId);
    }
    targetLayerIds = [...inferred];
  }

  if (targetLayerIds.length === 0) {
    throw new MindspaceError(400, 'layerId or layerIds is required for PDF export', 'MISSING_LAYER_ID');
  }

  const layers = targetLayerIds.map((lid) => {
    const layer = service.getLayer(lid);
    if (!layer) {
      throw new MindspaceError(404, `Layer not found: ${lid}`, 'NOT_FOUND');
    }
    return layer;
  });

  const includeLinked =
    req.includeLinkedFullFiles ?? req.includeLinkedExpansions ?? true;
  const explicitGlobalNotesVisible =
    req.globalNotesVisible ?? req.showNotes ?? req.includeFloatingNotes;

  const selectedSet = new Set(selectedIds);
  const layerSectionsHtml: string[] = [];

  for (const layer of layers) {
    const layerNotesVisible = explicitGlobalNotesVisible ?? (layer.globalNotesVisible !== false);
    const allNodes = service.listNodes(layer.id);
    const nodes =
      mode === 'selection'
        ? allNodes.filter((n) => selectedSet.has(n.id))
        : allNodes;
    const nodeIdSet = new Set(nodes.map((n) => n.id));
    const edges = service
      .listEdges(layer.id)
      .filter((e) => mode !== 'selection' || (nodeIdSet.has(e.fromNode) && nodeIdSet.has(e.toNode)));
    const drawings =
      mode === 'selection'
        ? service.listDrawings(layer.id).filter((d) => selectedSet.has(d.id))
        : service.listDrawings(layer.id);
    const allZNotes = service.listZNotes(layer.id);
    const layerLinks = service.listLinks({ layerId: layer.id });

    // Respect BOTH per-note isVisible AND global/layer globalNotesVisible toggle,
    // including transitive closure of nested notes-on-notes in selection mode.
    let visibleZNotes: FloatingZNote[] = [];
    if (layerNotesVisible) {
      if (mode === 'selection') {
        const reachableZNoteIds = new Set<string>();
        for (const zn of allZNotes) {
          if (zn.isVisible && (nodeIdSet.has(zn.targetId) || selectedSet.has(zn.id))) {
            reachableZNoteIds.add(zn.id);
          }
        }
        let addedNested = true;
        while (addedNested) {
          addedNested = false;
          for (const zn of allZNotes) {
            if (zn.isVisible && !reachableZNoteIds.has(zn.id) && reachableZNoteIds.has(zn.targetId)) {
              reachableZNoteIds.add(zn.id);
              addedNested = true;
            }
          }
        }
        visibleZNotes = allZNotes.filter((zn) => reachableZNoteIds.has(zn.id));
      } else {
        visibleZNotes = allZNotes.filter((zn) => zn.isVisible);
      }
    }

    const diagramSvg = renderLayerDiagramSvg(nodes, edges, drawings);
    const nodeCardsHtml: string[] = [];
    const linkedExpansionsHtml: string[] = [];
    const renderedExpansionNodeIds = new Set<string>();

    for (const node of nodes) {
      const diagramDoc = service.resolveNodeDiagramDoc(node);
      let markdownText = node.text;
      if (!diagramDoc && node.file) {
        try {
          const vaultNote = vaultService.getNote(node.file);
          if (vaultNote?.rawMarkdown && (!markdownText || node.displayMode === 'full-file')) {
            markdownText = vaultNote.rawMarkdown;
          }
        } catch {
          // keep node.text
        }
      }

      const isManimNode = node.extra?.adstraticaKind === 'manim';
      const manimCacheKey =
        typeof node.extra?.manimCacheKey === 'string' ? node.extra.manimCacheKey : null;
      const manimSceneName =
        typeof node.extra?.manimSceneName === 'string' ? node.extra.manimSceneName : null;

      const renderedBody = diagramDoc
        ? `<div class="adstratica-diagram-pdf">${renderDiagramToSvgString(diagramDoc)}</div>`
        : isManimNode
          ? renderManimSnapshotHtml(dataDir, {
              code: markdownText || '',
              cacheKey: manimCacheKey,
              sceneName: manimSceneName,
            })
          : await renderMarkdownSafeForPdf(
              db,
              markdownText || node.label || node.url || node.file || '',
              dataDir,
            );
      const attachedNotes = visibleZNotes
        .filter((zn) => zn.targetId === node.id)
        .sort((a, b) => a.zIndex - b.zIndex);

      const attachedNotesHtml = attachedNotes.length > 0
        ? `<div class="znotes-list">${attachedNotes
            .map(
              (zn) =>
                `<div class="znote-item" style="border-left: 4px solid ${escapeHtml(sanitizeCssColor(zn.color, '#eab308'))}">
                  <div class="znote-meta">Floating Note (z=${zn.zIndex})</div>
                  <div>${escapeHtml(zn.content)}</div>
                </div>`,
            )
            .join('')}</div>`
        : '';

      const cal = node.calendarEvent;
      const sourceTitle =
        cal?.title ||
        diagramDoc?.title ||
        node.label ||
        node.file ||
        node.text.split('\n')[0]?.replace(/^#+\s*/, '') ||
        node.id;

      const linkedCalendarEventsHtml =
        !cal && node.linkedCalendarEvents && node.linkedCalendarEvents.length > 0
          ? `<div class="linked-cal-strip">
               <div class="linked-cal-heading">Linked Calendar Events (${node.linkedCalendarEvents.length})</div>
               ${node.linkedCalendarEvents
                 .map((ev) => {
                   const statusText = ev.isArchived
                     ? 'Archived/Deleted'
                     : ev.completed
                       ? 'Completed'
                       : 'Active';
                   return `<div class="linked-cal-chip">
                     <span class="linked-cal-badge">${escapeHtml(ev.badgeLabel)}</span>
                     <span class="linked-cal-title${ev.completed ? ' is-done' : ''}">${escapeHtml(ev.title)}</span>
                     <span class="linked-cal-date">${escapeHtml(ev.startDateIso)} · ${escapeHtml(statusText)}</span>
                   </div>`;
                 })
                 .join('')}
             </div>`
          : '';

      if (cal) {
        const accentColor = cal.isArchived
          ? '#94a3b8'
          : sanitizeCssColor(cal.colorHex ?? node.color, '#4f46e5');
        const dateRange = [
          cal.startDateIso,
          cal.endDateIso && cal.endDateIso !== cal.startDateIso ? `→ ${cal.endDateIso}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        const timeRange = cal.isAllDay
          ? 'All Day'
          : cal.startTimeText
            ? `${cal.startTimeText}${cal.endTimeText ? ` – ${cal.endTimeText}` : ''}`
            : '';
        const statusLabel = cal.isArchived
          ? 'Archived / Deleted'
          : cal.completed
            ? 'Completed'
            : 'Scheduled';
        const metaItems: string[] = [];
        if (dateRange || timeRange) {
          metaItems.push(
            `<div><strong>When:</strong> ${escapeHtml([dateRange, timeRange].filter(Boolean).join(' · '))}</div>`,
          );
        }
        if (cal.location) {
          metaItems.push(`<div><strong>Location:</strong> ${escapeHtml(cal.location)}</div>`);
        }
        if (cal.priority) {
          metaItems.push(`<div><strong>Priority:</strong> ${escapeHtml(cal.priority)}</div>`);
        }
        if (cal.scheduleMode) {
          metaItems.push(`<div><strong>Schedule:</strong> ${escapeHtml(cal.scheduleMode)}</div>`);
        }
        if (cal.amountClp !== undefined && cal.amountClp !== null) {
          metaItems.push(
            `<div><strong>Amount:</strong> $${escapeHtml(cal.amountClp.toLocaleString('es-CL'))} ${escapeHtml(cal.currency ?? 'CLP')}</div>`,
          );
        }
        if (cal.notes) {
          metaItems.push(`<div><strong>Notes:</strong> ${escapeHtml(cal.notes)}</div>`);
        }

        nodeCardsHtml.push(`
          <article class="node-card calendar-event-card${cal.isArchived ? ' is-archived' : ''}" style="border-left: 4px solid ${escapeHtml(accentColor)}">
            <div class="node-header">
              <span class="node-title${cal.completed ? ' is-done' : ''}">${escapeHtml(cal.title)}</span>
              <div class="cal-badges">
                <span class="cal-source-badge${cal.isArchived ? ' is-archived' : ''}">${escapeHtml(cal.badgeLabel)}</span>
                <span class="node-badge">${escapeHtml(statusLabel)}</span>
              </div>
            </div>
            <div class="cal-meta-grid">${metaItems.join('')}</div>
            ${attachedNotesHtml}
          </article>
        `);
      } else if (diagramDoc) {
        nodeCardsHtml.push(`
          <article class="node-card diagram-node-card">
            <div class="node-header">
              <span class="node-title">${escapeHtml(diagramDoc.title)}</span>
              <span class="node-badge">${escapeHtml(node.displayMode)} · diagram · ${diagramDoc.nodes.length} shapes</span>
            </div>
            <div class="node-body">${renderedBody}</div>
            ${linkedCalendarEventsHtml}
            ${attachedNotesHtml}
          </article>
        `);
      } else {
        nodeCardsHtml.push(`
          <article class="node-card">
            <div class="node-header">
              <span class="node-title">${escapeHtml(sourceTitle)}</span>
              <span class="node-badge">${escapeHtml(node.displayMode)} · ${escapeHtml(node.type)}</span>
            </div>
            <div class="node-body">${renderedBody}</div>
            ${linkedCalendarEventsHtml}
            ${attachedNotesHtml}
          </article>
        `);
      }

      if (includeLinked) {
        const linkedCandidates: Array<{ targetNode: MindspaceNode; linkReason: string }> = [];

        if (node.linkedNoteId) {
          const target = service.getNode(node.linkedNoteId);
          if (target) {
            linkedCandidates.push({ targetNode: target, linkReason: `Linked from ${sourceTitle} (${node.id})` });
          }
        }
        for (const other of allNodes) {
          if (other.linkedFromNodeId === node.id) {
            linkedCandidates.push({ targetNode: other, linkReason: `Linked expansion from ${sourceTitle} (${node.id})` });
          }
        }
        for (const l of layerLinks) {
          const linkedTargetId =
            l.sourceNodeId === node.id
              ? l.targetNodeId
              : l.targetNodeId === node.id && l.isShared
                ? l.sourceNodeId
                : null;
          if (linkedTargetId) {
            const target = service.getNode(linkedTargetId);
            if (target) {
              linkedCandidates.push({
                targetNode: target,
                linkReason: `Cross-layer link (${l.label || l.sharedEntity || 'linked'}) from ${sourceTitle}`,
              });
            }
          }
        }

        for (const cand of linkedCandidates) {
          if (renderedExpansionNodeIds.has(cand.targetNode.id)) continue;
          renderedExpansionNodeIds.add(cand.targetNode.id);

          const linkedDiagramDoc = service.resolveNodeDiagramDoc(cand.targetNode);
          const linkedIsManim = cand.targetNode.extra?.adstraticaKind === 'manim';
          let fullHtml: string;
          if (linkedDiagramDoc) {
            fullHtml = `<div class="adstratica-diagram-pdf">${renderDiagramToSvgString(linkedDiagramDoc)}</div>`;
          } else if (linkedIsManim) {
            fullHtml = renderManimSnapshotHtml(dataDir, {
              code: cand.targetNode.text || '',
              cacheKey:
                typeof cand.targetNode.extra?.manimCacheKey === 'string'
                  ? cand.targetNode.extra.manimCacheKey
                  : null,
              sceneName:
                typeof cand.targetNode.extra?.manimSceneName === 'string'
                  ? cand.targetNode.extra.manimSceneName
                  : null,
            });
          } else {
            let fullContent = cand.targetNode.text;
            if (cand.targetNode.file) {
              try {
                const vNote = vaultService.getNote(cand.targetNode.file);
                if (vNote?.rawMarkdown) fullContent = vNote.rawMarkdown;
              } catch {
                // ignore
              }
            }
            fullHtml = await renderMarkdownSafeForPdf(db, fullContent, dataDir);
          }
          const targetLayer = service.getLayer(cand.targetNode.layerId);
          const targetNotesVisible =
            explicitGlobalNotesVisible ?? (targetLayer ? targetLayer.globalNotesVisible !== false : true);
          let targetZNotes: FloatingZNote[] = [];
          if (targetNotesVisible) {
            const allTargetZNotes = service.listZNotes(cand.targetNode.layerId);
            const reachableTargetIds = new Set<string>();
            for (const zn of allTargetZNotes) {
              if (zn.isVisible && zn.targetId === cand.targetNode.id) {
                reachableTargetIds.add(zn.id);
              }
            }
            let addedTargetNested = true;
            while (addedTargetNested) {
              addedTargetNested = false;
              for (const zn of allTargetZNotes) {
                if (zn.isVisible && !reachableTargetIds.has(zn.id) && reachableTargetIds.has(zn.targetId)) {
                  reachableTargetIds.add(zn.id);
                  addedTargetNested = true;
                }
              }
            }
            targetZNotes = allTargetZNotes
              .filter((zn) => reachableTargetIds.has(zn.id))
              .sort((a, b) => a.zIndex - b.zIndex);
          }
          const fullNotesHtml = targetZNotes
            .map(
              (zn) =>
                `<div class="znote-item"><div class="znote-meta">Full-File Z-Note (z=${zn.zIndex})</div><div>${escapeHtml(zn.content)}</div></div>`,
            )
            .join('');

          linkedExpansionsHtml.push(`
            <section class="linked-expansion">
              <div class="linked-banner">
                <strong>Linked Full-File Expansion:</strong> ${escapeHtml(cand.targetNode.file || cand.targetNode.label || cand.targetNode.id)}
                <span class="linked-source">${escapeHtml(cand.linkReason)}</span>
              </div>
              <div class="node-body">${fullHtml}</div>
              ${fullNotesHtml}
            </section>
          `);
        }
      }
    }

    // Also include any visible z-notes on this layer not already printed under a node (e.g. notes-on-notes)
    const renderedTargets = new Set(nodes.map((n) => n.id));
    for (const id of renderedExpansionNodeIds) renderedTargets.add(id);
    const extraNotes = visibleZNotes.filter((zn) => !renderedTargets.has(zn.targetId));
    const extraNotesHtml =
      extraNotes.length > 0
        ? `<div class="znotes-extra">
             <h3>Additional Stacked Notes</h3>
             ${extraNotes
               .map(
                 (zn) =>
                   `<div class="znote-item">
                     <div class="znote-meta">Target: ${escapeHtml(zn.targetType)} (${escapeHtml(zn.targetId)}) · z=${zn.zIndex}</div>
                     <div>${escapeHtml(zn.content)}</div>
                   </div>`,
               )
               .join('')}
           </div>`
        : '';

    layerSectionsHtml.push(`
      <section class="layer-section">
        <h2 class="layer-title">${escapeHtml(layer.name)}</h2>
        ${diagramSvg}
        <div class="nodes-grid">${nodeCardsHtml.join('')}</div>
        ${linkedExpansionsHtml.join('')}
        ${extraNotesHtml}
      </section>
    `);
  }

  const docTitle = req.title?.trim() || layers.map((l) => l.name).join(' / ') || 'Adstratica Mind Space Export';
  const katexCss = loadLocalKatexCss();
  const anyNotesVisible = layers.some(
    (l) => explicitGlobalNotesVisible ?? (l.globalNotesVisible !== false),
  );

  const fullHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none';" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    ${katexCss}
    @page { margin: 16mm; size: letter; }
    * { box-sizing: border-box; }
    body {
      font-family: "Noto Sans", "DejaVu Sans", system-ui, sans-serif;
      color: #0f172a;
      background: #ffffff;
      font-size: 12px;
      line-height: 1.5;
      margin: 0;
      padding: 0;
    }
    .doc-header {
      border-bottom: 2px solid #cbd5e1;
      padding-bottom: 10px;
      margin-bottom: 18px;
    }
    .doc-header h1 {
      margin: 0;
      font-size: 20px;
      color: #0f172a;
    }
    .doc-meta {
      margin-top: 4px;
      font-size: 11px;
      color: #475569;
    }
    .layer-section {
      margin-bottom: 24px;
    }
    .layer-title {
      font-size: 16px;
      margin: 0 0 10px 0;
      color: #1e293b;
      border-left: 4px solid #4f46e5;
      padding-left: 8px;
    }
    .diagram-wrap {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 8px;
      margin-bottom: 14px;
      background: #ffffff;
    }
    .layer-svg {
      width: 100%;
      max-height: 260px;
      display: block;
    }
    .nodes-grid {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .node-card {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 12px;
      background: #f8fafc;
      page-break-inside: avoid;
    }
    .node-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 6px;
      margin-bottom: 8px;
    }
    .node-title { font-weight: 700; font-size: 13px; }
    .node-badge { font-size: 10px; color: #475569; background: #e2e8f0; padding: 2px 6px; border-radius: 4px; }
    .node-body h1, .node-body h2, .node-body h3 { margin: 8px 0 4px 0; }
    .node-body table { border-collapse: collapse; width: 100%; margin: 8px 0; }
    .node-body th, .node-body td { border: 1px solid #cbd5e1; padding: 4px 8px; text-align: left; }
    .node-body blockquote { border-left: 3px solid #94a3b8; margin: 6px 0; padding-left: 10px; color: #334155; }
    .code-card {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #f1f5f9;
      margin: 8px 0;
      overflow: hidden;
    }
    .code-lang {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      background: #e2e8f0;
      padding: 3px 8px;
      color: #334155;
    }
    .code-card pre { margin: 0; padding: 8px; overflow-x: auto; font-size: 11px; }
    .texlive-svg svg, .texlive-svg img { max-width: 100%; height: auto; display: block; }
    .manim-pdf-card {
      border: 1px solid #c4b5fd;
      border-radius: 6px;
      background: #ffffff;
      padding: 8px;
      margin: 6px 0;
      overflow: hidden;
    }
    .manim-pdf-card img {
      max-width: 100%;
      max-height: 360px;
      height: auto;
      display: block;
      border-radius: 4px;
      background: #0f172a;
    }
    .manim-pdf-caption {
      font-size: 10px;
      font-weight: 700;
      color: #6d28d9;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      margin-bottom: 6px;
    }
    .adstratica-diagram-pdf {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #ffffff;
      padding: 8px;
      margin: 6px 0;
      overflow: hidden;
    }
    .adstratica-diagram-pdf svg {
      width: 100%;
      max-height: 420px;
      height: auto;
      display: block;
    }
    .adstratica-diagram-caption {
      font-size: 10px;
      font-weight: 700;
      color: #475569;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      margin-bottom: 4px;
    }
    .wikilink { color: #4f46e5; text-decoration: underline; }
    .linked-expansion {
      margin-top: 12px;
      border: 1.5px dashed #6366f1;
      border-radius: 8px;
      padding: 12px;
      background: #eef2ff;
      page-break-inside: avoid;
    }
    .linked-banner {
      font-size: 12px;
      color: #312e81;
      border-bottom: 1px solid #c7d2fe;
      padding-bottom: 6px;
      margin-bottom: 8px;
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
    .linked-source { font-size: 11px; color: #4338ca; }
    .znotes-list, .znotes-extra { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
    .znote-item {
      background: #fef9c3;
      border: 1px solid #eab308;
      border-radius: 6px;
      padding: 8px;
      font-size: 11px;
    }
    .znote-meta { font-size: 10px; font-weight: 600; color: #854d0e; margin-bottom: 2px; }
    .calendar-event-card { background: #eef2ff; border-color: #c7d2fe; }
    .calendar-event-card.is-archived { background: #f1f5f9; border-color: #cbd5e1; opacity: 0.88; }
    .node-title.is-done, .linked-cal-title.is-done { text-decoration: line-through; color: #64748b; }
    .cal-badges { display: flex; align-items: center; gap: 6px; }
    .cal-source-badge {
      font-size: 10px;
      font-weight: 600;
      color: #3730a3;
      background: #e0e7ff;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .cal-source-badge.is-archived { color: #475569; background: #e2e8f0; }
    .cal-meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 12px;
      font-size: 11px;
      color: #1e293b;
    }
    .linked-cal-strip {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px dashed #cbd5e1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .linked-cal-heading { font-size: 10px; font-weight: 700; color: #475569; text-transform: uppercase; }
    .linked-cal-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 5px;
      padding: 4px 8px;
    }
    .linked-cal-badge {
      font-size: 9px;
      font-weight: 600;
      background: #e0e7ff;
      color: #3730a3;
      padding: 1px 5px;
      border-radius: 3px;
    }
    .linked-cal-title { font-weight: 600; color: #0f172a; }
    .linked-cal-date { margin-left: auto; font-size: 10px; color: #64748b; }
  </style>
</head>
<body>
  <header class="doc-header">
    <h1>${escapeHtml(docTitle)}</h1>
    <div class="doc-meta">
      Mode: ${escapeHtml(mode)} · Layers: ${layers.length} · Notes: ${anyNotesVisible ? 'visible' : 'hidden'}
    </div>
  </header>
  ${layerSectionsHtml.join('\n')}
</body>
</html>`;

  return fullHtml;
}

export async function exportMindspacePdf(
  db: DatabaseSync,
  service: MindspaceService,
  vaultService: VaultService,
  req: PdfExportRequest,
  options?: { dataDir?: string },
): Promise<Buffer> {
  const fullHtml = await buildMindspaceExportHtml(db, service, vaultService, req, options);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-pdf-'));
  fs.chmodSync(tempDir, 0o700);
  const htmlPath = path.join(tempDir, 'export.html');
  const pdfPath = path.join(tempDir, 'export.pdf');
  const chromeProfileDir = path.join(tempDir, 'chrome');
  fs.mkdirSync(chromeProfileDir, { recursive: true });

  try {
    fs.writeFileSync(htmlPath, fullHtml, 'utf8');
    await runChromiumPrintToPdf(htmlPath, pdfPath, chromeProfileDir);
    const pdfBuf = fs.readFileSync(pdfPath);
    if (!pdfBuf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new Error('Generated PDF header is invalid');
    }
    return pdfBuf;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
