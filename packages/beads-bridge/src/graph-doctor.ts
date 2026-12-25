import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBd as defaultRunBd } from './bd';
import { type BeadsEdge } from './mapping';

export const DEFAULT_MAX_DEPTH = 8;
export const DEFAULT_CLAMP_TARGET_DEPTH = 7;
export const DEPTH_CLAMPED_LABEL = 'beads:depth-clamped';

const BLOCKING_TYPES = new Set(['blocks', 'conditional-blocks', 'waits-for']);
const EXCLUDED_STATUSES = new Set(['deferred', 'pinned']);

export type GraphBead = {
  id: string;
  title?: string;
  status: string;
  priority?: number;
  issueType?: string;
  parent?: string | null;
  labels?: string[];
  edges?: BeadsEdge[];
};

export type GraphDoctorOptions = {
  maxDepth?: number;
  clampTargetDepth?: number;
};

export type CycleReport = {
  nodes: string[];
  edges: BeadsEdge[];
  feedbackEdges: BeadsEdge[];
  hasParentChild: boolean;
};

export type StaleBlockerReport =
  | {
      kind: 'closed_blocker';
      beadId: string;
      status: string;
      blockerId: string;
      blockerStatus: string;
      edge: BeadsEdge;
    }
  | {
      kind: 'stuck_blocked_status';
      beadId: string;
      status: string;
      blockerId: null;
      blockerStatus: null;
      edge: null;
    };

export type ParentConflictReport = {
  kind: 'self_loop' | 'parent_cycle' | 'parent_depends_on_descendant';
  beadId: string;
  relatedBeadId: string;
  edge: BeadsEdge | null;
  description: string;
};

export type RedundantEdgeReport = {
  edge: BeadsEdge;
  from: string;
  to: string;
  via: string[];
};

export type DanglingRefReport = {
  kind: 'edge' | 'parent';
  beadId: string;
  missingId: string;
  edge: BeadsEdge | null;
};

export type ClampedSubtreeReport = {
  beadId: string;
  depth: number;
  hasClampedLabel: boolean;
  currentParentId: string | null;
  suggestedParentId: string | null;
};

export type BottleneckNode = {
  beadId: string;
  title: string;
  status: string;
  downstreamCount: number;
  onCriticalPath: boolean;
  score: number;
};

export type CriticalPathReport = {
  nodes: string[];
  length: number;
  bottlenecks: BottleneckNode[];
};

export type GraphHealthSummary = {
  nodeCount: number;
  edgeCount: number;
  cycleCount: number;
  feedbackEdgeCount: number;
  staleBlockerCount: number;
  parentConflictCount: number;
  redundantEdgeCount: number;
  danglingRefCount: number;
  clampedSubtreeCount: number;
  criticalPathLength: number;
  healthy: boolean;
};

export type GraphHealthReport = {
  cycles: CycleReport[];
  staleBlockers: StaleBlockerReport[];
  parentConflicts: ParentConflictReport[];
  redundantEdges: RedundantEdgeReport[];
  danglingRefs: DanglingRefReport[];
  clampedSubtrees: ClampedSubtreeReport[];
  criticalPath: CriticalPathReport;
  summary: GraphHealthSummary;
};

export type RepairAction =
  | {
      type: 'remove_dep';
      fromId: string;
      toId: string;
      edgeType: string;
      reason: string;
      category: 'cycle' | 'stale_blocker' | 'parent_conflict' | 'redundant' | 'dangling';
    }
  | {
      type: 'add_dep';
      fromId: string;
      toId: string;
      edgeType: string;
      reason: string;
      category: 'parent_conflict' | 'clamped';
    }
  | {
      type: 'set_status';
      beadId: string;
      status: string;
      reason: string;
      category: 'stale_blocker';
    }
  | {
      type: 'reparent';
      beadId: string;
      newParentId: string | null;
      oldParentId: string | null;
      removeLabel?: string;
      reason: string;
      category: 'cycle' | 'parent_conflict' | 'dangling' | 'clamped';
    };

export type RepairPlanOptions = {
  fixCycles?: boolean;
  fixStaleBlockers?: boolean;
  fixDangling?: boolean;
  fixParentConflicts?: boolean;
  pruneTransitive?: boolean;
  flattenClamped?: boolean;
};

export type BdRunner = (
  repoPath: string,
  args: string[],
  opts?: { allowFail?: boolean },
) => { status: number; stdout: string; stderr: string };

export type ApplyRepairOptions = {
  dryRun?: boolean;
  backupDir?: string;
  snapshot?: unknown;
  runBd?: BdRunner;
};

export type ApplyRepairResult = {
  dryRun: boolean;
  backupPath: string | null;
  applied: RepairAction[];
  skipped: { action: RepairAction; reason: string }[];
  failed: { action: RepairAction; error: string }[];
};

function edgeKey(edge: BeadsEdge): string {
  return `${edge.issueId}\0${edge.dependsOnId}\0${edge.type}`;
}

function isBlockingType(type: string): boolean {
  return BLOCKING_TYPES.has(type);
}

