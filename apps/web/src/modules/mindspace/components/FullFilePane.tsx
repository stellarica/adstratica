import { useEffect, useState } from 'react';
import { BookOpen, Edit3, Eye, Film, Network, Play, Plus, X } from 'lucide-react';
import {
  createEmptyDiagramDoc,
  type CodeExecResult,
  type FloatingZNote,
  type LatexCompileResponse,
  type ManimOutputFormat,
  type ManimQuality,
  type MindspaceCrossLayerLink,
  type MindspaceNode,
} from '@adstratica/shared';
import { vaultApi } from '../../../api/client';
import { DiagramRenderer } from '../../diagrams/DiagramRenderer';
import { mindspaceApi } from '../api';
import { FloatingZNoteCard } from './FloatingZNoteCard';
import { ManimBlockPlayer } from './ManimBlockPlayer';
import { MarkdownLatexRenderer } from './MarkdownLatexRenderer';

export interface FullFilePaneProps {
  node: MindspaceNode | null;
  wikilinkNote?: { title: string; relPath: string; content: string } | null;
  links: MindspaceCrossLayerLink[];
  zNotes: FloatingZNote[];
  globalNotesVisible: boolean;
  codeResults: Record<string, CodeExecResult>;
  codeErrors: Record<string, string>;
  runningBlockId: string | null;
  onClose: () => void;
  onSaveMarkdown: (nodeId: string, relPath: string | null, content: string) => void;
  onAddFullFileZNote: (nodeId: string) => void;
  onBringToFront: (noteId: string) => void;
  onSendToBack: (noteId: string) => void;
  onToggleZNoteVisible: (noteId: string, visible: boolean) => void;
  onUpdateZNotePosition: (noteId: string, x: number, y: number) => void;
  onUpdateZNoteContent: (noteId: string, content: string) => void;
  onAddNestedZNote: (parent: FloatingZNote) => void;
  onDeleteZNote: (noteId: string) => void;
  onNavigateLayer: (layerId: string) => void;
  onRequestRunCode: (blockId: string, language: string, code: string) => void;
  onOpenWikilink: (target: string) => void;
  onSaveVaultNote?: (relPath: string, content: string) => Promise<void> | void;
  onOpenDiagramEditor?: (node: MindspaceNode) => void;
  onUpdateNodeExtra?: (nodeId: string, extraPatch: Record<string, unknown>) => Promise<void> | void;
}

