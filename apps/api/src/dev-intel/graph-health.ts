import { db, issue, issueLink, project, projectColumn, team } from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { assertPermission, readableProjectIds } from '#shared/access';
import { HttpError } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { updateIssue } from '#modules/issues/service';
import { addIssueLink, removeIssueLink } from '#modules/issues/links';
import {
  MAX_SUBTASK_DEPTH,
  ancestorAtDepth,
  beadDepth,
  isClosedStatus,
  isExcludedFromFlow,
  isReadyStatus,
  projectEdgeKind,
  projectedLink,
  type BeadsEdge,
} from './mapping';
import { recomputeReadyQueue } from './edges';
import { AUTOMATION } from './shared';

export const DEPTH_CLAMPED_LABEL = 'beads:depth-clamped';
const CLAMP_TARGET_DEPTH = MAX_SUBTASK_DEPTH - 1;
const BLOCKING_TYPES = new Set(['blocks', 'conditional-blocks', 'waits-for']);
const CLOSED_STATE_TYPES = new Set(['completed', 'canceled']);

export type GraphBeadInput = {
  id: string;
  title: string;
  status: string;
  stateType: string;
  priority: number;
  issueType: string;
  parent: string | null;
  labels: string[];
  edges: BeadsEdge[];
  issueId: number | null;
  beadId: string | null;
  identifier: string | null;
  projectId: number;
  projectKey: string;
  isReady: boolean;
  blockerCount: number;
  unblocksCount: number;
  depthClamped: boolean;
  fromBead: boolean;
};

export type GraphNode = {
  id: string;
  beadId: string | null;
  issueId: number | null;
  identifier: string | null;
  projectId: number;
  projectKey: string;
  title: string;
  status: string;
  stateType: string;
  priority: number;
  issueType: string;
  parentId: string | null;
  depth: number;
  depthClamped: boolean;
  isReady: boolean;
  blockerCount: number;
  unblocksCount: number;
  onCriticalPath: boolean;
  bottleneckScore: number;
};

export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  type: string;
  kind: 'blocks' | 'parent-child' | 'relates' | 'duplicates' | 'other';
  issueId: string;
  dependsOnId: string;
  isCycle: boolean;
  isRedundant: boolean;
  isStale: boolean;
  isDangling: boolean;
  fromBead: boolean;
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

export type GraphRepairInput = RepairPlanOptions & {
  dryRun?: boolean;
  actions?: RepairAction[];
};

export type GraphMutationInput =
  | { action: 'add_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'remove_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'flip_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'reparent'; nodeId: string; newParentId: string | null };

function edgeKey(edge: BeadsEdge): string {
  return `${edge.issueId}\0${edge.dependsOnId}\0${edge.type}`;
}

function isBlockingType(type: string): boolean {
  return BLOCKING_TYPES.has(type);
}

function edgeKindOf(type: string): GraphEdge['kind'] {
  if (type === 'parent-child') return 'parent-child';
  const projected = projectEdgeKind(type);
  if (projected === 'blocks') return 'blocks';
  if (projected === 'duplicates') return 'duplicates';
  if (projected === 'relates') return 'relates';
  return 'other';
}

function isNodeClosed(bead: Pick<GraphBeadInput, 'status' | 'stateType'>): boolean {
  return isClosedStatus(bead.status) || CLOSED_STATE_TYPES.has(bead.stateType);
}

function collectEdges(nodes: GraphBeadInput[], extraEdges: BeadsEdge[] = []): BeadsEdge[] {
  const seen = new Set<string>();
  const out: BeadsEdge[] = [];
  const push = (edge: BeadsEdge) => {
    const key = edgeKey(edge);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ issueId: edge.issueId, dependsOnId: edge.dependsOnId, type: edge.type });
  };
  for (const node of nodes) {
    for (const edge of node.edges) push(edge);
  }
  for (const edge of extraEdges) push(edge);
  return out.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
}

