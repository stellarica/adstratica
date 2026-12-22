import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import katex from 'katex';
import { Marked } from 'marked';
import {
  ADSTRATICA_DIAGRAM_FENCE,
  parseDiagramJson,
  renderDiagramToSvgString,
  type CreatePublishedShareRequest,
  type FloatingZNote,
  type HydratedCalendarEventCard,
  type ManimOutputFormat,
  type ManimQuality,
  type MindspaceNode,
  type PublicShareCalendarCardDto,
  type PublicShareCrossLayerLinkDto,
  type PublicShareDrawingDto,
  type PublicShareEdgeDto,
  type PublicShareManimSnapshotDto,
  type PublicShareNodeDto,
  type PublicSharePayloadDto,
  type PublicShareZNoteDto,
  type PublishedShareRecord,
  type UpdatePublishedShareRequest,
} from '@adstratica/shared';
import type { ServerConfig } from '../../config.js';
import type { VaultService } from '../../vault/syncService.js';
import { detectManimSceneName, resolveManimPosterSnapshot } from '../mindspace/manim.js';
import { MindspaceService } from '../mindspace/service.js';

export class PublishingError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, message: string, code: string) {
    super(message);
    this.name = 'PublishingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface PublishedShareRow {
  id: string;
  slug: string;
  layer_id: string;
  title: string;
  description: string;
  passphrase_hash: string | null;
  is_published: number;
  allow_floating_notes: number;
  include_calendar_cards: number;
  include_diagrams: number;
  include_manim_snapshots: number;
  expires_at_ms: number | null;
  view_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

const SLUG_RE = /^[a-zA-Z0-9_-]{4,64}$/;

// ============================================================================
// Self-Contained HTML / Markdown / SVG Sanitizer
// ============================================================================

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
  // Explicitly allow only http/https/mailto; blocks javascript:, vbscript:, data:, file://
  if (/^(?:https?|mailto):/i.test(compact)) {
    return decoded.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  }
  return null;
}

function sanitizeImageSrc(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = decodeHtmlEntities(raw).replace(/[\u0000-\u0020\u007f]+/g, '');
  // Block SSRF vectors (http://, https://, file://, //) and SVG data URLs; allow raster data URLs only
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

function sanitizeCssColor(raw: string | null | undefined, fallback: string | null): string | null {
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
  'iframe',
  'object',
  'embed',
  'applet',
  'style',
  'svg',
  'math',
  'noscript',
  'template',
  'title',
  'xmp',
  'textarea',
  'form',
]);

export function sanitizeHtmlAllowlist(html: string): string {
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

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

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
      while (
        pos < len &&
        (html[pos] === ' ' ||
          html[pos] === '\t' ||
          html[pos] === '\n' ||
          html[pos] === '\r' ||
          html[pos] === '\f' ||
          html[pos] === '/')
      ) {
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

      while (
        pos < len &&
        (html[pos] === ' ' ||
          html[pos] === '\t' ||
          html[pos] === '\n' ||
          html[pos] === '\r' ||
          html[pos] === '\f')
      ) {
        pos++;
      }

      let attrVal = '';
      if (pos < len && html[pos] === '=') {
        pos++;
        while (
          pos < len &&
          (html[pos] === ' ' ||
            html[pos] === '\t' ||
            html[pos] === '\n' ||
            html[pos] === '\r' ||
            html[pos] === '\f')
        ) {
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
      if (safeHref) {
        parts.push(`href="${escapeHtml(safeHref)}"`);
        parts.push('rel="noopener noreferrer nofollow"');
        parts.push('target="_blank"');
      }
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

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'defs',
  'marker',
  'title',
]);

const ALLOWED_SVG_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'transform',
  'font-size',
  'font-weight',
  'font-family',
  'text-anchor',
  'data-node-id',
  'data-stencil',
  'data-connector-id',
  'data-routing',
  'data-arrowhead',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'marker-end',
  'marker-start',
  'id',
  'style',
]);

const DROP_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'listener',
  'image',
  'feimage',
  'use',
]);

