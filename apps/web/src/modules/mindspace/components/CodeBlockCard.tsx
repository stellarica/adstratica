import { Play, Terminal } from 'lucide-react';
import type { CodeExecResult } from '@adstratica/shared';

export interface CodeBlockCardProps {
  blockId: string;
  language: string;
  code: string;
  isExecutable: boolean;
  isRunning?: boolean;
  result?: CodeExecResult | null;
  error?: string | null;
  onRequestRun?: (blockId: string, language: string, code: string) => void;
}

export function CodeBlockCard({
  blockId,
  language,
  code,
  isExecutable,
  isRunning = false,
  result,
  error,
  onRequestRun,
}: CodeBlockCardProps) {
  return (
    <div
      data-testid={`mindspace-code-block-${blockId}`}
      data-language={language}
      role="region"
      aria-label={`Code block ${language}`}
      className="my-2 overflow-hidden rounded-lg border text-xs"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-1.5"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase" style={{ color: 'var(--text-muted)' }}>
          <Terminal className="h-3.5 w-3.5" />
          <span>{language || 'text'}</span>
        </div>
        {isExecutable && onRequestRun && (
          <button
            type="button"
            disabled={isRunning}
            onClick={(e) => {
              e.stopPropagation();
              onRequestRun(blockId, language, code);
            }}
            className="mindspace-no-print inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: '#ffffff' }}
          >
            <Play className="h-3 w-3" />
            {isRunning ? 'Running...' : 'Run'}
          </button>
        )}
      </div>

      <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
        <code className={`language-${language || 'text'}`}>{code}</code>
      </pre>

      {error && (
        <div
          className="border-t px-3 py-2 text-xs"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      {result && (
        <div
          className="space-y-1 border-t px-3 py-2 font-mono text-[11px]"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <div className="flex flex-wrap items-center gap-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            <span>
              exit: <strong>{result.exitCode ?? 'null'}</strong>
            </span>
            <span>duration: {result.durationMs}ms</span>
            {result.timedOut && <span style={{ color: 'var(--danger)' }}>TIMED OUT</span>}
            {result.truncated && <span style={{ color: 'var(--danger)' }}>TRUNCATED</span>}
          </div>
          {result.stdout && (
            <pre className="whitespace-pre-wrap break-words" style={{ color: 'var(--text-primary)' }}>
              {result.stdout}
            </pre>
          )}
          {result.stderr && (
            <pre className="whitespace-pre-wrap break-words" style={{ color: 'var(--danger)' }}>
              {result.stderr}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
