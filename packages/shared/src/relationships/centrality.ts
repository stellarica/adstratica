import type {
  CentralityGraphInput,
  CentralityMetricKey,
  CentralityRankEntry,
  GraphCentralityResult,
  NodeCentralityScores,
} from '../types/relationships.js';

export interface ComputeCentralityOptions {
  /** Convergence tolerance for eigenvector power iteration (default: 1e-11) */
  eigenvectorTolerance?: number;
  /** Maximum power iteration steps (default: 2000) */
  eigenvectorMaxIterations?: number;
}

/**
 * Computes exact mathematically verified graph centrality metrics on an undirected
 * simple graph:
 * - Normalized Degree Centrality: deg(v) / (n - 1)
 * - Exact Brandes' Betweenness Centrality (normalized by (n - 1)(n - 2) / 2)
 * - Normalized Harmonic Closeness Centrality (handles disconnected graphs without NaN/Infinity)
 * - Wasserman-Faust Closeness Centrality (handles disconnected graphs without NaN/Infinity)
 * - Eigenvector Centrality via shifted power iteration on (A + alpha * I),
 *   guaranteeing convergence on bipartite, cyclic, and disconnected graphs.
 */
export function computeGraphCentrality(
  input: CentralityGraphInput,
  options: ComputeCentralityOptions = {},
): GraphCentralityResult {
  const tolerance = options.eigenvectorTolerance ?? 1e-11;
  const maxIterations = options.eigenvectorMaxIterations ?? 2000;

  // Deduplicate node IDs preserving first-seen order
  const nodes: string[] = [];
  const nodeIndex = new Map<string, number>();
  for (const rawId of input.nodes) {
    if (!nodeIndex.has(rawId)) {
      nodeIndex.set(rawId, nodes.length);
      nodes.push(rawId);
    }
  }

  const n = nodes.length;
  const adjSets: Array<Set<number>> = Array.from({ length: n }, () => new Set<number>());
  let edgeCount = 0;

  for (const edge of input.edges) {
    const u = nodeIndex.get(edge.source);
    const v = nodeIndex.get(edge.target);
    if (u === undefined || v === undefined || u === v) continue;
    if (!adjSets[u]!.has(v)) {
      adjSets[u]!.add(v);
      adjSets[v]!.add(u);
      edgeCount += 1;
    }
  }

  const adj: number[][] = adjSets.map((s) => Array.from(s));

  // Count connected components via BFS
  const visited = new Uint8Array(n);
  let connectedComponents = 0;
  for (let i = 0; i < n; i += 1) {
    if (visited[i]) continue;
    connectedComponents += 1;
    const q: number[] = [i];
    visited[i] = 1;
    for (let head = 0; head < q.length; head += 1) {
      const u = q[head]!;
      for (const w of adj[u]!) {
        if (!visited[w]) {
          visited[w] = 1;
          q.push(w);
        }
      }
    }
  }

  // Exact Brandes' algorithm for undirected betweenness + Harmonic & Wasserman-Faust closeness
  const betweennessRaw = new Float64Array(n);
  const harmonicCloseness = new Float64Array(n);
  const wfCloseness = new Float64Array(n);

  const dist = new Int32Array(n);
  const sigma = new Float64Array(n);
  const delta = new Float64Array(n);
  const stack: number[] = new Array(n);
  const queue: number[] = new Array(n);

  for (let s = 0; s < n; s += 1) {
    const pred: number[][] = Array.from({ length: n }, () => []);
    dist.fill(-1);
    sigma.fill(0);
    delta.fill(0);

    dist[s] = 0;
    sigma[s] = 1;

    let qHead = 0;
    let qTail = 0;
    let sTop = 0;
    queue[qTail++] = s;

    let reachableCount = 0;
    let sumDist = 0;
    let sumInvDist = 0;

    while (qHead < qTail) {
      const v = queue[qHead++]!;
      stack[sTop++] = v;
      const dv = dist[v]!;

      for (const w of adj[v]!) {
        if (dist[w]! < 0) {
          dist[w] = dv + 1;
          queue[qTail++] = w;
          reachableCount += 1;
          const dw = dv + 1;
          sumDist += dw;
          sumInvDist += 1 / dw;
        }
        if (dist[w] === dv + 1) {
          sigma[w]! += sigma[v]!;
          pred[w]!.push(v);
        }
      }
    }

    if (n > 1) {
      harmonicCloseness[s] = sumInvDist / (n - 1);
      if (reachableCount > 0 && sumDist > 0) {
        wfCloseness[s] = (reachableCount / (n - 1)) * (reachableCount / sumDist);
      } else {
        wfCloseness[s] = 0;
      }
    } else {
      harmonicCloseness[s] = 0;
      wfCloseness[s] = 0;
    }

    // Back-propagation of pair dependencies
    while (sTop > 0) {
      const w = stack[--sTop]!;
      const sigmaW = sigma[w]!;
      const coeff = sigmaW > 0 ? (1 + delta[w]!) / sigmaW : 0;
      for (const v of pred[w]!) {
        delta[v]! += sigma[v]! * coeff;
      }
      if (w !== s) {
        betweennessRaw[w]! += delta[w]!;
      }
    }
  }

  // Normalized undirected Brandes betweenness:
  // Unordered pairs counted twice => undirected raw = betweennessRaw / 2
  // Max undirected pairs excluding v = (n - 1)(n - 2) / 2
  // Ratio simplifies exactly to betweennessRaw / ((n - 1) * (n - 2))
  const betweennessNorm = new Float64Array(n);
  if (n > 2) {
    const denom = (n - 1) * (n - 2);
    for (let i = 0; i < n; i += 1) {
      betweennessNorm[i] = betweennessRaw[i]! / denom;
    }
  }

  // Eigenvector Centrality via shifted power iteration on B = A + alpha * I.
  // Because A is symmetric non-negative with trace 0, any alpha > 0 makes
  // (lambda_max + alpha) strictly larger in magnitude than all other eigenvalues
  // (lambda_i + alpha), preventing period-2 oscillation on bipartite graphs (stars,
  // paths, trees, even cycles) and guaranteeing convergence to the exact principal
  // Perron-Frobenius eigenvector of A.
  const eigenvector = new Float64Array(n);
  let eigenvectorConverged = true;
  let eigenvectorIterations = 0;

  if (n > 0 && edgeCount > 0) {
    let activeCount = 0;
    for (let i = 0; i < n; i += 1) {
      if (adj[i]!.length > 0) activeCount += 1;
    }

    let x = new Float64Array(n);
    const invSqrtActive = activeCount > 0 ? 1 / Math.sqrt(activeCount) : 0;
    for (let i = 0; i < n; i += 1) {
      x[i] = adj[i]!.length > 0 ? invSqrtActive : 0;
    }

    let next = new Float64Array(n);
    const alpha = 1.0;
    eigenvectorConverged = false;

    for (let iter = 1; iter <= maxIterations; iter += 1) {
      eigenvectorIterations = iter;
      let normSq = 0;

      for (let i = 0; i < n; i += 1) {
        const neighbors = adj[i]!;
        if (neighbors.length === 0) {
          next[i] = 0;
          continue;
        }
        let sum = alpha * x[i]!;
        for (let k = 0; k < neighbors.length; k += 1) {
          sum += x[neighbors[k]!]!;
        }
        next[i] = sum;
        normSq += sum * sum;
      }

      if (normSq === 0) {
        eigenvectorConverged = true;
        break;
      }

      const invNorm = 1 / Math.sqrt(normSq);
      let diffSq = 0;
      for (let i = 0; i < n; i += 1) {
        const val = next[i]! * invNorm;
        next[i] = val;
        const d = val - x[i]!;
        diffSq += d * d;
      }

      // Swap buffers
      const tmp = x;
      x = next;
      next = tmp;

      if (Math.sqrt(diffSq) < tolerance) {
        eigenvectorConverged = true;
        break;
      }
    }

    // Zero out numerical dust on non-dominant components / isolated nodes and re-normalize
    let cleanNormSq = 0;
    for (let i = 0; i < n; i += 1) {
      const val = adj[i]!.length === 0 || x[i]! < 1e-10 ? 0 : x[i]!;
      eigenvector[i] = val;
      cleanNormSq += val * val;
    }
    if (cleanNormSq > 0) {
      const invCleanNorm = 1 / Math.sqrt(cleanNormSq);
      for (let i = 0; i < n; i += 1) {
        eigenvector[i] = eigenvector[i]! * invCleanNorm;
      }
    }
  }

  const byNodeId: Record<string, NodeCentralityScores> = {};
  for (let i = 0; i < n; i += 1) {
    const nodeId = nodes[i]!;
    const rawDegree = adj[i]!.length;
    byNodeId[nodeId] = {
      nodeId,
      rawDegree,
      degree: n > 1 ? rawDegree / (n - 1) : 0,
      betweenness: betweennessNorm[i]!,
      closeness: harmonicCloseness[i]!,
      wassermanFaustCloseness: wfCloseness[i]!,
      eigenvector: eigenvector[i]!,
    };
  }

  const makeRanking = (metric: CentralityMetricKey): CentralityRankEntry[] =>
    nodes
      .map((nodeId) => ({
        nodeId,
        score: byNodeId[nodeId]![metric],
      }))
      .sort((a, b) => {
        if (Math.abs(b.score - a.score) > 1e-12) return b.score - a.score;
        return a.nodeId.localeCompare(b.nodeId);
      });

  return {
    nodeCount: n,
    edgeCount,
    connectedComponents,
    eigenvectorConverged,
    eigenvectorIterations,
    byNodeId,
    rankings: {
      degree: makeRanking('degree'),
      betweenness: makeRanking('betweenness'),
      closeness: makeRanking('closeness'),
      eigenvector: makeRanking('eigenvector'),
    },
  };
}
