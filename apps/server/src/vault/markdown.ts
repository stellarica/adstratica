import path from 'node:path';
import YAML from 'yaml';

export interface ParsedMarkdownNote {
  title: string;
  frontmatter: Record<string, unknown>;
  body: string;
  tags: string[];
  aliases: string[];
  links: Array<{
    targetRaw: string;
    linkType: 'wikilink' | 'embed';
    aliasText: string | null;
  }>;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function stripInlineCodeSpans(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      out += line[i];
      i += 1;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < line.length && line[i + tickCount] === '`') {
      tickCount += 1;
    }
    const closingFence = '`'.repeat(tickCount);
    let searchFrom = i + tickCount;
    let foundClose = -1;
    while (searchFrom < line.length) {
      const idx = line.indexOf(closingFence, searchFrom);
      if (idx === -1) break;
      const beforeOk = idx === 0 || line[idx - 1] !== '`';
      const afterIdx = idx + tickCount;
      const afterOk = afterIdx >= line.length || line[afterIdx] !== '`';
      if (beforeOk && afterOk) {
        foundClose = afterIdx;
        break;
      }
      searchFrom = idx + 1;
    }
    if (foundClose !== -1) {
      out += ' ';
      i = foundClose;
    } else {
      out += closingFence;
      i += tickCount;
    }
  }
  return out;
}

function stripCodeBlocksAndInlineCode(markdown: string): string {
  // Fence-aware line scanner supporting 3+ backtick/tilde fences and inline code spans
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  let activeFence: { char: '`' | '~'; length: number } | null = null;

  for (const line of lines) {
    if (activeFence !== null) {
      output.push(' ');
      const closeMatch = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch) {
        const fence = closeMatch[1];
        const char = fence[0] as '`' | '~';
        if (char === activeFence.char && fence.length >= activeFence.length) {
          activeFence = null;
        }
      }
      continue;
    }

    const openMatch = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openMatch) {
      const fence = openMatch[1];
      const info = openMatch[2] ?? '';
      const char = fence[0] as '`' | '~';
      if (char === '~' || !info.includes('`')) {
        activeFence = { char, length: fence.length };
        output.push(' ');
        continue;
      }
    }

    output.push(stripInlineCodeSpans(line));
  }

  return output.join('\n');
}

function normalizeStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => String(item).trim().replace(/^#/, ''))
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(/[,\s]+/)
      .map((s) => s.trim().replace(/^#/, ''))
      .filter(Boolean);
  }
  return [];
}

export function extractWikilinks(
  body: string,
): Array<{ targetRaw: string; linkType: 'wikilink' | 'embed'; aliasText: string | null }> {
  const scrubbed = stripCodeBlocksAndInlineCode(body);
  const results: Array<{ targetRaw: string; linkType: 'wikilink' | 'embed'; aliasText: string | null }> = [];
  const re = /(!)?\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(scrubbed)) !== null) {
    const isEmbed = Boolean(match[1]);
    const inner = match[2].trim();
    if (!inner) continue;
    const pipeIdx = inner.indexOf('|');
    const targetWithAnchor = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const aliasText = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || null : null;
    const hashIdx = targetWithAnchor.indexOf('#');
    const targetRaw = (hashIdx >= 0 ? targetWithAnchor.slice(0, hashIdx) : targetWithAnchor).trim();
    if (!targetRaw) continue;
    results.push({
      targetRaw,
      linkType: isEmbed ? 'embed' : 'wikilink',
      aliasText,
    });
  }
  return results;
}

export function extractInlineTags(body: string): string[] {
  const scrubbed = stripCodeBlocksAndInlineCode(body);
  const tags = new Set<string>();
  const re = /(?:^|[\s(])#([a-zA-Z0-9_\-/]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(scrubbed)) !== null) {
    const tag = match[1];
    if (tag && !/^\d+$/.test(tag)) {
      tags.add(tag);
    }
  }
  return Array.from(tags);
}

export function parseMarkdownDocument(rawMarkdown: string, relPath: string): ParsedMarkdownNote {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');
  let frontmatter: Record<string, unknown> = {};
  let body = normalized;

  const fmMatch = FRONTMATTER_RE.exec(normalized);
  if (fmMatch) {
    try {
      const parsed = YAML.parse(fmMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        frontmatter = parsed as Record<string, unknown>;
      }
    } catch {
      // Preserve body safely if frontmatter YAML is malformed
      frontmatter = {};
    }
    body = normalized.slice(fmMatch[0].length);
  }

  let title = typeof frontmatter.title === 'string' && frontmatter.title.trim()
    ? frontmatter.title.trim()
    : '';

  if (!title) {
    const headingMatch = /^#\s+(.+)$/m.exec(body);
    if (headingMatch?.[1]) {
      title = headingMatch[1].trim();
    } else {
      title = path.posix.basename(relPath, path.posix.extname(relPath));
    }
  }

  const fmTags = normalizeStringArray(frontmatter.tags);
  const inlineTags = extractInlineTags(body);
  const tags = Array.from(new Set([...fmTags, ...inlineTags]));
  const aliases = Array.from(new Set(normalizeStringArray(frontmatter.aliases)));
  const links = extractWikilinks(body);

  return {
    title,
    frontmatter,
    body,
    tags,
    aliases,
    links,
  };
}

export function serializeMarkdownDocument(
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const keys = Object.keys(frontmatter);
  if (keys.length === 0) {
    return body;
  }
  const yamlText = YAML.stringify(frontmatter, { lineWidth: 0 }).trimEnd();
  const cleanBody = body.replace(/^\n+/, '');
  return `---\n${yamlText}\n---\n${cleanBody ? `${cleanBody}` : ''}`;
}

export function upsertMarkerSectionInMarkdown(
  rawMarkdown: string,
  markerName: string,
  newContent: string,
): string {
  const cleanMarker = markerName.replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
  const startMarker = `<!-- ADSTRATICA:${cleanMarker}:START -->`;
  const endMarker = `<!-- ADSTRATICA:${cleanMarker}:END -->`;
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');

  const startIdx = normalized.indexOf(startMarker);
  const endIdx = normalized.indexOf(endMarker);

  const block = `${startMarker}\n${newContent.trimEnd()}\n${endMarker}`;

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = normalized.slice(0, startIdx);
    const after = normalized.slice(endIdx + endMarker.length);
    return `${before}${block}${after}`;
  }

  const trimmed = normalized.trimEnd();
  if (!trimmed) {
    return `${block}\n`;
  }
  return `${trimmed}\n\n${block}\n`;
}