function sanitizeSvgStyleAttr(val: string): string {
  const cleaned = decodeHtmlEntities(val);
  if (/url\s*\(|expression\s*\(|javascript:|vbscript:|file:/i.test(cleaned)) {
    return '';
  }
  return cleaned.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 256);
}

export function sanitizeSvgMarkup(svg: string): string {
  const len = svg.length;
  let i = 0;
  const out: string[] = [];

  while (i < len) {
    const ch = svg[i]!;
    if (ch !== '<') {
      out.push(ch);
      i++;
      continue;
    }

    if (svg.startsWith('<!--', i)) {
      const end = svg.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (svg[i + 1] === '!' || svg[i + 1] === '?') {
      const end = svg.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    if (svg[i + 1] === '/') {
      const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/.exec(svg.slice(i));
      if (!closeMatch) {
        out.push('&lt;');
        i++;
        continue;
      }
      const tag = closeMatch[1]!.toLowerCase();
      const gt = svg.indexOf('>', i + closeMatch[0].length);
      i = gt === -1 ? len : gt + 1;
      if (ALLOWED_SVG_TAGS.has(tag)) {
        out.push(`</${tag}>`);
      }
      continue;
    }

    const openMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>]|$)/.exec(svg.slice(i));
    if (!openMatch) {
      out.push('&lt;');
      i++;
      continue;
    }

    const rawTag = openMatch[1]!;
    const tag = rawTag.toLowerCase();
    let pos = i + openMatch[0].length;
    let selfClosing = false;
    const attrs = new Map<string, string>();

    while (pos < len) {
      while (
        pos < len &&
        (svg[pos] === ' ' ||
          svg[pos] === '\t' ||
          svg[pos] === '\n' ||
          svg[pos] === '\r' ||
          svg[pos] === '\f')
      ) {
        pos++;
      }
      if (pos >= len) break;
      if (svg[pos] === '/' && svg[pos + 1] === '>') {
        selfClosing = true;
        pos += 2;
        break;
      }
      if (svg[pos] === '/') {
        pos++;
        continue;
      }
      if (svg[pos] === '>') {
        pos++;
        break;
      }

      const nameStart = pos;
      while (
        pos < len &&
        svg[pos] !== '=' &&
        svg[pos] !== '/' &&
        svg[pos] !== '>' &&
        svg[pos] !== ' ' &&
        svg[pos] !== '\t' &&
        svg[pos] !== '\n' &&
        svg[pos] !== '\r' &&
        svg[pos] !== '\f'
      ) {
        pos++;
      }
      const attrName = svg.slice(nameStart, pos).toLowerCase();

      while (
        pos < len &&
        (svg[pos] === ' ' ||
          svg[pos] === '\t' ||
          svg[pos] === '\n' ||
          svg[pos] === '\r' ||
          svg[pos] === '\f')
      ) {
        pos++;
      }

      let attrVal = '';
      if (pos < len && svg[pos] === '=') {
        pos++;
        while (
          pos < len &&
          (svg[pos] === ' ' ||
            svg[pos] === '\t' ||
            svg[pos] === '\n' ||
            svg[pos] === '\r' ||
            svg[pos] === '\f')
        ) {
          pos++;
        }
        if (pos < len && (svg[pos] === '"' || svg[pos] === "'")) {
          const quote = svg[pos]!;
          pos++;
          const valStart = pos;
          while (pos < len && svg[pos] !== quote) {
            pos++;
          }
          attrVal = svg.slice(valStart, pos);
          if (pos < len && svg[pos] === quote) {
            pos++;
          }
        } else {
          const valStart = pos;
          while (
            pos < len &&
            svg[pos] !== '>' &&
            svg[pos] !== ' ' &&
            svg[pos] !== '\t' &&
            svg[pos] !== '\n' &&
            svg[pos] !== '\r' &&
            svg[pos] !== '\f'
          ) {
            pos++;
          }
          attrVal = svg.slice(valStart, pos);
        }
      }

      if (attrName && !attrs.has(attrName)) {
        attrs.set(attrName, attrVal);
      }
    }

    i = pos;

    if (DROP_SVG_TAGS.has(tag)) {
      if (!selfClosing) {
        const closeRe = new RegExp(`</${tag}(?=[\\s/>]|$)`, 'i');
        const rest = svg.slice(i);
        const cm = closeRe.exec(rest);
        if (!cm) {
          i = len;
        } else {
          const gt = svg.indexOf('>', i + cm.index + cm[0].length);
          i = gt === -1 ? len : gt + 1;
        }
      }
      continue;
    }

    if (!ALLOWED_SVG_TAGS.has(tag)) {
      continue;
    }

    const safeAttrParts: string[] = [];
    for (const [k, v] of attrs.entries()) {
      if (k.startsWith('on') || k === 'href' || k === 'xlink:href' || k === 'src') continue;
      if (!ALLOWED_SVG_ATTRS.has(k)) continue;
      const decoded = decodeHtmlEntities(v);
      if (/(?:javascript|vbscript|file):/i.test(decoded)) continue;
      if (k === 'style') {
        const safeStyle = sanitizeSvgStyleAttr(v);
        if (safeStyle) safeAttrParts.push(`style="${escapeHtml(safeStyle)}"`);
        continue;
      }
      const canonicalAttrName = k === 'viewbox' ? 'viewBox' : k === 'markerwidth' ? 'markerWidth' : k === 'markerheight' ? 'markerHeight' : k === 'refx' ? 'refX' : k === 'refy' ? 'refY' : k;
      safeAttrParts.push(`${canonicalAttrName}="${escapeHtml(decoded)}"`);
    }

    const attrStr = safeAttrParts.length > 0 ? ` ${safeAttrParts.join(' ')}` : '';
    out.push(selfClosing ? `<${tag}${attrStr} />` : `<${tag}${attrStr}>`);
  }

  return out.join('');
}

const publishMarked = new Marked({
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
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} rel="noopener noreferrer nofollow" target="_blank">${text}</a>`;
    },
    image({ href, title, text }) {
      const safeSrc = sanitizeImageSrc(href);
      if (!safeSrc) {
        return '';
      }
      const altAttr = ` alt="${escapeHtml(text ?? '')}"`;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(safeSrc)}"${altAttr}${titleAttr}>`;
    },
    html({ text }) {
      return sanitizeHtmlAllowlist(text);
    },
  },
});

