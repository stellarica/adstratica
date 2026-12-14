import { useEffect, useState } from 'react';
import { Link2, X } from 'lucide-react';
import type { MindspaceLayer, MindspaceNode } from '@adstratica/shared';
import { mindspaceApi } from '../api';

export interface CrossLayerLinkModalProps {
  isOpen: boolean;
  sourceNode: MindspaceNode | null;
  layers: MindspaceLayer[];
  onCreateLink: (payload: {
    fromLayerId: string;
    fromNodeId: string;
    toLayerId: string;
    toNodeId: string;
    visibility: 'visible' | 'invisible';
    isShared: boolean;
    sharedEntity?: string;
  }) => void;
  onClose: () => void;
}

export function CrossLayerLinkModal({
  isOpen,
  sourceNode,
  layers,
  onCreateLink,
  onClose,
}: CrossLayerLinkModalProps) {
  const [targetLayerId, setTargetLayerId] = useState<string>('');
  const [targetNodes, setTargetNodes] = useState<MindspaceNode[]>([]);
  const [targetNodeId, setTargetNodeId] = useState<string>('');
  const [isInvisible, setIsInvisible] = useState<boolean>(true);
  const [isShared, setIsShared] = useState<boolean>(true);
  const [sharedEntity, setSharedEntity] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    const firstLayer = layers[0]?.id ?? '';
    setTargetLayerId((prev) => prev || firstLayer);
  }, [isOpen, layers]);

  useEffect(() => {
    if (!isOpen || !targetLayerId) return;
    let active = true;
    void mindspaceApi.listNodes(targetLayerId).then((res) => {
      if (!active) return;
      const filtered = res.nodes.filter((n) => n.id !== sourceNode?.id);
      setTargetNodes(filtered);
      setTargetNodeId(filtered[0]?.id ?? '');
    });
    return () => {
      active = false;
    };
  }, [isOpen, targetLayerId, sourceNode?.id]);

  if (!isOpen || !sourceNode) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create cross-layer link"
        className="w-full max-w-md rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <h3 className="text-sm font-semibold">Create Cross-Layer Link</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close link modal">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-3 text-xs">
          <div>
            <div className="mb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Target Layer
            </div>
            <select
              value={targetLayerId}
              onChange={(e) => setTargetLayerId(e.target.value)}
              className="w-full rounded border px-2 py-1.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Target Node
            </div>
            <select
              value={targetNodeId}
              onChange={(e) => setTargetNodeId(e.target.value)}
              className="w-full rounded border px-2 py-1.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {targetNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label || n.file || n.text.slice(0, 40) || n.id}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={isInvisible}
              onChange={(e) => setIsInvisible(e.target.checked)}
            />
            <span>Invisible link (hidden until selected)</span>
          </label>

          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={isShared}
              onChange={(e) => setIsShared(e.target.checked)}
            />
            <span>Shared entity across layers</span>
          </label>

          <input
            type="text"
            value={sharedEntity}
            onChange={(e) => setSharedEntity(e.target.value)}
            placeholder="Shared entity / label (optional)"
            className="w-full rounded border px-2 py-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          />
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border px-3 py-1.5 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!targetNodeId}
            onClick={() => {
              onCreateLink({
                fromLayerId: sourceNode.layerId,
                fromNodeId: sourceNode.id,
                toLayerId: targetLayerId,
                toNodeId: targetNodeId,
                visibility: isInvisible ? 'invisible' : 'visible',
                isShared,
                sharedEntity: sharedEntity.trim() || undefined,
              });
              onClose();
            }}
            className="rounded px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            Link Objects
          </button>
        </div>
      </div>
    </div>
  );
}