function buildParentMap(nodes: GraphBeadInput[], edges: BeadsEdge[]): Map<string, string | null> {
  const parentOf = new Map<string, string | null>();
  for (const node of nodes) parentOf.set(node.id, node.parent);
  for (const edge of edges) {
    if (edge.type !== 'parent-child') continue;
    if (!parentOf.get(edge.issueId)) parentOf.set(edge.issueId, edge.dependsOnId);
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
    adj.get(edge.dependsOnId)?.push(edge);
  }
  const state = new Map<string, 0 | 1 | 2>();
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
  nodeById: Map<string, GraphBeadInput>,
  parentOf: Map<string, string | null>,
): BeadsEdge[] {
  const scoreForCut = (edge: BeadsEdge): number => {
    let score = 0;
    if (edge.issueId === edge.dependsOnId) score += 1000;
    if (isBlockingType(edge.type)) score += 100;
    if (isBlockingType(edge.type) && isStrictAncestor(edge.issueId, edge.dependsOnId, parentOf)) {
      score += 200;
    }
    const blocker = nodeById.get(edge.dependsOnId);
    if (blocker && (isNodeClosed(blocker) || isExcludedFromFlow(blocker.status))) {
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
    cycle.sort((a, b) => scoreForCut(b) - scoreForCut(a) || edgeKey(a).localeCompare(edgeKey(b)));
    const chosen = cycle[0]!;
    const idx = remaining.findIndex((edge) => edgeKey(edge) === edgeKey(chosen));
    if (idx >= 0) remaining.splice(idx, 1);
    cut.push(chosen);
  }

  const minimal: BeadsEdge[] = [];
  const sortedCut = [...cut].sort(
    (a, b) => scoreForCut(a) - scoreForCut(b) || edgeKey(a).localeCompare(edgeKey(b)),
  );
  for (const candidate of sortedCut) {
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
  nodes: GraphBeadInput[],
  blockingEdges: BeadsEdge[],
  feedbackEdgeKeys: Set<string>,
): CriticalPathReport {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const openIds = nodes
    .filter((node) => !isNodeClosed(node) && !isExcludedFromFlow(node.status))
    .map((node) => node.id)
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

  const queue = openIds.filter((id) => (indegree.get(id) ?? 0) === 0).sort();
  const topo: string[] = [];
  while (queue.length > 0) {
    const u = queue.shift()!;
    topo.push(u);
    for (const v of [...(adj.get(u) ?? [])].sort()) {
      const deg = (indegree.get(v) ?? 0) - 1;
      indegree.set(v, deg);
      if (deg === 0) {
        queue.push(v);
        queue.sort();
      }
    }
  }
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
  const guard = new Set<string>();
  let cursor = endNode;
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    path.push(cursor);
    cursor = bestPrev.get(cursor) ?? null;
  }
  path.reverse();
  const onPath = new Set(path);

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
      const node = nodeById.get(id)!;
      const downstream = downstreamCount(id);
      const isCritical = onPath.has(id);
      const score = downstream * (isCritical ? 2 : 1) + (isCritical && path.length > 1 ? 1 : 0);
      return {
        beadId: id,
        title: node.title,
        status: node.status,
        downstreamCount: downstream,
        onCriticalPath: isCritical,
        score,
      };
    })
    .filter((item) => item.downstreamCount > 0 || item.onCriticalPath)
    .sort((a, b) => b.score - a.score || b.downstreamCount - a.downstreamCount || a.beadId.localeCompare(b.beadId));

  return { nodes: path, length: path.length, bottlenecks };
}