function isClosedStatus(status: string): boolean {
  return status === 'closed';
}

function isExcludedStatus(status: string): boolean {
  return EXCLUDED_STATUSES.has(status);
}

function collectEdges(beads: GraphBead[], explicitEdges: BeadsEdge[] = []): BeadsEdge[] {
  const seen = new Set<string>();
  const out: BeadsEdge[] = [];
  const push = (edge: BeadsEdge) => {
    const key = edgeKey(edge);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ issueId: edge.issueId, dependsOnId: edge.dependsOnId, type: edge.type });
  };
  for (const bead of beads) {
    for (const edge of bead.edges ?? []) push(edge);
  }
  for (const edge of explicitEdges) push(edge);
  return out.sort((a, b) =>
    `${a.issueId}\0${a.dependsOnId}\0${a.type}`.localeCompare(
      `${b.issueId}\0${b.dependsOnId}\0${b.type}`,
    ),
  );
}

function buildParentMap(beads: GraphBead[], edges: BeadsEdge[]): Map<string, string | null> {
  const parentOf = new Map<string, string | null>();
  for (const bead of beads) {
    parentOf.set(bead.id, bead.parent ?? null);
  }
  for (const edge of edges) {
    if (edge.type !== 'parent-child') continue;
    if (!parentOf.get(edge.issueId)) {
      parentOf.set(edge.issueId, edge.dependsOnId);
    }
  }
  return parentOf;
}

