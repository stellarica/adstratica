import { ChevronRight, Layers } from 'lucide-react';
import type { MindspaceLayer } from '@adstratica/shared';

export interface LayerBreadcrumbProps {
  activeLayerId: string;
  breadcrumbs: MindspaceLayer[];
  onSelectLayer: (layerId: string) => void;
}

export function LayerBreadcrumb({
  activeLayerId,
  breadcrumbs,
  onSelectLayer,
}: LayerBreadcrumbProps) {
  return (
    <nav
      data-testid="mindspace-layer-breadcrumb"
      data-layer-id={activeLayerId}
      aria-label="Layer breadcrumb"
      className="mindspace-no-print flex flex-wrap items-center gap-1 text-xs"
    >
      <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
      {breadcrumbs.map((layer, idx) => {
        const isLast = idx === breadcrumbs.length - 1;
        return (
          <div key={layer.id} className="flex items-center gap-1">
            {idx > 0 && <ChevronRight className="h-3 w-3 opacity-60" />}
            <button
              type="button"
              onClick={() => onSelectLayer(layer.id)}
              className={`rounded px-1.5 py-0.5 transition ${isLast ? 'font-semibold' : 'hover:underline opacity-85'}`}
              style={{
                backgroundColor: isLast ? 'var(--bg-elevated)' : 'transparent',
                color: 'var(--text-primary)',
              }}
            >
              {layer.name}
            </button>
          </div>
        );
      })}
    </nav>
  );
}
