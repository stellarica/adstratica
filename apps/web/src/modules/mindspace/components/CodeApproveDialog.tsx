import { useEffect, useState } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { computeSha256Hex } from '../api';

export interface PendingCodeExecution {
  blockId: string;
  language: string;
  code: string;
}

export interface CodeApproveDialogProps {
  pending: PendingCodeExecution | null;
  isSubmitting: boolean;
  onConfirm: (payload: {
    blockId: string;
    language: string;
    code: string;
    codeHash: string;
    stdin: string;
  }) => void;
  onCancel: () => void;
}

export function CodeApproveDialog({
  pending,
  isSubmitting,
  onConfirm,
  onCancel,
}: CodeApproveDialogProps) {
  const [codeHash, setCodeHash] = useState<string>('');
  const [stdin, setStdin] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (!pending) {
      setCodeHash('');
      setStdin('');
      return;
    }
    void computeSha256Hex(pending.code).then((hash) => {
      if (active) setCodeHash(hash);
    });
    return () => {
      active = false;
    };
  }, [pending]);

  if (!pending) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="code-approve-title"
        data-testid="mindspace-code-approve-dialog"
        data-language={pending.language}
        data-code-hash={codeHash}
        className="w-full max-w-xl rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5" style={{ color: 'var(--accent)' }} />
            <h3 id="code-approve-title" className="text-base font-semibold">
              Approve Sandboxed Code Execution
            </h3>
          </div>
          <button
            type="button"
            aria-label="Close approval dialog"
            onClick={onCancel}
            className="rounded p-1 hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
          Code runs inside an isolated <code>bubblewrap</code> (<code>bwrap</code>) sandbox with{' '}
          <code>--unshare-net</code> (no network), ephemeral tmpfs, 5s CPU limit, and memory/output caps.
        </p>

        <div className="mt-3 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span>
              Language: <strong className="uppercase">{pending.language}</strong>
            </span>
            <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
              SHA-256: {codeHash ? `${codeHash.slice(0, 16)}...` : 'computing...'}
            </span>
          </div>

          <pre
            className="max-h-56 overflow-auto rounded-lg border p-3 font-mono text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <code>{pending.code}</code>
          </pre>

          <label className="block space-y-1">
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Optional stdin
            </span>
            <textarea
              rows={2}
              value={stdin}
              onChange={(e) => setStdin(e.target.value)}
              placeholder="Standard input passed to sandboxed process..."
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </label>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!codeHash || isSubmitting}
            onClick={() =>
              onConfirm({
                blockId: pending.blockId,
                language: pending.language,
                code: pending.code,
                codeHash,
                stdin,
              })
            }
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            {isSubmitting ? 'Executing...' : 'Approve & Execute'}
          </button>
        </div>
      </div>
    </div>
  );
}