export function analyzeGraph(
  inputNodes: GraphBeadInput[],
  extraEdges: BeadsEdge[] = [],
): { nodes: GraphNode[]; edges: GraphEdge[]; report: GraphHealthReport } {
  const sortedNodes = [...inputNodes].sort((a, b) => a.id.localeCompare(b.id));
  const nodeById = new Map(sortedNodes.map((node) => [node.id, node]));
  const nodeIds = sortedNodes.map((node) => node.id);
  const edges = collectEdges(sortedNodes, extraEdges);
  const parentOf = buildParentMap(sortedNodes, edges);

  // 1. Dangling references
  const danglingRefs: DanglingRefReport[] = [];
  const danglingEdgeKeys = new Set<string>();
  for (const edge of edges) {
    if (!nodeById.has(edge.issueId)) {
      danglingRefs.push({ kind: 'edge', beadId: edge.issueId, missingId: edge.issueId, edge });
      danglingEdgeKeys.add(edgeKey(edge));
    }
    if (!nodeById.has(edge.dependsOnId)) {
      danglingRefs.push({ kind: 'edge', beadId: edge.issueId, missingId: edge.dependsOnId, edge });
      danglingEdgeKeys.add(edgeKey(edge));
    }
  }
  for (const node of sortedNodes) {
    if (node.parent && !nodeById.has(node.parent)) {
      danglingRefs.push({ kind: 'parent', beadId: node.id, missingId: node.parent, edge: null });
    }
  }

  const validEdges = edges.filter((edge) => !danglingEdgeKeys.has(edgeKey(edge)));
  const blockingEdges = validEdges.filter((edge) => isBlockingType(edge.type));
  const structuralEdges = validEdges.filter(
    (edge) => isBlockingType(edge.type) || edge.type === 'parent-child',
  );

  const explicitParentEdgeSet = new Set(
    validEdges
      .filter((edge) => edge.type === 'parent-child')
      .map((edge) => `${edge.issueId}\0${edge.dependsOnId}`),
  );
  const cycleInputEdges: BeadsEdge[] = [...structuralEdges];
  for (const node of sortedNodes) {
    if (!node.parent || !nodeById.has(node.parent)) continue;
    if (!explicitParentEdgeSet.has(`${node.id}\0${node.parent}`)) {
      cycleInputEdges.push({ issueId: node.id, dependsOnId: node.parent, type: 'parent-child' });
    }
  }

  // 2. Cycles (Tarjan SCC)
  const sccAdj = new Map<string, string[]>();
  for (const id of nodeIds) sccAdj.set(id, []);
  for (const edge of cycleInputEdges) sccAdj.get(edge.dependsOnId)!.push(edge.issueId);
  for (const list of sccAdj.values()) list.sort();

  const sccs = tarjanScc(nodeIds, sccAdj);
  const cycles: CycleReport[] = [];
  const feedbackEdgeKeys = new Set<string>();
  const cycleEdgeKeys = new Set<string>();
  const sccMultiNodeSet = new Set<string>();

  for (const scc of sccs) {
    const memberSet = new Set(scc);
    const internalEdges = cycleInputEdges.filter(
      (edge) => memberSet.has(edge.issueId) && memberSet.has(edge.dependsOnId),
    );
    const hasSelfLoop =
      scc.length === 1 && internalEdges.some((edge) => edge.issueId === edge.dependsOnId);
    if (scc.length <= 1 && !hasSelfLoop) continue;
    if (scc.length > 1) {
      for (const id of scc) sccMultiNodeSet.add(id);
    }
    for (const edge of internalEdges) cycleEdgeKeys.add(edgeKey(edge));
    const feedbackEdges = selectFeedbackEdges(scc, internalEdges, nodeById, parentOf);
    for (const fe of feedbackEdges) feedbackEdgeKeys.add(edgeKey(fe));
    cycles.push({
      nodes: scc,
      edges: internalEdges,
      feedbackEdges,
      hasParentChild: internalEdges.some((edge) => edge.type === 'parent-child'),
    });
  }

  // 3. Parent-child conflicts
  const parentConflicts: ParentConflictReport[] = [];
  const seenConflicts = new Set<string>();
  const pushConflict = (conflict: ParentConflictReport) => {
    const key = `${conflict.kind}\0${conflict.beadId}\0${conflict.relatedBeadId}\0${conflict.edge ? edgeKey(conflict.edge) : ''}`;
    if (seenConflicts.has(key)) return;
    seenConflicts.add(key);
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
  for (const node of sortedNodes) {
    const parent = parentOf.get(node.id);
    if (!parent || !nodeById.has(parent)) continue;
    if (parent === node.id) {
      pushConflict({
        kind: 'self_loop',
        beadId: node.id,
        relatedBeadId: node.id,
        edge: null,
        description: `${node.id} has itself as parent`,
      });
    } else if (isStrictAncestor(node.id, parent, parentOf)) {
      pushConflict({
        kind: 'parent_cycle',
        beadId: node.id,
        relatedBeadId: parent,
        edge: null,
        description: `${node.id} participates in a parent-child cycle via ${parent}`,
      });
    }
  }

  // 4. Stale blockers
  const staleBlockers: StaleBlockerReport[] = [];
  const staleEdgeKeys = new Set<string>();
  const openBlockersByNode = new Map<string, number>();
  for (const edge of blockingEdges) {
    if (edge.issueId === edge.dependsOnId) continue;
    const dependent = nodeById.get(edge.issueId)!;
    const blocker = nodeById.get(edge.dependsOnId)!;
    if (isNodeClosed(blocker)) {
      if (!isNodeClosed(dependent) && !isExcludedFromFlow(dependent.status)) {
        staleBlockers.push({
          kind: 'closed_blocker',
          beadId: dependent.id,
          status: dependent.status,
          blockerId: blocker.id,
          blockerStatus: blocker.status,
          edge,
        });
        staleEdgeKeys.add(edgeKey(edge));
      }
    } else {
      openBlockersByNode.set(dependent.id, (openBlockersByNode.get(dependent.id) ?? 0) + 1);
    }
  }
  for (const node of sortedNodes) {
    if (node.status === 'blocked' && (openBlockersByNode.get(node.id) ?? 0) === 0) {
      staleBlockers.push({
        kind: 'stuck_blocked_status',
        beadId: node.id,
        status: node.status,
        blockerId: null,
        blockerStatus: null,
        edge: null,
      });
    }
  }

  // 5. Redundant transitive edges
  const redundantEdges: RedundantEdgeReport[] = [];
  const redundantEdgeKeys = new Set<string>();
  const blockingAdj = new Map<string, string[]>();
  const blockingEdgeMap = new Map<string, BeadsEdge[]>();
  const activeBlocking = blockingEdges.filter(
    (edge) => edge.issueId !== edge.dependsOnId && !feedbackEdgeKeys.has(edgeKey(edge)),
  );
  for (const id of nodeIds) blockingAdj.set(id, []);
  for (const edge of activeBlocking) {
    const from = edge.dependsOnId;
    const to = edge.issueId;
    const pairKey = `${from}\0${to}`;
    const list = blockingEdgeMap.get(pairKey) ?? [];
    list.push(edge);
    blockingEdgeMap.set(pairKey, list);
    if (!blockingAdj.get(from)!.includes(to)) blockingAdj.get(from)!.push(to);
  }
  for (const list of blockingAdj.values()) list.sort();

  for (const edge of [...activeBlocking].sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)))) {
    const from = edge.dependsOnId;
    const to = edge.issueId;
    if (sccMultiNodeSet.has(from) && sccMultiNodeSet.has(to)) continue;
    const via = findAlternativePath(
      from,
      to,
      blockingAdj,
      redundantEdgeKeys,
      (u, v) => blockingEdgeMap.get(`${u}\0${v}`) ?? [],
    );
    if (via) {
      redundantEdges.push({ edge, from, to, via });
      redundantEdgeKeys.add(edgeKey(edge));
    }
  }

  // 6. Depth-clamped subtrees
  const clampedSubtrees: ClampedSubtreeReport[] = [];
  const depthByNode = new Map<string, number>();
  for (const node of sortedNodes) {
    const depth = beadDepth(node.id, parentOf);
    depthByNode.set(node.id, depth);
    const hasClampedLabel =
      node.depthClamped ||
      node.labels.some((label) => label.trim().toLowerCase() === DEPTH_CLAMPED_LABEL);
    if (depth > MAX_SUBTASK_DEPTH || hasClampedLabel) {
      const currentParentId = parentOf.get(node.id) ?? null;
      clampedSubtrees.push({
        beadId: node.id,
        depth,
        hasClampedLabel,
        currentParentId,
        suggestedParentId:
          depth > MAX_SUBTASK_DEPTH
            ? ancestorAtDepth(node.id, parentOf, CLAMP_TARGET_DEPTH)
            : currentParentId,
      });
    }
  }

  // 7. Critical path
  const criticalPath = computeCriticalPath(sortedNodes, blockingEdges, feedbackEdgeKeys);
  const bottleneckById = new Map(criticalPath.bottlenecks.map((item) => [item.beadId, item]));
  const criticalSet = new Set(criticalPath.nodes);

  const report: GraphHealthReport = {
    cycles,
    staleBlockers,
    parentConflicts,
    redundantEdges,
    danglingRefs,
    clampedSubtrees,
    criticalPath,
    summary: {
      nodeCount: sortedNodes.length,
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
    },
  };

  const graphNodes: GraphNode[] = sortedNodes.map((node) => {
    const bn = bottleneckById.get(node.id);
    const depth = depthByNode.get(node.id) ?? 1;
    return {
      id: node.id,
      beadId: node.beadId,
      issueId: node.issueId,
      identifier: node.identifier,
      projectId: node.projectId,
      projectKey: node.projectKey,
      title: node.title,
      status: node.status,
      stateType: node.stateType,
      priority: node.priority,
      issueType: node.issueType,
      parentId: parentOf.get(node.id) ?? null,
      depth,
      depthClamped: depth > MAX_SUBTASK_DEPTH || node.depthClamped,
      isReady: node.isReady,
      blockerCount: openBlockersByNode.get(node.id) ?? 0,
      unblocksCount: node.unblocksCount,
      onCriticalPath: criticalSet.has(node.id),
      bottleneckScore: bn?.score ?? 0,
    };
  });

  const graphEdges: GraphEdge[] = edges.map((edge) => {
    const key = edgeKey(edge);
    const kind = edgeKindOf(edge.type);
    const flowEdge = kind === 'blocks' || kind === 'parent-child';
    return {
      id: `${edge.dependsOnId}->${edge.issueId}:${edge.type}`,
      source: flowEdge ? edge.dependsOnId : edge.issueId,
      target: flowEdge ? edge.issueId : edge.dependsOnId,
      type: edge.type,
      kind,
      issueId: edge.issueId,
      dependsOnId: edge.dependsOnId,
      isCycle: cycleEdgeKeys.has(key),
      isRedundant: redundantEdgeKeys.has(key),
      isStale: staleEdgeKeys.has(key),
      isDangling: danglingEdgeKeys.has(key),
      fromBead: nodeById.get(edge.issueId)?.fromBead ?? false,
    };
  });

  return { nodes: graphNodes, edges: graphEdges, report };
}

