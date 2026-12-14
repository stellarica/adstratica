import type { MindspaceGhostPreview, MindspaceNode } from '@adstratica/shared';

export interface GhostPreviewLayerProps {
  ghosts: MindspaceGhostPreview[];
  nodes: MindspaceNode[];
  onNavigateLayer: (layerId: string) => void;
}

export function GhostPreviewLayer({
  ghosts,
  nodes,
  onNavigateLayer,
}: GhostPreviewLayerProps) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  return (
    <>
      {ghosts.map((ghost, idx) => {
        const host = nodeById.get(ghost.sourceNodeId);
        if (!host) return null;
        const z = Math.max(0, (host.zIndex ?? 1) - 1);
        return (
          <div
            key={ghost.id ?? `${ghost.sourceNodeId}_${idx}`}
            data-testid={`mindspace-ghost-${ghost.sourceNodeId}`}
            data-layer-id={ghost.targetLayerId}
            data-target-node-id={ghost.targetNodeId}
            role="button"
            tabIndex={0}
            aria-label={`Ghost preview: ${ghost.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onNavigateLayer(ghost.targetLayerId);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onNavigateLayer(ghost.targetLayerId);
              }
            }}
            style={{
              position: 'absolute',
              left: host.x + 18,
              top: host.y + 18,
              width: host.width,
              minHeight: Math.max(100, host.height * 0.85),
              zIndex: z,
              opacity: ghost.opacity ?? 0.38,
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--accent)',
              color: 'var(--text-primary)',
            }}
            className="cursor-pointer rounded-xl border-2 border-dashed p-3 shadow-md backdrop-blur-[1px] transition hover:opacity-60"
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--accent)' }}>
              Ghost · {ghost.title}
            </div>
            <div className="mt-1 line-clamp-4 text-xs" style={{ color: 'var(--text-muted)' }}>
              {ghost.previewText}
            </div>
          </div>
        );
      })}
    </>
  );
}
