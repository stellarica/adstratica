import type { JsonCanvasDocument } from '@adstratica/shared';

export interface ParsedCanvas {
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
  extra: Record<string, unknown>;
  links: Array<{
    targetRaw: string;
    linkType: 'canvas_file';
    aliasText: string | null;
  }>;
}

export function parseCanvasDocument(rawJson: string): ParsedCanvas {
  let parsed: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(rawJson) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = {};
  }

  const nodes = Array.isArray(parsed.nodes)
    ? (parsed.nodes.filter((n) => n && typeof n === 'object') as Record<string, unknown>[])
    : [];
  const edges = Array.isArray(parsed.edges)
    ? (parsed.edges.filter((e) => e && typeof e === 'object') as Record<string, unknown>[])
    : [];

  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== 'nodes' && key !== 'edges') {
      extra[key] = value;
    }
  }

  const links: ParsedCanvas['links'] = [];
  for (const node of nodes) {
    if (node.type === 'file' && typeof node.file === 'string' && node.file.trim()) {
      links.push({
        targetRaw: node.file.trim(),
        linkType: 'canvas_file',
        aliasText: typeof node.subpath === 'string' ? node.subpath : null,
      });
    }
  }

  return { nodes, edges, extra, links };
}

export function serializeCanvasDocument(doc: JsonCanvasDocument): string {
  const { nodes = [], edges = [], ...extra } = doc;
  const output: Record<string, unknown> = {
    ...extra,
    nodes,
    edges,
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}