function isStrictAncestor(
  candidateAncestor: string,
  nodeId: string,
  parentOf: Map<string, string | null>,
): boolean {
  let current = parentOf.get(nodeId) ?? null;
  const seen = new Set<string>([nodeId]);
  while (current && !seen.has(current)) {
    if (current === candidateAncestor) return true;
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  return false;
}

function computeDepth(nodeId: string, parentOf: Map<string, string | null>): number {
  let depth = 1;
  let current = parentOf.get(nodeId) ?? null;
  const seen = new Set<string>([nodeId]);
  while (current && !seen.has(current)) {
    seen.add(current);
    depth += 1;
    current = parentOf.get(current) ?? null;
  }
  return depth;
}

function ancestorAtDepth(
  nodeId: string,
  parentOf: Map<string, string | null>,
  targetDepth: number,
): string | null {
  const chain = [nodeId];
  let current = parentOf.get(nodeId) ?? null;
  const seen = new Set<string>([nodeId]);
  while (current && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  const depth = chain.length;
  if (depth <= targetDepth) return parentOf.get(nodeId) ?? null;
  return chain[depth - targetDepth] ?? null;
}

function tarjanScc(nodes: string[], adj: Map<string, string[]>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      scc.sort();
      sccs.push(scc);
    }
  };

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  return sccs.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

function findCycleEdges(nodes: string[], edges: BeadsEdge[]): BeadsEdge[] | null {
  const adj = new Map<string, BeadsEdge[]>();
  for (const node of nodes) adj.set(node, []);
  for (const edge of edges) {
    const from = edge.dependsOnId;
    const list = adj.get(from);
    if (list) list.push(edge);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 visiting, 2 done
  const parentEdge = new Map<string, BeadsEdge>();

  const dfs = (u: string): BeadsEdge[] | null => {
    state.set(u, 1);
    for (const edge of adj.get(u) ?? []) {
      const v = edge.issueId;
      if (u === v) return [edge];
      const st = state.get(v) ?? 0;
      if (st === 1) {
        const cycle: BeadsEdge[] = [edge];
        let curr = u;
        const guard = new Set<string>();
        while (curr !== v && !guard.has(curr)) {
          guard.add(curr);
          const pe = parentEdge.get(curr);
          if (!pe) break;
          cycle.push(pe);
          curr = pe.dependsOnId;
        }
        return cycle;
      }
      if (st === 0) {
        parentEdge.set(v, edge);
        const found = dfs(v);
        if (found) return found;
      }
    }
    state.set(u, 2);
    return null;
  };

  for (const node of nodes) {
    if ((state.get(node) ?? 0) === 0) {
      const found = dfs(node);
      if (found) return found;
    }
  }
  return null;
}

function selectFeedbackEdges(
  sccNodes: string[],
  sccEdges: BeadsEdge[],
  beadById: Map<string, GraphBead>,
  parentOf: Map<string, string | null>,
): BeadsEdge[] {
  const scoreForCut = (edge: BeadsEdge): number => {
    let score = 0;
    if (edge.issueId === edge.dependsOnId) score += 1000;
    // Strongly prefer cutting blocking edges over parent-child edges.
    if (isBlockingType(edge.type)) score += 100;
    // Prefer cutting inverted parent-child conflicts (parent blocked by descendant).
    if (
      isBlockingType(edge.type) &&
      isStrictAncestor(edge.issueId, edge.dependsOnId, parentOf)
    ) {
      score += 200;
    }
    // Prefer cutting edges whose blocker is closed/deferred.
    const blocker = beadById.get(edge.dependsOnId);
    if (blocker && (isClosedStatus(blocker.status) || isExcludedStatus(blocker.status))) {
      score += 50;
    }
    return score;
  };

  const remaining: BeadsEdge[] = [];
  const cut: BeadsEdge[] = [];
  for (const edge of sccEdges) {
    if (edge.issueId === edge.dependsOnId) cut.push(edge);
    else remaining.push(edge);
  }

  while (true) {
    const cycle = findCycleEdges(sccNodes, remaining);
    if (!cycle) break;
    // Pick the best edge in this cycle to cut (highest cut score, tie-break deterministically).
    cycle.sort((a, b) => {
      const diff = scoreForCut(b) - scoreForCut(a);
      if (diff !== 0) return diff;
      return edgeKey(a).localeCompare(edgeKey(b));
    });
    const chosen = cycle[0]!;
    const idx = remaining.findIndex((edge) => edgeKey(edge) === edgeKey(chosen));
    if (idx >= 0) remaining.splice(idx, 1);
    cut.push(chosen);
  }

  // Prune any unnecessary cuts to keep the feedback set minimal.
  const minimal: BeadsEdge[] = [];
  const keptCut = [...cut];
  keptCut.sort((a, b) => scoreForCut(a) - scoreForCut(b) || edgeKey(a).localeCompare(edgeKey(b)));
  for (const candidate of keptCut) {
    if (candidate.issueId === candidate.dependsOnId) {
      minimal.push(candidate);
      continue;
    }
    remaining.push(candidate);
    if (findCycleEdges(sccNodes, remaining)) {
      remaining.pop();
      minimal.push(candidate);
    }
  }

  return minimal.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
}

function findAlternativePath(
  start: string,
  target: string,
  adj: Map<string, string[]>,
  excludedEdgeKeys: Set<string>,
  edgeLookup: (from: string, to: string) => BeadsEdge[],
): string[] | null {
  const queue: string[][] = [[start]];
  const visited = new Set<string>([start]);
  while (queue.length > 0) {
    const path = queue.shift()!;
    const current = path[path.length - 1]!;
    for (const next of adj.get(current) ?? []) {
      // Skip the direct edge start -> target (we need length >= 2, i.e., >= 3 nodes).
      if (current === start && next === target) continue;
      const available = edgeLookup(current, next).some(
        (edge) => !excludedEdgeKeys.has(edgeKey(edge)),
      );
      if (!available) continue;
      if (next === target) {
        if (path.length + 1 >= 3) return [...path, next];
        continue;
      }
      if (visited.has(next)) continue;
      visited.add(next);
      queue.push([...path, next]);
    }
  }
  return null;
}

function computeCriticalPath(
  beads: GraphBead[],
  blockingEdges: BeadsEdge[],
  feedbackEdgeKeys: Set<string>,
): CriticalPathReport {
  const beadById = new Map(beads.map((bead) => [bead.id, bead]));
  const openIds = beads
    .filter((bead) => !isClosedStatus(bead.status) && !isExcludedStatus(bead.status))
    .map((bead) => bead.id)
    .sort();
  const openSet = new Set(openIds);

  const adj = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const id of openIds) {
    adj.set(id, new Set());
    indegree.set(id, 0);
  }
  for (const edge of blockingEdges) {
    if (feedbackEdgeKeys.has(edgeKey(edge))) continue;
    if (edge.issueId === edge.dependsOnId) continue;
    const from = edge.dependsOnId;
    const to = edge.issueId;
    if (!openSet.has(from) || !openSet.has(to)) continue;
    if (!adj.get(from)!.has(to)) {
      adj.get(from)!.add(to);
      indegree.set(to, (indegree.get(to) ?? 0) + 1);
    }
  }

  // Kahn's topological sort (deterministic lexical order).
  const queue = openIds.filter((id) => (indegree.get(id) ?? 0) === 0).sort();
  const topo: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift()!;
    topo.push(u);
    const nexts = [...(adj.get(u) ?? [])].sort();
    for (const v of nexts) {
      const deg = (indegree.get(v) ?? 0) - 1;
      indegree.set(v, deg);
      if (deg === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }
  // If any nodes remain due to unexpected residual cycles, append deterministically.
  if (topo.length < openIds.length) {
    const seen = new Set(topo);
    for (const id of openIds) {
      if (!seen.has(id)) topo.push(id);
    }
  }

  const bestLen = new Map<string, number>();
  const bestPrev = new Map<string, string | null>();
  for (const id of topo) {
    bestLen.set(id, 1);
    bestPrev.set(id, null);
  }
  for (const u of topo) {
    const uLen = bestLen.get(u) ?? 1;
    for (const v of adj.get(u) ?? []) {
      const candidate = uLen + 1;
      if (
        candidate > (bestLen.get(v) ?? 1) ||
        (candidate === (bestLen.get(v) ?? 1) && (bestPrev.get(v) ?? '').localeCompare(u) > 0)
      ) {
        bestLen.set(v, candidate);
        bestPrev.set(v, u);
      }
    }
  }

  let endNode: string | null = null;
  let maxLen = 0;
  for (const id of topo) {
    const len = bestLen.get(id) ?? 1;
    if (len > maxLen || (len === maxLen && endNode !== null && id.localeCompare(endNode) < 0)) {
      maxLen = len;
      endNode = id;
    }
  }

  const path: string[] = [];
  const pathGuard = new Set<string>();
  let cursor = endNode;
  while (cursor && !pathGuard.has(cursor)) {
    pathGuard.add(cursor);
    path.push(cursor);
    cursor = bestPrev.get(cursor) ?? null;
  }
  path.reverse();
  const onPath = new Set(path);

  // Downstream reachability count per open node.
  const downstreamCount = (start: string): number => {
    const visited = new Set<string>();
    const stack = [...(adj.get(start) ?? [])];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (visited.has(node) || node === start) continue;
      visited.add(node);
      for (const next of adj.get(node) ?? []) {
        if (!visited.has(next)) stack.push(next);
      }
    }
    return visited.size;
  };

  const bottlenecks: BottleneckNode[] = openIds
    .map((id) => {
      const bead = beadById.get(id)!;
      const downstream = downstreamCount(id);
      const isCritical = onPath.has(id);
      const score = downstream * (isCritical ? 2 : 1) + (isCritical && path.length > 1 ? 1 : 0);
      return {
        beadId: id,
        title: bead.title ?? id,
        status: bead.status,
        downstreamCount: downstream,
        onCriticalPath: isCritical,
        score,
      };
    })
    .filter((item) => item.downstreamCount > 0 || item.onCriticalPath)
    .sort((a, b) => b.score - a.score || b.downstreamCount - a.downstreamCount || a.beadId.localeCompare(b.beadId));

  return {
    nodes: path.length > 0 ? path : [],
    length: path.length,
    bottlenecks,
  };
}

export function analyzeBeadsGraph(
  beads: GraphBead[],
  explicitEdges: BeadsEdge[] = [],
  opts: GraphDoctorOptions = {},
): GraphHealthReport {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const clampTargetDepth = opts.clampTargetDepth ?? DEFAULT_CLAMP_TARGET_DEPTH;

  const sortedBeads = [...beads].sort((a, b) => a.id.localeCompare(b.id));
  const beadById = new Map(sortedBeads.map((bead) => [bead.id, bead]));
  const nodeIds = sortedBeads.map((bead) => bead.id);
  const edges = collectEdges(sortedBeads, explicitEdges);
  const parentOf = buildParentMap(sortedBeads, edges);

  // 1. Dangling references
  const danglingRefs: DanglingRefReport[] = [];
  const danglingEdgeKeys = new Set<string>();
  for (const edge of edges) {
    const missingFrom = !beadById.has(edge.issueId);
    const missingTo = !beadById.has(edge.dependsOnId);
    if (missingFrom) {
      danglingRefs.push({ kind: 'edge', beadId: edge.issueId, missingId: edge.issueId, edge });
      danglingEdgeKeys.add(edgeKey(edge));
    }
    if (missingTo) {
      danglingRefs.push({
        kind: 'edge',
        beadId: edge.issueId,
        missingId: edge.dependsOnId,
        edge,
      });
      danglingEdgeKeys.add(edgeKey(edge));
    }
  }
  for (const bead of sortedBeads) {
    if (bead.parent && !beadById.has(bead.parent)) {
      danglingRefs.push({
        kind: 'parent',
        beadId: bead.id,
        missingId: bead.parent,
        edge: null,
      });
    }
  }

  // Valid edges (both endpoints exist)
  const validEdges = edges.filter((edge) => !danglingEdgeKeys.has(edgeKey(edge)));
  const blockingEdges = validEdges.filter((edge) => isBlockingType(edge.type));
  const structuralEdges = validEdges.filter(
    (edge) => isBlockingType(edge.type) || edge.type === 'parent-child',
  );

  // Add synthetic parent-child edges for parent pointers that lack an explicit parent-child edge.
  const explicitParentEdgeSet = new Set(
    validEdges
      .filter((edge) => edge.type === 'parent-child')
      .map((edge) => `${edge.issueId}\0${edge.dependsOnId}`),
  );
  const cycleInputEdges: BeadsEdge[] = [...structuralEdges];
  for (const bead of sortedBeads) {
    if (!bead.parent || !beadById.has(bead.parent)) continue;
    if (!explicitParentEdgeSet.has(`${bead.id}\0${bead.parent}`)) {
      cycleInputEdges.push({ issueId: bead.id, dependsOnId: bead.parent, type: 'parent-child' });
    }
  }

  // 2. Cycles via Tarjan SCC (direction: dependsOnId -> issueId)
  const sccAdj = new Map<string, string[]>();
  for (const id of nodeIds) sccAdj.set(id, []);
  for (const edge of cycleInputEdges) {
    sccAdj.get(edge.dependsOnId)!.push(edge.issueId);
  }
  for (const list of sccAdj.values()) list.sort();

  const sccs = tarjanScc(nodeIds, sccAdj);
  const cycles: CycleReport[] = [];
  const feedbackEdgeKeys = new Set<string>();
  const sccMultiNodeSet = new Set<string>();

  for (const scc of sccs) {
    const memberSet = new Set(scc);
    const internalEdges = cycleInputEdges.filter(
      (edge) => memberSet.has(edge.issueId) && memberSet.has(edge.dependsOnId),
    );
    const hasSelfLoop = scc.length === 1 && internalEdges.some((edge) => edge.issueId === edge.dependsOnId);
    if (scc.length <= 1 && !hasSelfLoop) continue;
    if (scc.length > 1) {
      for (const id of scc) sccMultiNodeSet.add(id);
    }
    const feedbackEdges = selectFeedbackEdges(scc, internalEdges, beadById, parentOf);
    for (const fe of feedbackEdges) feedbackEdgeKeys.add(edgeKey(fe));
    cycles.push({
      nodes: scc,
      edges: internalEdges,
      feedbackEdges,
      hasParentChild: internalEdges.some((edge) => edge.type === 'parent-child'),
    });
  }

  // 3. Inverted / parent-child conflicts
  const parentConflicts: ParentConflictReport[] = [];
  const reportedConflictKeys = new Set<string>();
  const pushConflict = (conflict: ParentConflictReport) => {
    const key = `${conflict.kind}\0${conflict.beadId}\0${conflict.relatedBeadId}\0${conflict.edge ? edgeKey(conflict.edge) : ''}`;
    if (reportedConflictKeys.has(key)) return;
    reportedConflictKeys.add(key);
    parentConflicts.push(conflict);
  };

  for (const edge of cycleInputEdges) {
    if (edge.issueId === edge.dependsOnId) {
      pushConflict({
        kind: 'self_loop',
        beadId: edge.issueId,
        relatedBeadId: edge.dependsOnId,
        edge,
        description: `${edge.issueId} has a self-referencing ${edge.type} edge`,
      });
    } else if (
      isBlockingType(edge.type) &&
      isStrictAncestor(edge.issueId, edge.dependsOnId, parentOf)
    ) {
      pushConflict({
        kind: 'parent_depends_on_descendant',
        beadId: edge.issueId,
        relatedBeadId: edge.dependsOnId,
        edge,
        description: `Ancestor ${edge.issueId} depends on its own descendant ${edge.dependsOnId}`,
      });
    }
  }

  for (const bead of sortedBeads) {
    const parent = parentOf.get(bead.id);
    if (!parent || !beadById.has(parent)) continue;
    if (parent === bead.id) {
      pushConflict({
        kind: 'self_loop',
        beadId: bead.id,
        relatedBeadId: bead.id,
        edge: null,
        description: `${bead.id} has itself as parent`,
      });
    } else if (isStrictAncestor(bead.id, parent, parentOf)) {
      pushConflict({
        kind: 'parent_cycle',
        beadId: bead.id,
        relatedBeadId: parent,
        edge: null,
        description: `${bead.id} participates in a parent-child cycle via ${parent}`,
      });
    }
  }

  // 4. Stale blockers
  const staleBlockers: StaleBlockerReport[] = [];
  const openBlockersByBead = new Map<string, number>();
  for (const edge of blockingEdges) {
    if (edge.issueId === edge.dependsOnId) continue;
    const dependent = beadById.get(edge.issueId)!;
    const blocker = beadById.get(edge.dependsOnId)!;
    if (isClosedStatus(blocker.status)) {
      if (!isClosedStatus(dependent.status) && !isExcludedStatus(dependent.status)) {
        staleBlockers.push({
          kind: 'closed_blocker',
          beadId: dependent.id,
          status: dependent.status,
          blockerId: blocker.id,
          blockerStatus: blocker.status,
          edge,
        });
      }
    } else {
      openBlockersByBead.set(dependent.id, (openBlockersByBead.get(dependent.id) ?? 0) + 1);
    }
  }
  for (const bead of sortedBeads) {
    if (bead.status === 'blocked' && (openBlockersByBead.get(bead.id) ?? 0) === 0) {
      staleBlockers.push({
        kind: 'stuck_blocked_status',
        beadId: bead.id,
        status: bead.status,
        blockerId: null,
        blockerStatus: null,
        edge: null,
      });
    }
  }

  // 5. Redundant transitive edges (blocking edges only, excluding self-loops & feedback edges)
  const redundantEdges: RedundantEdgeReport[] = [];
  const blockingAdj = new Map<string, string[]>();
  const blockingEdgeMap = new Map<string, BeadsEdge[]>();
  const activeBlockingEdges = blockingEdges.filter(
    (edge) => edge.issueId !== edge.dependsOnId && !feedbackEdgeKeys.has(edgeKey(edge)),
  );
  for (const id of nodeIds) blockingAdj.set(id, []);
  for (const edge of activeBlockingEdges) {
    const from = edge.dependsOnId;
    const to = edge.issueId;
    const pairKey = `${from}\0${to}`;
    const list = blockingEdgeMap.get(pairKey) ?? [];
    list.push(edge);
    blockingEdgeMap.set(pairKey, list);
    if (!blockingAdj.get(from)!.includes(to)) {
      blockingAdj.get(from)!.push(to);
    }
  }
  for (const list of blockingAdj.values()) list.sort();

  const excludedRedundant = new Set<string>();
  const sortedActiveBlocking = [...activeBlockingEdges].sort((a, b) =>
    edgeKey(a).localeCompare(edgeKey(b)),
  );
  for (const edge of sortedActiveBlocking) {
    const from = edge.dependsOnId;
    const to = edge.issueId;
    // Do not mark edges inside unresolved multi-node SCCs as redundant.
    if (sccMultiNodeSet.has(from) && sccMultiNodeSet.has(to)) continue;
    const via = findAlternativePath(
      from,
      to,
      blockingAdj,
      excludedRedundant,
      (u, v) => blockingEdgeMap.get(`${u}\0${v}`) ?? [],
    );
    if (via) {
      redundantEdges.push({ edge, from, to, via });
      excludedRedundant.add(edgeKey(edge));
    }
  }

  // 6. Depth-clamped subtrees
  const clampedSubtrees: ClampedSubtreeReport[] = [];
  for (const bead of sortedBeads) {
    const depth = computeDepth(bead.id, parentOf);
    const hasClampedLabel = (bead.labels ?? []).some(
      (label) => label.trim().toLowerCase() === DEPTH_CLAMPED_LABEL,
    );
    if (depth > maxDepth || hasClampedLabel) {
      const currentParentId = parentOf.get(bead.id) ?? null;
      const suggestedParentId =
        depth > maxDepth
          ? ancestorAtDepth(bead.id, parentOf, clampTargetDepth)
          : currentParentId;
      clampedSubtrees.push({
        beadId: bead.id,
        depth,
        hasClampedLabel,
        currentParentId,
        suggestedParentId,
      });
    }
  }

  // 7. Critical path (open beads only, cycles excluded via feedbackEdgeKeys)
  const criticalPath = computeCriticalPath(sortedBeads, blockingEdges, feedbackEdgeKeys);

  const summary: GraphHealthSummary = {
    nodeCount: sortedBeads.length,
    edgeCount: edges.length,
    cycleCount: cycles.length,
    feedbackEdgeCount: feedbackEdgeKeys.size,
    staleBlockerCount: staleBlockers.length,
    parentConflictCount: parentConflicts.length,
    redundantEdgeCount: redundantEdges.length,
    danglingRefCount: danglingRefs.length,
    clampedSubtreeCount: clampedSubtrees.length,
    criticalPathLength: criticalPath.length,
    healthy:
      cycles.length === 0 &&
      staleBlockers.length === 0 &&
      parentConflicts.length === 0 &&
      danglingRefs.length === 0,
  };

  return {
    cycles,
    staleBlockers,
    parentConflicts,
    redundantEdges,
    danglingRefs,
    clampedSubtrees,
    criticalPath,
    summary,
  };
}

export function buildRepairPlan(
  report: GraphHealthReport,
  opts: RepairPlanOptions = {},
): RepairAction[] {
  const fixCycles = opts.fixCycles ?? true;
  const fixStaleBlockers = opts.fixStaleBlockers ?? true;
  const fixDangling = opts.fixDangling ?? true;
  const fixParentConflicts = opts.fixParentConflicts ?? fixCycles;
  const pruneTransitive = opts.pruneTransitive ?? false;
  const flattenClamped = opts.flattenClamped ?? false;

  const actions: RepairAction[] = [];
  const removedDepKeys = new Set<string>();
  const reparentedIds = new Set<string>();

  const pushRemoveDep = (
    edge: BeadsEdge,
    category: 'cycle' | 'stale_blocker' | 'parent_conflict' | 'redundant' | 'dangling',
    reason: string,
  ) => {
    const key = `${edge.issueId}\0${edge.dependsOnId}`;
    if (removedDepKeys.has(key)) return;
    removedDepKeys.add(key);
    actions.push({
      type: 'remove_dep',
      fromId: edge.issueId,
      toId: edge.dependsOnId,
      edgeType: edge.type,
      reason,
      category,
    });
  };

  // 1. Dangling refs
  if (fixDangling) {
    for (const ref of report.danglingRefs) {
      if (ref.kind === 'edge' && ref.edge) {
        pushRemoveDep(
          ref.edge,
          'dangling',
          `Remove dangling ${ref.edge.type} dependency referencing missing bead ${ref.missingId}`,
        );
      } else if (ref.kind === 'parent' && !reparentedIds.has(ref.beadId)) {
        reparentedIds.add(ref.beadId);
        actions.push({
          type: 'reparent',
          beadId: ref.beadId,
          newParentId: null,
          oldParentId: ref.missingId,
          reason: `Clear dangling parent pointer to missing bead ${ref.missingId}`,
          category: 'dangling',
        });
      }
    }
  }

  // 2. Parent-child conflicts
  if (fixParentConflicts) {
    for (const conflict of report.parentConflicts) {
      if (conflict.edge) {
        if (conflict.edge.type === 'parent-child') {
          if (!reparentedIds.has(conflict.beadId)) {
            reparentedIds.add(conflict.beadId);
            actions.push({
              type: 'reparent',
              beadId: conflict.beadId,
              newParentId: null,
              oldParentId: conflict.relatedBeadId,
              reason: conflict.description,
              category: 'parent_conflict',
            });
          }
          pushRemoveDep(conflict.edge, 'parent_conflict', conflict.description);
        } else {
          pushRemoveDep(conflict.edge, 'parent_conflict', conflict.description);
        }
      } else if (!reparentedIds.has(conflict.beadId)) {
        reparentedIds.add(conflict.beadId);
        actions.push({
          type: 'reparent',
          beadId: conflict.beadId,
          newParentId: null,
          oldParentId: conflict.relatedBeadId,
          reason: conflict.description,
          category: 'parent_conflict',
        });
      }
    }
  }

  // 3. Cycles (minimal feedback edges)
  if (fixCycles) {
    for (const cycle of report.cycles) {
      for (const edge of cycle.feedbackEdges) {
        if (edge.type === 'parent-child' && !reparentedIds.has(edge.issueId)) {
          reparentedIds.add(edge.issueId);
          actions.push({
            type: 'reparent',
            beadId: edge.issueId,
            newParentId: null,
            oldParentId: edge.dependsOnId,
            reason: `Break cycle [${cycle.nodes.join(', ')}] by clearing parent-child edge`,
            category: 'cycle',
          });
        }
        pushRemoveDep(
          edge,
          'cycle',
          `Break cycle [${cycle.nodes.join(', ')}] by removing ${edge.type} edge ${edge.issueId} -> ${edge.dependsOnId}`,
        );
      }
    }
  }

  // 4. Stale blockers (edges first, then status updates)
  if (fixStaleBlockers) {
    for (const stale of report.staleBlockers) {
      if (stale.kind === 'closed_blocker' && stale.edge) {
        pushRemoveDep(
          stale.edge,
          'stale_blocker',
          `Remove stale ${stale.edge.type} dependency on closed bead ${stale.blockerId}`,
        );
      }
    }
    for (const stale of report.staleBlockers) {
      if (stale.kind === 'stuck_blocked_status') {
        actions.push({
          type: 'set_status',
          beadId: stale.beadId,
          status: 'open',
          reason: `Unblock ${stale.beadId}: marked blocked with zero open blockers`,
          category: 'stale_blocker',
        });
      }
    }
  }

  // 5. Redundant transitive edges (opt-in)
  if (pruneTransitive) {
    for (const item of report.redundantEdges) {
      pushRemoveDep(
        item.edge,
        'redundant',
        `Prune redundant transitive edge ${item.from} -> ${item.to} (covered by ${item.via.join(' -> ')})`,
      );
    }
  }

  // 6. Flatten depth-clamped subtrees (opt-in)
  if (flattenClamped) {
    const ordered = [...report.clampedSubtrees].sort(
      (a, b) => a.depth - b.depth || a.beadId.localeCompare(b.beadId),
    );
    const simulatedDepth = new Map<string, number>();
    for (const item of ordered) {
      if (reparentedIds.has(item.beadId)) continue;
      const parentSimDepth = item.currentParentId
        ? simulatedDepth.get(item.currentParentId)
        : undefined;
      const effectiveDepth = parentSimDepth !== undefined ? parentSimDepth + 1 : item.depth;
      if (effectiveDepth > DEFAULT_MAX_DEPTH && item.suggestedParentId !== item.currentParentId) {
        reparentedIds.add(item.beadId);
        simulatedDepth.set(item.beadId, DEFAULT_CLAMP_TARGET_DEPTH + 1);
        actions.push({
          type: 'reparent',
          beadId: item.beadId,
          newParentId: item.suggestedParentId,
          oldParentId: item.currentParentId,
          removeLabel: item.hasClampedLabel ? DEPTH_CLAMPED_LABEL : undefined,
          reason: `Flatten depth-clamped bead ${item.beadId} (depth ${item.depth}) onto ancestor ${item.suggestedParentId ?? 'root'}`,
          category: 'clamped',
        });
      } else {
        simulatedDepth.set(item.beadId, effectiveDepth);
        if (item.hasClampedLabel) {
          reparentedIds.add(item.beadId);
          actions.push({
            type: 'reparent',
            beadId: item.beadId,
            newParentId: item.currentParentId,
            oldParentId: item.currentParentId,
            removeLabel: DEPTH_CLAMPED_LABEL,
            reason: `Clear stale ${DEPTH_CLAMPED_LABEL} label on ${item.beadId} (depth ${effectiveDepth})`,
            category: 'clamped',
          });
        }
      }
    }
  }

  return actions;
}

export function applyRepairPlan(
  repoPath: string,
  plan: RepairAction[],
  opts: ApplyRepairOptions = {},
): ApplyRepairResult {
  const dryRun = opts.dryRun ?? true;
  if (dryRun) {
    return {
      dryRun: true,
      backupPath: null,
      applied: [],
      skipped: plan.map((action) => ({ action, reason: 'dry-run mode' })),
      failed: [],
    };
  }

  const runner = opts.runBd ?? defaultRunBd;
  const backupDir = opts.backupDir ?? join(repoPath, '.beads', 'backups');
  mkdirSync(backupDir, { recursive: true });

  let snapshot = opts.snapshot;
  if (snapshot === undefined) {
    const listed = runner(repoPath, ['list', '--json', '--all'], { allowFail: true });
    let beadsData: unknown = [];
    if (listed.status === 0 && listed.stdout.trim()) {
      try {
        beadsData = JSON.parse(listed.stdout.trim());
      } catch {
        beadsData = listed.stdout.trim();
      }
    }
    snapshot = {
      capturedAt: new Date().toISOString(),
      repoPath,
      beads: beadsData,
      plan,
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = join(backupDir, `graph-doctor-backup-${stamp}.json`);
  writeFileSync(backupPath, JSON.stringify(snapshot, null, 2), 'utf8');

  const applied: RepairAction[] = [];
  const failed: { action: RepairAction; error: string }[] = [];

  for (const action of plan) {
    try {
      if (action.type === 'remove_dep') {
        const res = runner(repoPath, ['dep', 'remove', action.fromId, action.toId], {
          allowFail: true,
        });
        if (res.status !== 0) {
          throw new Error(res.stderr || res.stdout || `exit ${res.status}`);
        }
      } else if (action.type === 'add_dep') {
        const res = runner(
          repoPath,
          ['dep', 'add', action.fromId, action.toId, '--type', action.edgeType],
          { allowFail: true },
        );
        if (res.status !== 0) {
          throw new Error(res.stderr || res.stdout || `exit ${res.status}`);
        }
      } else if (action.type === 'set_status') {
        const res = runner(repoPath, ['update', action.beadId, '-s', action.status, '--json'], {
          allowFail: true,
        });
        if (res.status !== 0) {
          throw new Error(res.stderr || res.stdout || `exit ${res.status}`);
        }
      } else if (action.type === 'reparent') {
        const args = ['update', action.beadId, '--parent', action.newParentId ?? ''];
        if (action.removeLabel) args.push('--remove-label', action.removeLabel);
        args.push('--json');
        const res = runner(repoPath, args, { allowFail: true });
        if (res.status !== 0) {
          throw new Error(res.stderr || res.stdout || `exit ${res.status}`);
        }
      }
      applied.push(action);
    } catch (error) {
      failed.push({
        action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    dryRun: false,
    backupPath,
    applied,
    skipped: [],
    failed,
  };
}

export function applyRepairPlanInMemory(
  beads: GraphBead[],
  edges: BeadsEdge[],
  plan: RepairAction[],
): { beads: GraphBead[]; edges: BeadsEdge[] } {
  const nextBeads = beads.map((bead) => ({
    ...bead,
    labels: [...(bead.labels ?? [])],
    edges: (bead.edges ?? []).map((edge) => ({ ...edge })),
  }));
  const beadById = new Map(nextBeads.map((bead) => [bead.id, bead]));
  let nextEdges = edges.map((edge) => ({ ...edge }));

  for (const action of plan) {
    if (action.type === 'remove_dep') {
      nextEdges = nextEdges.filter(
        (edge) => !(edge.issueId === action.fromId && edge.dependsOnId === action.toId),
      );
      const bead = beadById.get(action.fromId);
      if (bead?.edges) {
        bead.edges = bead.edges.filter(
          (edge) => !(edge.issueId === action.fromId && edge.dependsOnId === action.toId),
        );
      }
    } else if (action.type === 'add_dep') {
      const added: BeadsEdge = {
        issueId: action.fromId,
        dependsOnId: action.toId,
        type: action.edgeType,
      };
      nextEdges.push(added);
      const bead = beadById.get(action.fromId);
      if (bead?.edges) bead.edges.push(added);
    } else if (action.type === 'set_status') {
      const bead = beadById.get(action.beadId);
      if (bead) bead.status = action.status;
    } else if (action.type === 'reparent') {
      const bead = beadById.get(action.beadId);
      if (bead) {
        bead.parent = action.newParentId;
        if (action.removeLabel && bead.labels) {
          bead.labels = bead.labels.filter(
            (label) => label.trim().toLowerCase() !== action.removeLabel!.trim().toLowerCase(),
          );
        }
        if (bead.edges) {
          bead.edges = bead.edges.filter((edge) => edge.type !== 'parent-child');
          if (action.newParentId) {
            bead.edges.push({
              issueId: action.beadId,
              dependsOnId: action.newParentId,
              type: 'parent-child',
            });
          }
        }
      }
      nextEdges = nextEdges.filter(
        (edge) => !(edge.issueId === action.beadId && edge.type === 'parent-child'),
      );
      if (action.newParentId) {
        nextEdges.push({
          issueId: action.beadId,
          dependsOnId: action.newParentId,
          type: 'parent-child',
        });
      }
    }
  }

  return { beads: nextBeads, edges: nextEdges };
}
