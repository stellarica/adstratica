import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { marked } from 'marked';
import {
  ADSTRATICA_DIAGRAM_FENCE,
  createEmptyDiagramDoc,
  parseDiagramJson,
  replaceDiagramFencedBlock,
  type AdstraticaDiagramDoc,
  type CodeExecResult,
  type DiagramValidationResult,
  type LatexCompileResponse,
} from '@adstratica/shared';
import { DiagramEditor } from '../../diagrams/DiagramEditor';
import { DiagramRenderer } from '../../diagrams/DiagramRenderer';
import { mindspaceApi } from '../api';
import { CodeBlockCard } from './CodeBlockCard';
import { ManimBlockPlayer } from './ManimBlockPlayer';

const EXECUTABLE_LANGUAGES = new Set([
  'python',
  'python3',
  'py',
  'node',
  'nodejs',
  'js',
  'javascript',
  'bash',
  'sh',
  'ruby',
  'rb',
  'lua',
  'c',
  'cpp',
  'c++',
]);

const texClientCache = new Map<string, LatexCompileResponse>();

function stableHash32(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function TexLiveBlock({
  body,
  engine = 'pdflatex',
  preamble = '',
}: {
  body: string;
  engine?: 'pdflatex' | 'xelatex' | 'lualatex';
  preamble?: string;
}) {
  const cacheKey = `${engine}\0${preamble}\0${body}`;
  const [state, setState] = useState<{
    loading: boolean;
    res: LatexCompileResponse | null;
  }>(() => {
    const cached = texClientCache.get(cacheKey);
    return cached ? { loading: false, res: cached } : { loading: true, res: null };
  });

  useEffect(() => {
    const cached = texClientCache.get(cacheKey);
    if (cached) {
      setState({ loading: false, res: cached });
      return;
    }
    let active = true;
    setState({ loading: true, res: null });
    void mindspaceApi
      .compileLatex({ engine, preamble, body, outputFormat: 'svg' })
      .then((res) => {
        texClientCache.set(cacheKey, res);
        if (active) setState({ loading: false, res });
      })
      .catch((err) => {
        if (active) {
          setState({
            loading: false,
            res: {
              ok: false,
              outputBase64: null,
              mimeType: 'text/plain',
              log: err instanceof Error ? err.message : String(err),
              error: err instanceof Error ? err.message : 'TeX Live compile error',
            },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [cacheKey, engine, preamble, body]);

  if (state.loading) {
    return (
      <div
        className="my-2 rounded-lg border px-3 py-2 text-xs"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
      >
        Compiling TeX Live ({engine})...
      </div>
    );
  }

  if (state.res?.ok && (state.res.dataBase64 || state.res.outputBase64 || state.res.svg)) {
    const b64 = state.res.dataBase64 ?? state.res.outputBase64;
    const src = b64
      ? `data:${state.res.mimeType || 'image/svg+xml'};base64,${b64}`
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(state.res.svg ?? '')}`;
    return (
      <div
        className="my-2 overflow-x-auto rounded-lg border bg-white p-2"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <img src={src} alt="TeX Live rendered output" className="max-w-full h-auto" />
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="my-2 rounded-lg border p-2.5 text-xs"
      style={{
        borderColor: 'var(--danger)',
        backgroundColor: 'var(--bg-elevated)',
        color: 'var(--danger)',
      }}
    >
      <div className="font-semibold">
        TeX Live Compilation Error: {state.res?.error ?? 'Failed to compile'}
      </div>
      {state.res?.log && (
        <pre className="mt-1 max-h-28 overflow-auto font-mono text-[10px] whitespace-pre-wrap">
          {state.res.log}
        </pre>
      )}
    </div>
  );
}

type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; blockId: string; language: string; code: string }
  | { kind: 'texlive'; code: string }
  | { kind: 'manim'; manimBlockIndex: number; blockId: string; code: string }
  | {
      kind: 'diagram';
      diagramBlockIndex: number;
      rawJson: string;
      parsed: DiagramValidationResult;
    };

function replaceManimFencedBlock(
  markdown: string,
  targetManimIndex: number,
  nextCode: string,
): string {
  const lines = markdown.split(/(\r?\n)/);
  let offset = 0;
  let inFence = false;
  let activeFenceChar = '';
  let activeFenceLen = 0;
  let activeLang = '';
  let contentStartOffset = 0;
  let manimIdx = 0;

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const newline = lines[i + 1] ?? '';
    const lineTotalLen = line.length + newline.length;

    if (!inFence) {
      const openMatch = /^([ \t]*)(`{3,}|~{3,})([ \t]*[a-zA-Z0-9_+-]*)[ \t]*$/.exec(line);
      if (openMatch) {
        inFence = true;
        activeFenceChar = openMatch[2]![0]!;
        activeFenceLen = openMatch[2]!.length;
        activeLang = (openMatch[3] ?? '').trim().toLowerCase() || 'text';
        contentStartOffset = offset + lineTotalLen;
      }
    } else {
      const closeRe = new RegExp(`^[ \\t]*\\${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        if (activeLang === 'manim') {
          if (manimIdx === targetManimIndex) {
            const normalized = nextCode.endsWith('\n') ? nextCode : `${nextCode}\n`;
            return markdown.slice(0, contentStartOffset) + normalized + markdown.slice(offset);
          }
          manimIdx += 1;
        }
        inFence = false;
        activeFenceChar = '';
        activeFenceLen = 0;
        activeLang = '';
      }
    }

    offset += lineTotalLen;
  }

  return markdown;
}

function splitMarkdownSegments(markdown: string, scopeId: string): Segment[] {
  const segments: Segment[] = [];
  const lines = markdown.split(/(\r?\n)/);
  let offset = 0;
  let lastIdx = 0;
  let blockIndex = 0;
  let diagramBlockIndex = 0;
  let manimBlockIndex = 0;

  let inFence = false;
  let activeFenceChar = '';
  let activeFenceLen = 0;
  let activeLang = '';
  let blockStartOffset = 0;
  let contentStartOffset = 0;

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const newline = lines[i + 1] ?? '';
    const lineTotalLen = line.length + newline.length;

    if (!inFence) {
      const openMatch = /^([ \t]*)(`{3,}|~{3,})([ \t]*[a-zA-Z0-9_+-]*)[ \t]*$/.exec(line);
      if (openMatch) {
        inFence = true;
        activeFenceChar = openMatch[2]![0]!;
        activeFenceLen = openMatch[2]!.length;
        activeLang = (openMatch[3] ?? '').trim().toLowerCase() || 'text';
        blockStartOffset = offset;
        contentStartOffset = offset + lineTotalLen;
      }
    } else {
      const closeRe = new RegExp(`^[ \\t]*\\${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        const blockEndOffset = offset + line.length;
        if (blockStartOffset > lastIdx) {
          segments.push({ kind: 'markdown', text: markdown.slice(lastIdx, blockStartOffset) });
        }
        const code = markdown.slice(contentStartOffset, offset).replace(/\r?\n$/, '');
        if (activeLang === 'latex-live' || activeLang === 'tex') {
          segments.push({ kind: 'texlive', code });
        } else if (activeLang === 'manim') {
          const blockId = `${scopeId}_manim_${manimBlockIndex}_${stableHash32(code)}`;
          segments.push({ kind: 'manim', manimBlockIndex, blockId, code });
          manimBlockIndex += 1;
        } else if (activeLang === ADSTRATICA_DIAGRAM_FENCE) {
          segments.push({
            kind: 'diagram',
            diagramBlockIndex,
            rawJson: code,
            parsed: parseDiagramJson(code),
          });
          diagramBlockIndex += 1;
        } else {
          const blockId = `${scopeId}_${blockIndex}_${stableHash32(code)}`;
          segments.push({ kind: 'code', blockId, language: activeLang, code });
        }
        blockIndex += 1;
        lastIdx = blockEndOffset;
        inFence = false;
        activeFenceChar = '';
        activeFenceLen = 0;
        activeLang = '';
      }
    }

    offset += lineTotalLen;
  }

  if (lastIdx < markdown.length) {
    segments.push({ kind: 'markdown', text: markdown.slice(lastIdx) });
  }

  return segments;
}

function renderMarkdownChunkToHtml(chunk: string): string {
  const tokens: Array<{ key: string; html: string }> = [];
  let idx = 0;
  // IMPORTANT: avoid '_' or '*' in placeholder tokens so marked does not treat them as emphasis
  const nextKey = (tag: string) => `XADS${tag}${idx++}X`;

  // 1. Protect inline code spans
  let working = chunk.replace(/`([^`\n]+)`/g, (_m, inner: string) => {
    const key = nextKey('IC');
    tokens.push({ key, html: `<code>${escapeHtml(inner)}</code>` });
    return key;
  });

  // 2. Display math $$...$$
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) => {
    const key = nextKey('MD');
    const html = katex.renderToString(expr.trim(), {
      displayMode: true,
      throwOnError: false,
      strict: false,
    });
    tokens.push({ key, html: `<div class="my-2 overflow-x-auto">${html}</div>` });
    return `\n\n${key}\n\n`;
  });

  // 3. Inline math $...$ (avoid false positives on currency like "$450.000 y $500.000")
  working = working.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\\|\s)\$(?!\d)/g, (_m, expr: string) => {
    const key = nextKey('MI');
    const html = katex.renderToString(expr.trim(), {
      displayMode: false,
      throwOnError: false,
      strict: false,
    });
    tokens.push({ key, html });
    return key;
  });

  // 4. [[Wikilinks]]
  working = working.replace(
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
    (_m, target: string, alias?: string) => {
      const cleanTarget = target.trim();
      const label = (alias ?? cleanTarget).trim();
      const key = nextKey('WL');
      tokens.push({
        key,
        html: `<button type="button" data-wikilink="${escapeHtml(cleanTarget)}" class="underline font-medium cursor-pointer" style="color: var(--accent)">${escapeHtml(label)}</button>`,
      });
      return key;
    },
  );

  const rawHtml = marked.parse(working, { gfm: true, breaks: true, async: false }) as string;

  let restored = rawHtml;
  for (const t of tokens) {
    restored = restored.split(t.key).join(t.html);
  }

  return DOMPurify.sanitize(restored, {
    ADD_TAGS: [
      'math',
      'semantics',
      'mrow',
      'mi',
      'mo',
      'mn',
      'ms',
      'mspace',
      'mtext',
      'mfrac',
      'msqrt',
      'mroot',
      'msup',
      'msub',
      'msubsup',
      'munder',
      'mover',
      'munderover',
      'mtable',
      'mtr',
      'mtd',
      'annotation',
      'input',
      'button',
    ],
    ADD_ATTR: [
      'data-wikilink',
      'aria-hidden',
      'xmlns',
      'encoding',
      'mathvariant',
      'stretchy',
      'fence',
      'separator',
      'accent',
      'lspace',
      'rspace',
      'columnalign',
      'rowalign',
      'columnspacing',
      'rowspacing',
      'type',
      'checked',
      'disabled',
      'style',
    ],
  });
}

export interface MarkdownLatexRendererProps {
  markdown: string;
  scopeId: string;
  codeResults?: Record<string, CodeExecResult>;
  codeErrors?: Record<string, string>;
  runningBlockId?: string | null;
  onRequestRunCode?: (blockId: string, language: string, code: string) => void;
  onOpenWikilink?: (target: string) => void;
  onUpdateMarkdown?: (nextMarkdown: string) => Promise<void> | void;
}

export function MarkdownLatexRenderer({
  markdown,
  scopeId,
  codeResults = {},
  codeErrors = {},
  runningBlockId = null,
  onRequestRunCode,
  onOpenWikilink,
  onUpdateMarkdown,
}: MarkdownLatexRendererProps) {
  const segments = useMemo(() => splitMarkdownSegments(markdown, scopeId), [markdown, scopeId]);
  const [editingDiagramBlock, setEditingDiagramBlock] = useState<{
    diagramBlockIndex: number;
    doc: AdstraticaDiagramDoc;
  } | null>(null);

  const handleContainerClick = (e: MouseEvent<HTMLDivElement>) => {
    const targetEl = (e.target as HTMLElement | null)?.closest('[data-wikilink]') as
      | HTMLElement
      | null;
    if (targetEl) {
      e.stopPropagation();
      const linkTarget = targetEl.getAttribute('data-wikilink');
      if (linkTarget && onOpenWikilink) {
        onOpenWikilink(linkTarget);
      }
    }
  };

  return (
    <div
      className="mindspace-markdown space-y-2 text-sm leading-relaxed break-words [&_h1]:text-lg [&_h1]:font-bold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:opacity-85 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:px-2 [&_td]:py-1"
      onClick={handleContainerClick}
    >
      {segments.map((seg, idx) => {
        if (seg.kind === 'texlive') {
          return <TexLiveBlock key={`tex_${idx}`} body={seg.code} />;
        }
        if (seg.kind === 'manim') {
          return (
            <ManimBlockPlayer
              key={seg.blockId}
              blockId={seg.blockId}
              code={seg.code}
              onSaveCode={
                onUpdateMarkdown
                  ? async (nextCode) => {
                      const nextMd = replaceManimFencedBlock(
                        markdown,
                        seg.manimBlockIndex,
                        nextCode,
                      );
                      await onUpdateMarkdown(nextMd);
                    }
                  : undefined
              }
            />
          );
        }
        if (seg.kind === 'diagram') {
          if (seg.parsed.ok) {
            const parsedDoc = seg.parsed.doc;
            return (
              <div key={`diag_${seg.diagramBlockIndex}`} className="my-2">
                <DiagramRenderer
                  doc={parsedDoc}
                  zoomable
                  showHeader
                  maxHeight={420}
                  minHeight={180}
                  testId={`markdown-diagram-${seg.diagramBlockIndex}`}
                  editTestId={`markdown-edit-diagram-${seg.diagramBlockIndex}`}
                  onEdit={
                    onUpdateMarkdown
                      ? () =>
                          setEditingDiagramBlock({
                            diagramBlockIndex: seg.diagramBlockIndex,
                            doc: parsedDoc,
                          })
                      : undefined
                  }
                />
              </div>
            );
          }
          return (
            <div
              key={`diag_err_${seg.diagramBlockIndex}`}
              role="alert"
              className="my-2 rounded-lg border p-3 text-xs space-y-2"
              style={{
                borderColor: 'var(--danger)',
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--danger)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  Invalid adstratica-diagram JSON: {seg.parsed.error}
                </span>
                {onUpdateMarkdown && (
                  <button
                    type="button"
                    data-testid={`markdown-edit-diagram-${seg.diagramBlockIndex}`}
                    onClick={() =>
                      setEditingDiagramBlock({
                        diagramBlockIndex: seg.diagramBlockIndex,
                        doc: createEmptyDiagramDoc({ title: 'Recovered Diagram' }),
                      })
                    }
                    className="rounded px-2 py-1 text-[11px] font-medium text-white"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    Edit Diagram
                  </button>
                )}
              </div>
            </div>
          );
        }
        if (seg.kind === 'code') {
          return (
            <CodeBlockCard
              key={seg.blockId}
              blockId={seg.blockId}
              language={seg.language}
              code={seg.code}
              isExecutable={EXECUTABLE_LANGUAGES.has(seg.language)}
              isRunning={runningBlockId === seg.blockId}
              result={codeResults[seg.blockId] ?? null}
              error={codeErrors[seg.blockId] ?? null}
              onRequestRun={onRequestRunCode}
            />
          );
        }
        const html = renderMarkdownChunkToHtml(seg.text);
        return (
          <div
            key={`md_${idx}`}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}

      {editingDiagramBlock && (
        <DiagramEditor
          isOpen
          initialDoc={editingDiagramBlock.doc}
          onSave={async (updatedDoc) => {
            const nextMarkdown = replaceDiagramFencedBlock(
              markdown,
              editingDiagramBlock.diagramBlockIndex,
              updatedDoc,
            );
            await onUpdateMarkdown?.(nextMarkdown);
            setEditingDiagramBlock(null);
          }}
          onClose={() => setEditingDiagramBlock(null)}
        />
      )}
    </div>
  );
}