export function buildGraphRepairPlan(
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

  if (pruneTransitive) {
    for (const item of report.redundantEdges) {
      pushRemoveDep(
        item.edge,
        'redundant',
        `Prune redundant transitive edge ${item.from} -> ${item.to} (covered by ${item.via.join(' -> ')})`,
      );
    }
  }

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
      if (effectiveDepth > MAX_SUBTASK_DEPTH && item.suggestedParentId !== item.currentParentId) {
        reparentedIds.add(item.beadId);
        simulatedDepth.set(item.beadId, CLAMP_TARGET_DEPTH + 1);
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

export function applyGraphRepairInMemory(
  nodes: GraphBeadInput[],
  extraEdges: BeadsEdge[],
  plan: RepairAction[],
): { nodes: GraphBeadInput[]; edges: BeadsEdge[] } {
  const nextNodes = nodes.map((node) => ({
    ...node,
    labels: [...node.labels],
    edges: node.edges.map((edge) => ({ ...edge })),
  }));
  const nodeById = new Map(nextNodes.map((node) => [node.id, node]));
  let nextEdges = extraEdges.map((edge) => ({ ...edge }));

  for (const action of plan) {
    if (action.type === 'remove_dep') {
      nextEdges = nextEdges.filter(
        (edge) => !(edge.issueId === action.fromId && edge.dependsOnId === action.toId),
      );
      const node = nodeById.get(action.fromId);
      if (node) {
        node.edges = node.edges.filter(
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
      const node = nodeById.get(action.fromId);
      if (node) node.edges.push(added);
    } else if (action.type === 'set_status') {
      const node = nodeById.get(action.beadId);
      if (node) node.status = action.status;
    } else if (action.type === 'reparent') {
      const node = nodeById.get(action.beadId);
      if (node) {
        node.parent = action.newParentId;
        if (action.removeLabel) {
          node.labels = node.labels.filter(
            (label) => label.trim().toLowerCase() !== action.removeLabel!.trim().toLowerCase(),
          );
          if (action.removeLabel.trim().toLowerCase() === DEPTH_CLAMPED_LABEL) {
            node.depthClamped = false;
          }
        }
        node.edges = node.edges.filter((edge) => edge.type !== 'parent-child');
        if (action.newParentId) {
          node.edges.push({
            issueId: action.beadId,
            dependsOnId: action.newParentId,
            type: 'parent-child',
          });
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

  return { nodes: nextNodes, edges: nextEdges };
}

type LoadedProjectGraph = {
  nodes: GraphBeadInput[];
  extraEdges: BeadsEdge[];
  linksByBead: Map<string, typeof beadsIssueLinks.$inferSelect>;
  linksByIssueId: Map<number, typeof beadsIssueLinks.$inferSelect>;
  nodeIdByIssueId: Map<number, string>;
  issueIdByNodeId: Map<string, number>;
  bindingIds: number[];
};

async function loadGraphData(projectIds: number[]): Promise<LoadedProjectGraph> {
  if (projectIds.length === 0) {
    return {
      nodes: [],
      extraEdges: [],
      linksByBead: new Map(),
      linksByIssueId: new Map(),
      nodeIdByIssueId: new Map(),
      issueIdByNodeId: new Map(),
      bindingIds: [],
    };
  }

  const [projectRows, issueRows, linkRows] = await Promise.all([
    db
      .select({ id: project.id, key: project.key })
      .from(project)
      .where(inArray(project.id, projectIds)),
    db
      .select({
        id: issue.id,
        projectId: issue.projectId,
        sequenceNumber: issue.sequenceNumber,
        title: issue.title,
        priority: issue.priority,
        parentId: issue.parentId,
        archivedAt: issue.archivedAt,
        stateType: projectColumn.stateType,
      })
      .from(issue)
      .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
      .where(and(inArray(issue.projectId, projectIds), isNull(issue.archivedAt))),
    db
      .select()
      .from(beadsIssueLinks)
      .where(inArray(beadsIssueLinks.projectId, projectIds)),
  ]);

  const projectKeyById = new Map(projectRows.map((row) => [row.id, row.key]));
  const activeLinks = linkRows.filter((row) => row.syncState !== 'orphaned');
  const linksByBead = new Map(activeLinks.map((row) => [row.beadId, row]));
  const linksByIssueId = new Map<number, typeof beadsIssueLinks.$inferSelect>();
  const issueById = new Map(issueRows.map((row) => [row.id, row]));
  const nodeIdByIssueId = new Map<number, string>();
  const issueIdByNodeId = new Map<string, number>();

  for (const link of activeLinks) {
    if (link.issueId != null) {
      linksByIssueId.set(link.issueId, link);
      nodeIdByIssueId.set(link.issueId, link.beadId);
      issueIdByNodeId.set(link.beadId, link.issueId);
    }
  }
  for (const row of issueRows) {
    if (!nodeIdByIssueId.has(row.id)) {
      const nodeId = `issue:${row.id}`;
      nodeIdByIssueId.set(row.id, nodeId);
      issueIdByNodeId.set(nodeId, row.id);
    }
  }

  const issueIds = issueRows.map((row) => row.id);
  const issueLinkRows =
    issueIds.length === 0
      ? []
      : await db
          .select()
          .from(issueLink)
          .where(
            or(
              inArray(issueLink.sourceIssueId, issueIds),
              inArray(issueLink.targetIssueId, issueIds),
            ),
          );

  const nodes: GraphBeadInput[] = [];
  const seenNodeIds = new Set<string>();
  const existingEdgePairs = new Set<string>();

  for (const link of activeLinks) {
    const issueRow = link.issueId != null ? issueById.get(link.issueId) : undefined;
    const rawEdges = ((link.rawEdges as BeadsEdge[]) ?? []).map((edge) => ({
      issueId: edge.issueId,
      dependsOnId: edge.dependsOnId,
      type: edge.type,
    }));
    for (const edge of rawEdges) {
      const projected = projectedLink(edge);
      if (projected) {
        existingEdgePairs.add(`${projected.kind}\0${projected.sourceBeadId}\0${projected.targetBeadId}`);
      }
    }
    const projectKey = projectKeyById.get(link.projectId) ?? '';
    const labels = Array.isArray(link.rawLabels)
      ? link.rawLabels.filter((value): value is string => typeof value === 'string')
      : [];
    seenNodeIds.add(link.beadId);
    nodes.push({
      id: link.beadId,
      beadId: link.beadId,
      issueId: link.issueId,
      identifier: issueRow ? `${projectKey}-${issueRow.sequenceNumber}` : null,
      projectId: link.projectId,
      projectKey,
      title: issueRow?.title ?? link.beadId,
      status: link.rawBeadStatus,
      stateType: issueRow?.stateType ?? (isClosedStatus(link.rawBeadStatus) ? 'completed' : 'unstarted'),
      priority: link.rawBeadPriority,
      issueType: link.rawBeadType,
      parent:
        link.rawParentBeadId ??
        (issueRow?.parentId ? (nodeIdByIssueId.get(issueRow.parentId) ?? null) : null),
      labels,
      edges: rawEdges,
      isReady: link.isReady,
      blockerCount: link.blockerCount,
      unblocksCount: link.unblocksCount,
      depthClamped: link.depthClamped,
      fromBead: true,
    });
  }

  for (const row of issueRows) {
    const nodeId = nodeIdByIssueId.get(row.id)!;
    if (seenNodeIds.has(nodeId)) continue;
    const projectKey = projectKeyById.get(row.projectId) ?? '';
    const status = CLOSED_STATE_TYPES.has(row.stateType)
      ? 'closed'
      : row.stateType === 'started'
        ? 'in_progress'
        : 'open';
    const priorityMap: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
    nodes.push({
      id: nodeId,
      beadId: null,
      issueId: row.id,
      identifier: `${projectKey}-${row.sequenceNumber}`,
      projectId: row.projectId,
      projectKey,
      title: row.title,
      status,
      stateType: row.stateType,
      priority: row.priority ? (priorityMap[row.priority] ?? 4) : 4,
      issueType: 'task',
      parent: row.parentId ? (nodeIdByIssueId.get(row.parentId) ?? null) : null,
      labels: [],
      edges: [],
      isReady: isReadyStatus(status),
      blockerCount: 0,
      unblocksCount: 0,
      depthClamped: false,
      fromBead: false,
    });
  }

  const extraEdges: BeadsEdge[] = [];
  for (const row of issueLinkRows) {
    const sourceNode = nodeIdByIssueId.get(row.sourceIssueId);
    const targetNode = nodeIdByIssueId.get(row.targetIssueId);
    if (!sourceNode || !targetNode) continue;
    const pairKey = `${row.kind}\0${sourceNode}\0${targetNode}`;
    if (existingEdgePairs.has(pairKey)) continue;
    if (row.kind === 'blocks') {
      extraEdges.push({ issueId: targetNode, dependsOnId: sourceNode, type: 'blocks' });
    } else if (row.kind === 'duplicates') {
      extraEdges.push({ issueId: sourceNode, dependsOnId: targetNode, type: 'duplicates' });
    } else {
      extraEdges.push({ issueId: sourceNode, dependsOnId: targetNode, type: 'relates-to' });
    }
  }

  return {
    nodes,
    extraEdges,
    linksByBead,
    linksByIssueId,
    nodeIdByIssueId,
    issueIdByNodeId,
    bindingIds: [...new Set(activeLinks.map((row) => row.repoBindingId))],
  };
}

export async function workspaceGraph(
  workspaceId: number,
  userId: string,
  projectId?: number,
) {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }
  const readable = new Set(await readableProjectIds(userId, [['work_items', 'read']]));
  const rows = await db
    .select({ id: project.id })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(team.workspaceId, workspaceId));
  const projectIds = rows
    .map((row) => row.id)
    .filter((id) => readable.has(id))
    .filter((id) => projectId === undefined || id === projectId);

  const loaded = await loadGraphData(projectIds);
  const analyzed = analyzeGraph(loaded.nodes, loaded.extraEdges);
  return {
    nodes: analyzed.nodes,
    edges: analyzed.edges,
    report: analyzed.report,
    criticalPath: analyzed.report.criticalPath,
  };
}

async function applyPostgresAction(
  loaded: LoadedProjectGraph,
  action: RepairAction,
  userId: string,
  affectedBindings: Set<number>,
): Promise<void> {
  const resolveIssueId = (nodeId: string): number | null => {
    const direct = loaded.issueIdByNodeId.get(nodeId);
    if (direct !== undefined) return direct;
    if (nodeId.startsWith('issue:')) {
      const parsed = Number(nodeId.slice('issue:'.length));
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
    return null;
  };

  if (action.type === 'remove_dep') {
    const link = loaded.linksByBead.get(action.fromId);
    if (link) {
      const nextEdges = ((link.rawEdges as BeadsEdge[]) ?? []).filter(
        (edge) => !(edge.issueId === action.fromId && edge.dependsOnId === action.toId),
      );
      await db
        .update(beadsIssueLinks)
        .set({ rawEdges: nextEdges, syncState: 'pending_pull', updatedAt: new Date() })
        .where(eq(beadsIssueLinks.id, link.id));
      link.rawEdges = nextEdges;
      affectedBindings.add(link.repoBindingId);
    }

    const fromIssueId = resolveIssueId(action.fromId);
    const toIssueId = resolveIssueId(action.toId);
    if (fromIssueId && toIssueId && action.edgeType !== 'parent-child') {
      const kind = projectEdgeKind(action.edgeType);
      const existing = await db
        .select()
        .from(issueLink)
        .where(
          or(
            and(eq(issueLink.sourceIssueId, toIssueId), eq(issueLink.targetIssueId, fromIssueId)),
            and(eq(issueLink.sourceIssueId, fromIssueId), eq(issueLink.targetIssueId, toIssueId)),
          ),
        );
      for (const row of existing) {
        if (!kind || row.kind === kind) {
          await removeIssueLink(fromIssueId, row.id, userId);
        }
      }
    }
    return;
  }

  if (action.type === 'add_dep') {
    const link = loaded.linksByBead.get(action.fromId);
    if (link) {
      const current = (link.rawEdges as BeadsEdge[]) ?? [];
      const exists = current.some(
        (edge) =>
          edge.issueId === action.fromId &&
          edge.dependsOnId === action.toId &&
          edge.type === action.edgeType,
      );
      if (!exists) {
        const nextEdges = [
          ...current,
          { issueId: action.fromId, dependsOnId: action.toId, type: action.edgeType },
        ];
        await db
          .update(beadsIssueLinks)
          .set({ rawEdges: nextEdges, syncState: 'pending_pull', updatedAt: new Date() })
          .where(eq(beadsIssueLinks.id, link.id));
        link.rawEdges = nextEdges;
        affectedBindings.add(link.repoBindingId);
      }
    }

    const fromIssueId = resolveIssueId(action.fromId);
    const toIssueId = resolveIssueId(action.toId);
    const kind = projectEdgeKind(action.edgeType);
    if (fromIssueId && toIssueId && kind) {
      const source = kind === 'blocks' ? toIssueId : fromIssueId;
      const target = kind === 'blocks' ? fromIssueId : toIssueId;
      try {
        await addIssueLink(source, target, kind, userId);
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 409) throw error;
      }
    }
    return;
  }

  if (action.type === 'set_status') {
    const link = loaded.linksByBead.get(action.beadId);
    if (link) {
      await db
        .update(beadsIssueLinks)
        .set({
          rawBeadStatus: action.status,
          syncState: 'pending_pull',
          updatedAt: new Date(),
        })
        .where(eq(beadsIssueLinks.id, link.id));
      link.rawBeadStatus = action.status;
      affectedBindings.add(link.repoBindingId);
    }
    return;
  }

  if (action.type === 'reparent') {
    const link = loaded.linksByBead.get(action.beadId);
    if (link) {
      const nextEdges = ((link.rawEdges as BeadsEdge[]) ?? []).filter(
        (edge) => edge.type !== 'parent-child',
      );
      if (action.newParentId) {
        nextEdges.push({
          issueId: action.beadId,
          dependsOnId: action.newParentId,
          type: 'parent-child',
        });
      }
      const nextLabels = Array.isArray(link.rawLabels)
        ? link.rawLabels.filter(
            (label) =>
              !action.removeLabel ||
              String(label).trim().toLowerCase() !== action.removeLabel.trim().toLowerCase(),
          )
        : [];
      await db
        .update(beadsIssueLinks)
        .set({
          rawParentBeadId: action.newParentId,
          rawEdges: nextEdges,
          rawLabels: nextLabels,
          depthClamped:
            action.removeLabel?.trim().toLowerCase() === DEPTH_CLAMPED_LABEL
              ? false
              : link.depthClamped,
          syncState: 'pending_pull',
          updatedAt: new Date(),
        })
        .where(eq(beadsIssueLinks.id, link.id));
      link.rawParentBeadId = action.newParentId;
      link.rawEdges = nextEdges;
      link.rawLabels = nextLabels;
      affectedBindings.add(link.repoBindingId);
    }

    const issueId = resolveIssueId(action.beadId);
    if (issueId) {
      const nextParentIssueId = action.newParentId ? resolveIssueId(action.newParentId) : null;
      await updateIssue(issueId, { parentId: nextParentIssueId }, userId, AUTOMATION);
    }
  }
}

export async function repairProjectGraph(
  projectId: number,
  userId: string,
  input: GraphRepairInput = {},
) {
  await assertPermission(projectId, { id: userId }, 'work_items', 'edit');
  const dryRun = input.dryRun ?? true;
  const loaded = await loadGraphData([projectId]);
  const before = analyzeGraph(loaded.nodes, loaded.extraEdges);
  const actions =
    input.actions && input.actions.length > 0
      ? input.actions
      : buildGraphRepairPlan(before.report, {
          fixCycles: input.fixCycles,
          fixStaleBlockers: input.fixStaleBlockers,
          fixDangling: input.fixDangling,
          fixParentConflicts: input.fixParentConflicts,
          pruneTransitive: input.pruneTransitive,
          flattenClamped: input.flattenClamped,
        });

  if (dryRun) {
    const simulated = applyGraphRepairInMemory(loaded.nodes, loaded.extraEdges, actions);
    const after = analyzeGraph(simulated.nodes, simulated.edges);
    return {
      dryRun: true,
      actions,
      appliedCount: 0,
      failed: [],
      reportBefore: before.report,
      reportAfter: after.report,
    };
  }

  const affectedBindings = new Set<number>();
  const failed: { action: RepairAction; error: string }[] = [];
  let appliedCount = 0;

  for (const action of actions) {
    try {
      await applyPostgresAction(loaded, action, userId, affectedBindings);
      appliedCount += 1;
    } catch (error) {
      failed.push({
        action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const bindingId of affectedBindings) {
    await recomputeReadyQueue(bindingId);
  }

  const reloaded = await loadGraphData([projectId]);
  const after = analyzeGraph(reloaded.nodes, reloaded.extraEdges);

  return {
    dryRun: false,
    actions,
    appliedCount,
    failed,
    reportBefore: before.report,
    reportAfter: after.report,
  };
}

export async function mutateProjectGraph(
  projectId: number,
  userId: string,
  input: GraphMutationInput,
) {
  await assertPermission(projectId, { id: userId }, 'work_items', 'edit');
  const loaded = await loadGraphData([projectId]);
  const nodeIds = new Set(loaded.nodes.map((node) => node.id));
  const ensureNode = (id: string) => {
    if (!nodeIds.has(id)) throw new HttpError(404, `Graph node '${id}' not found in project`);
  };

  const affectedBindings = new Set<number>();

  if (input.action === 'add_edge') {
    const edgeType = input.edgeType ?? 'blocks';
    if (input.sourceId === input.targetId) {
      throw new HttpError(400, 'Cannot create a self-referencing edge');
    }
    ensureNode(input.sourceId);
    ensureNode(input.targetId);
    if (edgeType === 'parent-child') {
      await applyPostgresAction(
        loaded,
        {
          type: 'reparent',
          beadId: input.targetId,
          newParentId: input.sourceId,
          oldParentId: loaded.nodes.find((n) => n.id === input.targetId)?.parent ?? null,
          reason: `Reparent ${input.targetId} under ${input.sourceId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    } else {
      await applyPostgresAction(
        loaded,
        {
          type: 'add_dep',
          fromId: input.targetId,
          toId: input.sourceId,
          edgeType,
          reason: `Add ${edgeType} edge ${input.sourceId} -> ${input.targetId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    }
  } else if (input.action === 'remove_edge') {
    const edgeType = input.edgeType ?? 'blocks';
    if (edgeType === 'parent-child') {
      await applyPostgresAction(
        loaded,
        {
          type: 'reparent',
          beadId: input.targetId,
          newParentId: null,
          oldParentId: input.sourceId,
          reason: `Remove parent-child edge ${input.sourceId} -> ${input.targetId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    } else {
      await applyPostgresAction(
        loaded,
        {
          type: 'remove_dep',
          fromId: input.targetId,
          toId: input.sourceId,
          edgeType,
          reason: `Remove ${edgeType} edge ${input.sourceId} -> ${input.targetId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    }
  } else if (input.action === 'flip_edge') {
    const edgeType = input.edgeType ?? 'blocks';
    if (input.sourceId === input.targetId) {
      throw new HttpError(400, 'Cannot flip a self-referencing edge');
    }
    ensureNode(input.sourceId);
    ensureNode(input.targetId);
    if (edgeType === 'parent-child') {
      await applyPostgresAction(
        loaded,
        {
          type: 'reparent',
          beadId: input.targetId,
          newParentId: null,
          oldParentId: input.sourceId,
          reason: `Clear old parent ${input.sourceId} from ${input.targetId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
      await applyPostgresAction(
        loaded,
        {
          type: 'reparent',
          beadId: input.sourceId,
          newParentId: input.targetId,
          oldParentId: loaded.nodes.find((n) => n.id === input.sourceId)?.parent ?? null,
          reason: `Flip parent-child to ${input.targetId} -> ${input.sourceId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    } else {
      await applyPostgresAction(
        loaded,
        {
          type: 'remove_dep',
          fromId: input.targetId,
          toId: input.sourceId,
          edgeType,
          reason: `Remove ${edgeType} edge ${input.sourceId} -> ${input.targetId} before flip`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
      await applyPostgresAction(
        loaded,
        {
          type: 'add_dep',
          fromId: input.sourceId,
          toId: input.targetId,
          edgeType,
          reason: `Add flipped ${edgeType} edge ${input.targetId} -> ${input.sourceId}`,
          category: 'parent_conflict',
        },
        userId,
        affectedBindings,
      );
    }
  } else if (input.action === 'reparent') {
    ensureNode(input.nodeId);
    if (input.newParentId !== null) {
      if (input.newParentId === input.nodeId) {
        throw new HttpError(400, 'A node cannot be its own parent');
      }
      ensureNode(input.newParentId);
    }
    await applyPostgresAction(
      loaded,
      {
        type: 'reparent',
        beadId: input.nodeId,
        newParentId: input.newParentId,
        oldParentId: loaded.nodes.find((n) => n.id === input.nodeId)?.parent ?? null,
        reason: `Reparent ${input.nodeId} to ${input.newParentId ?? 'root'}`,
        category: 'parent_conflict',
      },
      userId,
      affectedBindings,
    );
  }

  for (const bindingId of affectedBindings) {
    await recomputeReadyQueue(bindingId);
  }

  const reloaded = await loadGraphData([projectId]);
  const analyzed = analyzeGraph(reloaded.nodes, reloaded.extraEdges);
  return {
    ok: true,
    mutation: input,
    nodes: analyzed.nodes,
    edges: analyzed.edges,
    report: analyzed.report,
  };
}