export function FullFilePane({
  node,
  wikilinkNote,
  links,
  zNotes,
  globalNotesVisible,
  codeResults,
  codeErrors,
  runningBlockId,
  onClose,
  onSaveMarkdown,
  onAddFullFileZNote,
  onBringToFront,
  onSendToBack,
  onToggleZNoteVisible,
  onUpdateZNotePosition,
  onUpdateZNoteContent,
  onAddNestedZNote,
  onDeleteZNote,
  onNavigateLayer,
  onRequestRunCode,
  onOpenWikilink,
  onSaveVaultNote,
  onOpenDiagramEditor,
  onUpdateNodeExtra,
}: FullFilePaneProps) {
  const isDiagramNode = Boolean(
    !wikilinkNote &&
      node &&
      (node.extra?.adstraticaKind === 'diagram' ||
        Boolean(node.diagramDoc) ||
        Boolean(node.file && node.file.toLowerCase().endsWith('.diagram.json'))),
  );
  const isManimNode = Boolean(
    !wikilinkNote && !isDiagramNode && node && node.extra?.adstraticaKind === 'manim',
  );
  const [content, setContent] = useState<string>(wikilinkNote?.content ?? node?.text ?? '');
  const [editing, setEditing] = useState(false);
  const [showTexTool, setShowTexTool] = useState(false);
  const [texEngine, setTexEngine] = useState<'pdflatex' | 'xelatex' | 'lualatex'>('pdflatex');
  const [texPreamble, setTexPreamble] = useState('\\usepackage{amsmath,amssymb}');
  const [texPreview, setTexPreview] = useState<LatexCompileResponse | null>(null);
  const [texBusy, setTexBusy] = useState(false);

  useEffect(() => {
    setTexPreview(null);
  }, [node?.id, wikilinkNote?.relPath]);

  useEffect(() => {
    if (wikilinkNote) {
      setContent(wikilinkNote.content);
      setEditing(false);
      return;
    }
    if (!node) return;
    setContent(node.text || '');
    setEditing(false);
    if (node.file && !node.file.toLowerCase().endsWith('.diagram.json')) {
      let active = true;
      void vaultApi
        .getNote(node.file)
        .then((dto) => {
          if (active && dto.rawMarkdown) {
            setContent(dto.rawMarkdown);
          }
        })
        .catch(() => {
          // keep node.text
        });
      return () => {
        active = false;
      };
    }
  }, [node, wikilinkNote]);

  if (!node && !wikilinkNote) return null;

  const effectiveDiagramDoc =
    isDiagramNode && node
      ? (node.diagramDoc ??
        createEmptyDiagramDoc({ title: node.label || node.file || 'Architecture Diagram' }))
      : null;

  const title = wikilinkNote
    ? wikilinkNote.title
    : effectiveDiagramDoc?.title ||
      node?.label ||
      node?.file ||
      node?.text.split('\n')[0]?.replace(/^#+\s*/, '') ||
      node?.id ||
      '';

  const directFullFileZNotes = node
    ? zNotes.filter(
        (zn) =>
          (zn.targetType === 'full-file' || zn.targetType === 'full_file') &&
          zn.targetId === node.id,
      )
    : [];
  const fullFileZNoteIdSet = new Set(directFullFileZNotes.map((zn) => zn.id));
  let addedNested = true;
  while (addedNested) {
    addedNested = false;
    for (const zn of zNotes) {
      if (!fullFileZNoteIdSet.has(zn.id) && fullFileZNoteIdSet.has(zn.targetId)) {
        fullFileZNoteIdSet.add(zn.id);
        addedNested = true;
      }
    }
  }
  const fullFileZNotes = zNotes.filter((zn) => fullFileZNoteIdSet.has(zn.id));

  const nodeLinks = node
    ? links.filter((l) => l.sourceNodeId === node.id || l.targetNodeId === node.id)
    : [];

  const handleCompileCustomTex = async () => {
    setTexBusy(true);
    try {
      const res = await mindspaceApi.compileLatex({
        engine: texEngine,
        preamble: texPreamble,
        body: content,
        outputFormat: 'svg',
      });
      setTexPreview(res);
    } catch (err) {
      setTexPreview({
        ok: false,
        outputBase64: null,
        mimeType: 'text/plain',
        log: err instanceof Error ? err.message : String(err),
        error: err instanceof Error ? err.message : 'TeX Live compilation failed',
      });
    } finally {
      setTexBusy(false);
    }
  };

  return (
    <section
      data-testid="mindspace-fullfile-pane"
      data-node-id={node?.id ?? ''}
      data-layer-id={node?.layerId ?? ''}
      role="complementary"
      aria-label="Full file expansion"
      className="flex h-full w-full flex-col border-l md:w-[440px] lg:w-[500px] shrink-0 overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      <div
        className="mindspace-no-print flex items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isDiagramNode ? (
            <Network className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
          ) : isManimNode ? (
            <Film className="h-4 w-4 shrink-0 text-violet-400" />
          ) : (
            <BookOpen className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
          )}
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold">{title}</h3>
            {(wikilinkNote?.relPath || node?.file) && (
              <p className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {wikilinkNote?.relPath ?? node?.file}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isDiagramNode && node ? (
            <>
              {onOpenDiagramEditor && (
                <button
                  type="button"
                  data-testid="fullfile-edit-diagram-btn"
                  onClick={() => onOpenDiagramEditor(node)}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  Edit Diagram
                </button>
              )}
              <button
                type="button"
                onClick={() => onAddFullFileZNote(node.id)}
                className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                Z-Note
              </button>
            </>
          ) : node ? (
            <>
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {editing ? <Eye className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
                {editing ? 'Preview' : 'Edit'}
              </button>
              <button
                type="button"
                onClick={() => onAddFullFileZNote(node.id)}
                className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                Z-Note
              </button>
              <button
                type="button"
                onClick={() => setShowTexTool((v) => !v)}
                className="rounded border px-2 py-1 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                TeX Live
              </button>
            </>
          ) : wikilinkNote && onSaveVaultNote ? (
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {editing ? <Eye className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
              {editing ? 'Preview' : 'Edit'}
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Close full file pane"
            onClick={onClose}
            className="rounded p-1 hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showTexTool && (
        <div
          className="mindspace-no-print space-y-2 border-b p-3 text-xs"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
        >
          <div className="flex items-center gap-2">
            <select
              aria-label="TeX engine"
              value={texEngine}
              onChange={(e) => setTexEngine(e.target.value as 'pdflatex' | 'xelatex' | 'lualatex')}
              className="rounded border px-2 py-1"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <option value="pdflatex">pdflatex</option>
              <option value="xelatex">xelatex</option>
              <option value="lualatex">lualatex</option>
            </select>
            <button
              type="button"
              disabled={texBusy}
              onClick={handleCompileCustomTex}
              className="inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Play className="h-3 w-3" />
              {texBusy ? 'Compiling...' : 'Compile with TeX Live'}
            </button>
          </div>
          <textarea
            rows={2}
            value={texPreamble}
            onChange={(e) => setTexPreamble(e.target.value)}
            placeholder="Custom LaTeX preamble (\usepackage{...})"
            className="w-full rounded border p-1.5 font-mono text-[11px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          />
          {texPreview && (
            <div>
              {texPreview.ok && texPreview.dataBase64 ? (
                <div className="rounded border bg-white p-2">
                  <img
                    src={`data:${texPreview.mimeType};base64,${texPreview.dataBase64}`}
                    alt="TeX Live Preview"
                    className="max-w-full h-auto"
                  />
                </div>
              ) : (
                <div role="alert" className="rounded border p-2 text-[11px]" style={{ color: 'var(--danger)' }}>
                  {texPreview.error ?? 'Compilation failed'}
                  {texPreview.log && <pre className="mt-1 max-h-24 overflow-auto">{texPreview.log}</pre>}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {isDiagramNode && effectiveDiagramDoc && node ? (
          <DiagramRenderer
            doc={effectiveDiagramDoc}
            zoomable
            showHeader
            maxHeight={520}
            minHeight={260}
            testId={`fullfile-diagram-${node.id}`}
            onEdit={onOpenDiagramEditor ? () => onOpenDiagramEditor(node) : undefined}
            onDoubleClick={() => onOpenDiagramEditor?.(node)}
          />
        ) : isManimNode && node ? (
          <ManimBlockPlayer
            blockId={`fullfile_${node.id}`}
            code={content}
            defaultShowCode
            initialQuality={
              node.extra?.manimQuality === 'qm' || node.extra?.manimQuality === 'qh'
                ? (node.extra.manimQuality as ManimQuality)
                : 'ql'
            }
            initialFormat={
              node.extra?.manimFormat === 'gif' ? ('gif' as ManimOutputFormat) : 'mp4'
            }
            initialSceneName={
              typeof node.extra?.manimSceneName === 'string'
                ? node.extra.manimSceneName
                : undefined
            }
            initialCacheKey={
              typeof node.extra?.manimCacheKey === 'string'
                ? node.extra.manimCacheKey
                : null
            }
            onSaveCode={(nextCode) => {
              setContent(nextCode);
              onSaveMarkdown(node.id, node.file ?? null, nextCode);
            }}
            onArtifactRendered={(art) =>
              onUpdateNodeExtra?.(node.id, {
                manimCacheKey: art.cacheKey,
                manimQuality: art.quality,
                manimFormat: art.format,
                manimSceneName: art.sceneName,
              })
            }
          />
        ) : editing && (node || (wikilinkNote && onSaveVaultNote)) ? (
          <div className="space-y-2">
            <textarea
              rows={16}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="w-full rounded-lg border p-3 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded border px-3 py-1.5 text-xs"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (node) {
                    onSaveMarkdown(node.id, node.file ?? null, content);
                  } else if (wikilinkNote && onSaveVaultNote) {
                    void onSaveVaultNote(wikilinkNote.relPath, content);
                  }
                  setEditing(false);
                }}
                className="rounded px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save Note
              </button>
            </div>
          </div>
        ) : (
          <MarkdownLatexRenderer
            markdown={content}
            scopeId={node?.id ?? wikilinkNote?.relPath ?? 'fullfile'}
            codeResults={codeResults}
            codeErrors={codeErrors}
            runningBlockId={runningBlockId}
            onRequestRunCode={onRequestRunCode}
            onOpenWikilink={onOpenWikilink}
            onUpdateMarkdown={
              node
                ? (nextMd) => {
                    setContent(nextMd);
                    onSaveMarkdown(node.id, node.file ?? null, nextMd);
                  }
                : wikilinkNote && onSaveVaultNote
                  ? async (nextMd) => {
                      setContent(nextMd);
                      await onSaveVaultNote(wikilinkNote.relPath, nextMd);
                    }
                  : undefined
            }
          />
        )}

        {nodeLinks.length > 0 && (
          <div className="border-t pt-3 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Linked References
            </div>
            {nodeLinks.map((l) => {
              const targetLayer = l.sourceNodeId === node?.id ? l.targetLayerId : l.sourceLayerId;
              const label =
                l.sourceNodeId === node?.id
                  ? (l.targetNodeText || l.label || l.targetNodeId)
                  : (l.sourceNodeText || l.label || l.sourceNodeId);
              return (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => onNavigateLayer(targetLayer)}
                  className="block w-full rounded border px-2.5 py-1.5 text-left text-xs hover:opacity-90"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {fullFileZNotes.length > 0 && (
          <div className="border-t pt-3 space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Full-File Floating Z-Notes
            </div>
            <div className="space-y-2">
              {fullFileZNotes.map((zn) => (
                <FloatingZNoteCard
                  key={zn.id}
                  note={zn}
                  globalNotesVisible={globalNotesVisible}
                  embedded
                  onBringToFront={onBringToFront}
                  onSendToBack={onSendToBack}
                  onToggleVisible={onToggleZNoteVisible}
                  onUpdatePosition={onUpdateZNotePosition}
                  onUpdateContent={onUpdateZNoteContent}
                  onAddNestedNote={onAddNestedZNote}
                  onDelete={onDeleteZNote}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