function renderManimSnapshotCardHtml(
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
    return `<div class="manim-share-card"><div class="manim-share-caption">Manim Snapshot · ${escapeHtml(sceneLabel)} (${escapeHtml(snapshot.quality)}/${escapeHtml(snapshot.format)})</div><img src="data:image/png;base64,${snapshot.pngBase64}" alt="Manim snapshot: ${escapeHtml(sceneLabel)}"></div>`;
  }

  return `<div class="manim-share-placeholder"><div class="manim-share-caption">Manim Scene · ${escapeHtml(sceneLabel)} (snapshot not rendered)</div><pre><code>${escapeHtml(trimmedCode)}</code></pre></div>`;
}

function renderMarkdownSafeForPublish(
  markdown: string,
  opts: {
    dataDir: string;
    includeDiagrams: boolean;
    includeManimSnapshots: boolean;
  },
): string {
  // Drop a leading YAML frontmatter block (note metadata, not content) so it never
  // renders as an <hr> + setext heading in the public view.
  markdown = markdown.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, '');

  const placeholders: Array<{ token: string; html: string }> = [];
  let idx = 0;
  const makeToken = (prefix: string) =>
    `XADSPUB${prefix}${idx++}X${crypto.randomBytes(8).toString('hex')}X`;

  // 1. Extract fenced code blocks (NEVER executes code or invokes bwrap/pdflatex)
  let working = markdown.replace(
    /(`{3,})([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)\1/g,
    (_m, _fence: string, langRaw: string, codeRaw: string) => {
      const lang = (langRaw || 'text').trim().toLowerCase();
      const token = makeToken('CODE');
      if (lang === 'manim') {
        if (!opts.includeManimSnapshots) {
          placeholders.push({
            token,
            html: '<div class="share-omitted">Manim animation snapshot omitted by share settings</div>',
          });
        } else {
          placeholders.push({
            token,
            html: renderManimSnapshotCardHtml(opts.dataDir, { code: codeRaw }),
          });
        }
      } else if (lang === ADSTRATICA_DIAGRAM_FENCE) {
        if (!opts.includeDiagrams) {
          placeholders.push({
            token,
            html: '<div class="share-omitted">IT Diagram omitted by share settings</div>',
          });
        } else {
          const parsed = parseDiagramJson(codeRaw);
          if (parsed.ok) {
            const safeSvg = sanitizeSvgMarkup(renderDiagramToSvgString(parsed.doc));
            placeholders.push({
              token,
              html: `<div class="adstratica-diagram-share"><div class="adstratica-diagram-caption">${escapeHtml(parsed.doc.title)}</div>${safeSvg}</div>`,
            });
          } else {
            placeholders.push({
              token,
              html: `<div class="code-card"><div class="code-lang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(codeRaw.replace(/\n$/, ''))}</code></pre></div>`,
            });
          }
        }
      } else {
        placeholders.push({
          token,
          html: `<div class="code-card"><div class="code-lang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(codeRaw.replace(/\n$/, ''))}</code></pre></div>`,
        });
      }
      return `\n\n${token}\n\n`;
    },
  );

  // 2. Inline code spans
  working = working.replace(/`([^`\n]+)`/g, (_m, codeSpan: string) => {
    const token = makeToken('INLINE');
    placeholders.push({ token, html: `<code>${escapeHtml(codeSpan)}</code>` });
    return token;
  });

  // 3. Display math $$...$$
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    const token = makeToken('MATHD');
    const rendered = katex.renderToString(expr.trim(), {
      displayMode: true,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: false,
    });
    placeholders.push({ token, html: `<div class="math-display">${rendered}</div>` });
    return `\n\n${token}\n\n`;
  });

  // 4. Inline math $...$
  working = working.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\\|\s)\$(?!\d)/g, (_m, expr: string) => {
    const token = makeToken('MATHI');
    const rendered = katex.renderToString(expr.trim(), {
      displayMode: false,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: false,
    });
    placeholders.push({ token, html: rendered });
    return token;
  });

  // 5. Render [[Wikilinks]] as safe plain spans (never exposes vault paths)
  working = working.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => {
    const label = (alias ?? target).trim();
    const token = makeToken('WIKI');
    placeholders.push({ token, html: `<span class="wikilink">${escapeHtml(label)}</span>` });
    return token;
  });

  let html = sanitizeHtmlAllowlist(publishMarked.parse(working) as string);
  for (const item of placeholders) {
    html = html.split(item.token).join(item.html);
  }
  return html;
}

// ============================================================================
// Passphrase Hashing (scrypt + timingSafeEqual)
// ============================================================================

function hashPassphrase(passphrase: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(passphrase, salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function verifyPassphrase(passphrase: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1]!, 'hex');
  const expected = Buffer.from(parts[2]!, 'hex');
  if (salt.length < 8 || expected.length !== 64) return false;
  const derived = crypto.scryptSync(passphrase, salt, 64);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// ============================================================================
// DTO Mapping & Sanitization Helpers
// ============================================================================

function mapShareRow(row: PublishedShareRow): PublishedShareRecord {
  return {
    id: row.id,
    slug: row.slug,
    layerId: row.layer_id,
    title: row.title,
    description: row.description,
    isPublished: Boolean(row.is_published),
    requirePassphrase: Boolean(row.passphrase_hash),
    allowFloatingNotes: Boolean(row.allow_floating_notes),
    includeCalendarCards: Boolean(row.include_calendar_cards),
    includeDiagrams: Boolean(row.include_diagrams),
    includeManimSnapshots: Boolean(row.include_manim_snapshots),
    expiresAtMs: row.expires_at_ms !== null && row.expires_at_ms !== undefined ? Number(row.expires_at_ms) : null,
    viewCount: Number(row.view_count),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function toPublicCalendarCard(card: HydratedCalendarEventCard): PublicShareCalendarCardDto {
  return {
    title: card.title,
    badgeLabel: card.badgeLabel,
    startDateIso: card.startDateIso,
    endDateIso: card.endDateIso,
    startTimeText: card.startTimeText,
    endTimeText: card.endTimeText,
    isAllDay: card.isAllDay,
    location: card.location,
    ...(card.notes ? { notes: card.notes } : { notes: null }),
    status: card.status,
    completed: card.completed,
    isArchived: card.isArchived,
    colorHex: sanitizeCssColor(card.colorHex, '#6366f1'),
  };
}

function resolveManimNodeSnapshot(
  dataDir: string,
  node: MindspaceNode,
): PublicShareManimSnapshotDto {
  const quality: ManimQuality =
    node.extra?.manimQuality === 'qm' || node.extra?.manimQuality === 'qh'
      ? (node.extra.manimQuality as ManimQuality)
      : 'ql';
  const format: ManimOutputFormat = node.extra?.manimFormat === 'gif' ? 'gif' : 'mp4';
  const cacheKey = typeof node.extra?.manimCacheKey === 'string' ? node.extra.manimCacheKey : null;
  const sceneNameMeta =
    typeof node.extra?.manimSceneName === 'string' ? node.extra.manimSceneName : null;

  const trimmedCode = (node.text || '').replace(/\r?\n$/, '');
  const snapshot =
    resolveManimPosterSnapshot(dataDir, { cacheKey, code: trimmedCode }) ??
    (trimmedCode !== node.text
      ? resolveManimPosterSnapshot(dataDir, { cacheKey: null, code: node.text })
      : null);

  const sceneName =
    snapshot?.sceneName || sceneNameMeta || detectManimSceneName(trimmedCode) || 'Manim Scene';

  const posterDataUrl =
    snapshot && /^[A-Za-z0-9+/=]+$/.test(snapshot.pngBase64)
      ? `data:image/png;base64,${snapshot.pngBase64}`
      : null;

  return {
    sceneName,
    quality: snapshot?.quality ?? quality,
    format: snapshot?.format ?? format,
    posterDataUrl,
  };
}

// ============================================================================
// Publishing Service
// ============================================================================

export class PublishingService {
  private readonly db: DatabaseSync;
  private readonly vaultService: VaultService;
  private readonly config: ServerConfig;
  private readonly mindspace: MindspaceService;

  constructor(db: DatabaseSync, vaultService: VaultService, config: ServerConfig) {
    this.db = db;
    this.vaultService = vaultService;
    this.config = config;
    this.mindspace = new MindspaceService(db, vaultService);
  }

  listShares(layerId?: string): PublishedShareRecord[] {
    const rows = layerId
      ? (this.db
          .prepare(`SELECT * FROM published_shares WHERE layer_id = ? ORDER BY created_at_ms DESC`)
          .all(layerId) as unknown as PublishedShareRow[])
      : (this.db
          .prepare(`SELECT * FROM published_shares ORDER BY created_at_ms DESC`)
          .all() as unknown as PublishedShareRow[]);
    return rows.map(mapShareRow);
  }

  getShareById(id: string): PublishedShareRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM published_shares WHERE id = ?`)
      .get(id) as unknown as PublishedShareRow | undefined;
    return row ? mapShareRow(row) : null;
  }

  createShare(input: CreatePublishedShareRequest): PublishedShareRecord {
    const layerId = input.layerId?.trim();
    if (!layerId) {
      throw new PublishingError(400, 'layerId is required', 'VALIDATION_ERROR');
    }
    const layer = this.mindspace.getLayer(layerId);
    if (!layer) {
      throw new PublishingError(404, `Layer not found: ${layerId}`, 'LAYER_NOT_FOUND');
    }

    let slug: string;
    if (input.slug !== undefined) {
      const candidate = input.slug.trim();
      if (!SLUG_RE.test(candidate)) {
        throw new PublishingError(
          400,
          'slug must be 4-64 URL-safe characters (letters, digits, _, -)',
          'VALIDATION_ERROR',
        );
      }
      slug = candidate;
    } else {
      slug = crypto.randomBytes(18).toString('base64url');
    }

    const existingSlug = this.db
      .prepare(`SELECT id FROM published_shares WHERE slug = ?`)
      .get(slug) as { id: string } | undefined;
    if (existingSlug) {
      throw new PublishingError(409, `Share slug already exists: ${slug}`, 'SLUG_EXISTS');
    }

    const title = (input.title ?? '').trim() || layer.name;
    const description = (input.description ?? '').trim();
    const rawPass = typeof input.passphrase === 'string' ? input.passphrase : '';
    const passphraseHash = rawPass.length > 0 ? hashPassphrase(rawPass) : null;

    if (
      input.expiresAtMs !== undefined &&
      input.expiresAtMs !== null &&
      (!Number.isFinite(input.expiresAtMs) || input.expiresAtMs <= 0)
    ) {
      throw new PublishingError(400, 'expiresAtMs must be a positive timestamp', 'VALIDATION_ERROR');
    }

    const id = `share_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const isPublished = input.isPublished !== undefined ? (input.isPublished ? 1 : 0) : 1;
    const allowFloatingNotes =
      input.allowFloatingNotes !== undefined ? (input.allowFloatingNotes ? 1 : 0) : 1;
    const includeCalendarCards =
      input.includeCalendarCards !== undefined ? (input.includeCalendarCards ? 1 : 0) : 1;
    const includeDiagrams =
      input.includeDiagrams !== undefined ? (input.includeDiagrams ? 1 : 0) : 1;
    const includeManimSnapshots =
      input.includeManimSnapshots !== undefined ? (input.includeManimSnapshots ? 1 : 0) : 1;
    const expiresAtMs =
      input.expiresAtMs !== undefined && input.expiresAtMs !== null
        ? Math.trunc(input.expiresAtMs)
        : null;

    this.db
      .prepare(
        `INSERT INTO published_shares (
           id, slug, layer_id, title, description, passphrase_hash,
           is_published, allow_floating_notes, include_calendar_cards,
           include_diagrams, include_manim_snapshots, expires_at_ms,
           view_count, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        slug,
        layerId,
        title,
        description,
        passphraseHash,
        isPublished,
        allowFloatingNotes,
        includeCalendarCards,
        includeDiagrams,
        includeManimSnapshots,
        expiresAtMs,
        now,
        now,
      );

    return this.getShareById(id)!;
  }

  updateShare(id: string, patch: UpdatePublishedShareRequest): PublishedShareRecord {
    const existing = this.db
      .prepare(`SELECT * FROM published_shares WHERE id = ?`)
      .get(id) as unknown as PublishedShareRow | undefined;
    if (!existing) {
      throw new PublishingError(404, `Published share not found: ${id}`, 'NOT_FOUND');
    }

    const nextTitle =
      patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
    const nextDescription =
      patch.description !== undefined ? patch.description.trim() : existing.description;
    const nextIsPublished =
      patch.isPublished !== undefined ? (patch.isPublished ? 1 : 0) : existing.is_published;
    const nextAllowFloatingNotes =
      patch.allowFloatingNotes !== undefined
        ? patch.allowFloatingNotes
          ? 1
          : 0
        : existing.allow_floating_notes;
    const nextIncludeCalendarCards =
      patch.includeCalendarCards !== undefined
        ? patch.includeCalendarCards
          ? 1
          : 0
        : existing.include_calendar_cards;
    const nextIncludeDiagrams =
      patch.includeDiagrams !== undefined
        ? patch.includeDiagrams
          ? 1
          : 0
        : existing.include_diagrams;
    const nextIncludeManimSnapshots =
      patch.includeManimSnapshots !== undefined
        ? patch.includeManimSnapshots
          ? 1
          : 0
        : existing.include_manim_snapshots;

    let nextPassphraseHash = existing.passphrase_hash;
    if (patch.passphrase === null || patch.passphrase === '') {
      nextPassphraseHash = null;
    } else if (typeof patch.passphrase === 'string') {
      nextPassphraseHash = hashPassphrase(patch.passphrase);
    }

    let nextExpiresAtMs = existing.expires_at_ms;
    if (patch.expiresAtMs === null) {
      nextExpiresAtMs = null;
    } else if (patch.expiresAtMs !== undefined) {
      if (!Number.isFinite(patch.expiresAtMs) || patch.expiresAtMs <= 0) {
        throw new PublishingError(400, 'expiresAtMs must be a positive timestamp', 'VALIDATION_ERROR');
      }
      nextExpiresAtMs = Math.trunc(patch.expiresAtMs);
    }

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE published_shares
         SET title = ?, description = ?, passphrase_hash = ?, is_published = ?,
             allow_floating_notes = ?, include_calendar_cards = ?, include_diagrams = ?,
             include_manim_snapshots = ?, expires_at_ms = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextDescription,
        nextPassphraseHash,
        nextIsPublished,
        nextAllowFloatingNotes,
        nextIncludeCalendarCards,
        nextIncludeDiagrams,
        nextIncludeManimSnapshots,
        nextExpiresAtMs,
        now,
        id,
      );

    return this.getShareById(id)!;
  }

  deleteShare(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM published_shares WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  getShareAccessMeta(slug: string): {
    found: boolean;
    isPublished: boolean;
    expired: boolean;
    requirePassphrase: boolean;
  } {
    if (!SLUG_RE.test(slug)) {
      return { found: false, isPublished: false, expired: false, requirePassphrase: false };
    }
    const row = this.db
      .prepare(`SELECT is_published, expires_at_ms, passphrase_hash FROM published_shares WHERE slug = ?`)
      .get(slug) as
      | { is_published: number; expires_at_ms: number | null; passphrase_hash: string | null }
      | undefined;
    if (!row || !row.is_published) {
      return { found: false, isPublished: false, expired: false, requirePassphrase: false };
    }
    const expired = row.expires_at_ms !== null && Number(row.expires_at_ms) <= Date.now();
    return {
      found: true,
      isPublished: true,
      expired,
      requirePassphrase: Boolean(row.passphrase_hash),
    };
  }

  resolvePublicShare(slug: string, passphrase?: string | null): PublicSharePayloadDto {
    if (!SLUG_RE.test(slug)) {
      throw new PublishingError(404, 'Shared layer not found', 'SHARE_NOT_FOUND');
    }
    const row = this.db
      .prepare(`SELECT * FROM published_shares WHERE slug = ?`)
      .get(slug) as unknown as PublishedShareRow | undefined;

    if (!row || !row.is_published) {
      throw new PublishingError(404, 'Shared layer not found', 'SHARE_NOT_FOUND');
    }

    const now = Date.now();
    if (row.expires_at_ms !== null && Number(row.expires_at_ms) <= now) {
      throw new PublishingError(410, 'This shared link has expired', 'SHARE_EXPIRED');
    }

    if (row.passphrase_hash) {
      const supplied = typeof passphrase === 'string' ? passphrase : '';
      if (!supplied) {
        throw new PublishingError(401, 'Passphrase required', 'PASSPHRASE_REQUIRED');
      }
      if (!verifyPassphrase(supplied, row.passphrase_hash)) {
        throw new PublishingError(403, 'Invalid share passphrase', 'INVALID_PASSPHRASE');
      }
    }

    const layer = this.mindspace.getLayer(row.layer_id);
    if (!layer) {
      throw new PublishingError(404, 'Shared layer not found', 'SHARE_NOT_FOUND');
    }

    const includeCalendarCards = Boolean(row.include_calendar_cards);
    const includeDiagrams = Boolean(row.include_diagrams);
    const includeManimSnapshots = Boolean(row.include_manim_snapshots);
    const allowFloatingNotes = Boolean(row.allow_floating_notes);

    const rawNodes = this.mindspace.listNodes(layer.id);
    const publicNodes: PublicShareNodeDto[] = rawNodes.map((node) =>
      this.sanitizeNodeForPublicShare(node, {
        includeCalendarCards,
        includeDiagrams,
        includeManimSnapshots,
      }),
    );

    const nodeIdSet = new Set(publicNodes.map((n) => n.id));
    const rawEdges = this.mindspace.listEdges(layer.id);
    const publicEdges: PublicShareEdgeDto[] = rawEdges
      .filter((e) => nodeIdSet.has(e.fromNode) && nodeIdSet.has(e.toNode))
      .map((e) => ({
        id: e.id,
        fromNode: e.fromNode,
        fromSide: e.fromSide ?? null,
        fromEnd: e.fromEnd ?? null,
        toNode: e.toNode,
        toSide: e.toSide ?? null,
        toEnd: e.toEnd ?? null,
        color: sanitizeCssColor(e.color, null),
        label: e.label ?? null,
      }));

    const publicDrawings: PublicShareDrawingDto[] = this.mindspace
      .listDrawings(layer.id)
      .map((d) => ({
        id: d.id,
        color: sanitizeCssColor(d.color, '#38BDF8') ?? '#38BDF8',
        width: d.width,
        opacity: d.opacity ?? 1,
        points: d.points.map((p) => ({
          x: p.x,
          y: p.y,
          ...(p.pressure !== undefined ? { pressure: p.pressure } : {}),
        })),
        zIndex: d.zIndex,
      }));

    // Floating Z-notes: only when both share.allowFloatingNotes and layer.globalNotesVisible !== false,
    // and only visible Z-notes anchored to nodes on this layer (or transitively to visible Z-notes).
    let publicZNotes: PublicShareZNoteDto[] = [];
    if (allowFloatingNotes && layer.globalNotesVisible !== false) {
      const allZNotes = this.mindspace.listZNotes(layer.id);
      const reachableZIds = new Set<string>();
      for (const zn of allZNotes) {
        if (zn.isVisible && nodeIdSet.has(zn.targetId)) {
          reachableZIds.add(zn.id);
        }
      }
      let grew = true;
      while (grew) {
        grew = false;
        for (const zn of allZNotes) {
          if (zn.isVisible && !reachableZIds.has(zn.id) && reachableZIds.has(zn.targetId)) {
            reachableZIds.add(zn.id);
            grew = true;
          }
        }
      }
      publicZNotes = allZNotes
        .filter((zn) => reachableZIds.has(zn.id))
        .map((zn): PublicShareZNoteDto => ({
          id: zn.id,
          targetType: zn.targetType,
          targetId: zn.targetId,
          x: zn.x,
          y: zn.y,
          width: zn.width,
          height: zn.height,
          zIndex: zn.zIndex,
          htmlContent: renderMarkdownSafeForPublish(zn.content, {
            dataDir: this.config.dataDir,
            includeDiagrams,
            includeManimSnapshots,
          }),
          color: sanitizeCssColor(zn.color, '#FEF08A') ?? '#FEF08A',
        }));
    }

    // Cross-layer links: strictly exclude invisible links and links to unpublished/expired layers
    const activeSharesByLayer = this.getActiveSharesByLayerId(now);
    const rawLinks = this.mindspace.listLinks({ layerId: layer.id });
    const publicCrossLinks: PublicShareCrossLayerLinkDto[] = [];

    for (const link of rawLinks) {
      if (link.isInvisible) continue;

      let localNodeId: string | null = null;
      let remoteLayerId: string | null = null;
      let remoteNodeId: string | null = null;

      if (link.sourceLayerId === layer.id && nodeIdSet.has(link.sourceNodeId)) {
        localNodeId = link.sourceNodeId;
        remoteLayerId = link.targetLayerId;
        remoteNodeId = link.targetNodeId;
      } else if (link.targetLayerId === layer.id && link.isShared && nodeIdSet.has(link.targetNodeId)) {
        localNodeId = link.targetNodeId;
        remoteLayerId = link.sourceLayerId;
        remoteNodeId = link.sourceNodeId;
      }

      if (!localNodeId || !remoteLayerId || !remoteNodeId) continue;
      const targetShare = activeSharesByLayer.get(remoteLayerId);
      if (!targetShare) continue;

      publicCrossLinks.push({
        id: link.id,
        sourceNodeId: localNodeId,
        targetShareSlug: targetShare.slug,
        targetNodeId: remoteNodeId,
        label: link.label ?? link.sharedEntity ?? null,
      });
    }

    this.db
      .prepare(`UPDATE published_shares SET view_count = view_count + 1 WHERE id = ?`)
      .run(row.id);

    return {
      slug: row.slug,
      title: row.title,
      description: row.description,
      publishedAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms),
      layerName: layer.name,
      nodes: publicNodes,
      edges: publicEdges,
      drawings: publicDrawings,
      zNotes: publicZNotes,
      crossLayerLinks: publicCrossLinks,
    };
  }

  private getActiveSharesByLayerId(nowMs: number): Map<string, PublishedShareRow> {
    const rows = this.db
      .prepare(
        `SELECT * FROM published_shares
         WHERE is_published = 1 AND (expires_at_ms IS NULL OR expires_at_ms > ?)
         ORDER BY updated_at_ms DESC`,
      )
      .all(nowMs) as unknown as PublishedShareRow[];
    const map = new Map<string, PublishedShareRow>();
    for (const r of rows) {
      if (!map.has(r.layer_id)) {
        map.set(r.layer_id, r);
      }
    }
    return map;
  }

  private sanitizeNodeForPublicShare(
    node: MindspaceNode,
    opts: {
      includeCalendarCards: boolean;
      includeDiagrams: boolean;
      includeManimSnapshots: boolean;
    },
  ): PublicShareNodeDto {
    const cal = node.calendarEvent ?? null;
    const isCalendarNode = Boolean(cal) || node.extra?.adstraticaKind === 'calendar-event';
    const isDiagramNode =
      !isCalendarNode &&
      (node.extra?.adstraticaKind === 'diagram' ||
        Boolean(node.diagramDoc) ||
        Boolean(node.file && node.file.toLowerCase().endsWith('.diagram.json')));
    const isManimNode =
      !isCalendarNode && !isDiagramNode && node.extra?.adstraticaKind === 'manim';

    const label =
      cal?.title ||
      node.diagramDoc?.title ||
      node.label ||
      node.text.split('\n')[0]?.replace(/^#+\s*/, '').trim() ||
      null;

    const base: PublicShareNodeDto = {
      id: node.id,
      type: node.type,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      color: sanitizeCssColor(node.color, null),
      displayMode: node.displayMode,
      label,
      htmlContent: '',
      zIndex: node.zIndex,
    };

    if (isCalendarNode && cal) {
      if (opts.includeCalendarCards) {
        base.calendarCard = toPublicCalendarCard(cal);
      } else {
        base.htmlContent = '<div class="share-omitted">Calendar card omitted by share settings</div>';
      }
      return base;
    }

    if (isDiagramNode) {
      if (opts.includeDiagrams) {
        const doc = this.mindspace.resolveNodeDiagramDoc(node);
        if (doc) {
          base.diagramSvg = sanitizeSvgMarkup(renderDiagramToSvgString(doc));
        }
      } else {
        base.htmlContent = '<div class="share-omitted">IT Diagram omitted by share settings</div>';
      }
      return base;
    }

    if (isManimNode) {
      if (opts.includeManimSnapshots) {
        base.manimSnapshot = resolveManimNodeSnapshot(this.config.dataDir, node);
      } else {
        base.htmlContent = '<div class="share-omitted">Manim snapshot omitted by share settings</div>';
      }
      return base;
    }

    // Standard text / file / link node: resolve file Markdown ONLY if explicitly attached to this node
    let markdownSource = node.text || '';
    if (node.file && !node.file.toLowerCase().endsWith('.diagram.json')) {
      try {
        const vaultNote = this.vaultService.getNote(node.file);
        if (vaultNote?.rawMarkdown && (!markdownSource || node.displayMode === 'full-file')) {
          markdownSource = vaultNote.rawMarkdown;
        }
      } catch {
        // Ignore missing/invalid vault file paths
      }
    }

    if (!markdownSource && node.url) {
      const safeUrl = sanitizeHref(node.url);
      if (safeUrl) {
        markdownSource = `[${node.label || safeUrl}](${safeUrl})`;
      }
    }

    base.htmlContent = renderMarkdownSafeForPublish(
      markdownSource || node.label || '',
      {
        dataDir: this.config.dataDir,
        includeDiagrams: opts.includeDiagrams,
        includeManimSnapshots: opts.includeManimSnapshots,
      },
    );

    if (
      opts.includeCalendarCards &&
      node.linkedCalendarEvents &&
      node.linkedCalendarEvents.length > 0
    ) {
      base.linkedCalendarCards = node.linkedCalendarEvents.map(toPublicCalendarCard);
    }

    return base;
  }
}
