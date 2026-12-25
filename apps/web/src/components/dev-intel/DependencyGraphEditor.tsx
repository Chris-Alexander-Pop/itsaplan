'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  GitBranch,
  Link2,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import {
  useMutateGraphMutation,
  useRepairGraphMutation,
  useWorkspaceGraphQuery,
  type GraphEdge,
  type GraphHealthReport,
  type GraphNode,
  type GraphRepairResult,
  type RepairAction,
} from '@/features/dev-intel/graph.service';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Layout constants & pure deterministic Sugiyama-style layered DAG layout
// ---------------------------------------------------------------------------

export const NODE_WIDTH = 228;
export const NODE_HEIGHT = 92;
export const LAYER_GAP_X = 96;
export const NODE_GAP_Y = 28;
export const COMPONENT_GAP_Y = 56;
export const CANVAS_PAD = 48;

export type LayoutNode = {
  node: GraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  row: number;
  component: number;
};

export type GraphLayout = {
  nodes: LayoutNode[];
  byId: Map<string, LayoutNode>;
  width: number;
  height: number;
  layerCount: number;
};

function isLayoutFlowEdge(edge: GraphEdge): boolean {
  return edge.kind === 'blocks' || edge.kind === 'parent-child';
}

function compareNodeIds(a: string, b: string): number {
  return a.localeCompare(b);
}

/**
 * Pure, deterministic Sugiyama-style topological layer layout.
 * Handles cycles gracefully by breaking back-edges with 3-color DFS before
 * longest-path layer assignment, and packs disconnected components cleanly.
 */
export function computeLayeredLayout(nodes: GraphNode[], edges: GraphEdge[]): GraphLayout {
  if (nodes.length === 0) {
    return { nodes: [], byId: new Map(), width: 640, height: 320, layerCount: 0 };
  }

  const sortedNodes = [...nodes].sort((a, b) => compareNodeIds(a.id, b.id));
  const nodeById = new Map(sortedNodes.map((node) => [node.id, node]));
  const nodeIds = sortedNodes.map((node) => node.id);

  // Deduplicated directed flow edges (source -> target) between known nodes.
  const dirOut = new Map<string, string[]>();
  const undirAdj = new Map<string, Set<string>>();
  for (const id of nodeIds) {
    dirOut.set(id, []);
    undirAdj.set(id, new Set());
  }

  const seenDirected = new Set<string>();
  const flowEdges = edges
    .filter(
      (edge) =>
        isLayoutFlowEdge(edge) &&
        edge.source !== edge.target &&
        nodeById.has(edge.source) &&
        nodeById.has(edge.target),
    )
    .sort((a, b) => {
      // Put non-cycle edges first so DFS prefers breaking already-flagged cycle edges.
      const cycleDiff = Number(a.isCycle) - Number(b.isCycle);
      if (cycleDiff !== 0) return cycleDiff;
      return compareNodeIds(a.source, b.source) || compareNodeIds(a.target, b.target);
    });

  for (const edge of flowEdges) {
    const key = `${edge.source}\0${edge.target}`;
    if (seenDirected.has(key)) continue;
    seenDirected.add(key);
    dirOut.get(edge.source)!.push(edge.target);
    undirAdj.get(edge.source)!.add(edge.target);
    undirAdj.get(edge.target)!.add(edge.source);
  }
  for (const list of dirOut.values()) list.sort(compareNodeIds);

  // Also connect via non-flow edges for component grouping only, if they link known nodes.
  for (const edge of edges) {
    if (
      edge.source !== edge.target &&
      nodeById.has(edge.source) &&
      nodeById.has(edge.target)
    ) {
      undirAdj.get(edge.source)!.add(edge.target);
      undirAdj.get(edge.target)!.add(edge.source);
    }
  }

  // 1. Weakly connected components (BFS).
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const start of nodeIds) {
    if (visited.has(start)) continue;
    const comp: string[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const current = queue.shift()!;
      comp.push(current);
      const neighbors = [...(undirAdj.get(current) ?? [])].sort(compareNodeIds);
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    comp.sort(compareNodeIds);
    components.push(comp);
  }

  // Largest components first; tie-break alphabetically for determinism.
  components.sort((a, b) => b.length - a.length || compareNodeIds(a[0]!, b[0]!));

  const layoutNodes: LayoutNode[] = [];
  const byId = new Map<string, LayoutNode>();
  let cursorY = CANVAS_PAD;
  let maxLayerCount = 1;
  let maxX = CANVAS_PAD * 2 + NODE_WIDTH;

  components.forEach((compIds, compIdx) => {
    const compSet = new Set(compIds);

    // 2. Break cycles deterministically with iterative-safe 3-color DFS.
    // 0 = unvisited, 1 = active (on stack), 2 = done.
    const color = new Map<string, 0 | 1 | 2>();
    const dagOut = new Map<string, string[]>();
    const dagIn = new Map<string, string[]>();
    const indegree = new Map<string, number>();
    for (const id of compIds) {
      color.set(id, 0);
      dagOut.set(id, []);
      dagIn.set(id, []);
      indegree.set(id, 0);
    }

    const dfsBreakCycles = (start: string) => {
      const stack: Array<{ u: string; nextIdx: number }> = [{ u: start, nextIdx: 0 }];
      color.set(start, 1);

      while (stack.length > 0) {
        const frame = stack[stack.length - 1]!;
        const neighbors = (dirOut.get(frame.u) ?? []).filter((v) => compSet.has(v));
        if (frame.nextIdx >= neighbors.length) {
          color.set(frame.u, 2);
          stack.pop();
          continue;
        }
        const v = neighbors[frame.nextIdx]!;
        frame.nextIdx += 1;
        const vColor = color.get(v) ?? 0;
        if (vColor === 1) {
          // Back-edge forms a cycle: omit from DAG so layering always terminates.
          continue;
        }
        dagOut.get(frame.u)!.push(v);
        dagIn.get(v)!.push(frame.u);
        indegree.set(v, (indegree.get(v) ?? 0) + 1);
        if (vColor === 0) {
          color.set(v, 1);
          stack.push({ u: v, nextIdx: 0 });
        }
      }
    };

    // Start DFS from nodes with lowest incoming count first for natural roots.
    const rawInCount = new Map<string, number>();
    for (const id of compIds) rawInCount.set(id, 0);
    for (const id of compIds) {
      for (const v of dirOut.get(id) ?? []) {
        if (compSet.has(v)) rawInCount.set(v, (rawInCount.get(v) ?? 0) + 1);
      }
    }
    const dfsRoots = [...compIds].sort(
      (a, b) => (rawInCount.get(a) ?? 0) - (rawInCount.get(b) ?? 0) || compareNodeIds(a, b),
    );
    for (const root of dfsRoots) {
      if ((color.get(root) ?? 0) === 0) dfsBreakCycles(root);
    }

    // 3. Longest-path topological layer assignment (Kahn's algorithm).
    const layerOf = new Map<string, number>();
    for (const id of compIds) layerOf.set(id, 0);

    const queue = compIds.filter((id) => (indegree.get(id) ?? 0) === 0).sort(compareNodeIds);
    const topo: string[] = [];
    while (queue.length > 0) {
      const u = queue.shift()!;
      topo.push(u);
      const uLayer = layerOf.get(u) ?? 0;
      for (const v of dagOut.get(u) ?? []) {
        if (uLayer + 1 > (layerOf.get(v) ?? 0)) {
          layerOf.set(v, uLayer + 1);
        }
        const nextDeg = (indegree.get(v) ?? 1) - 1;
        indegree.set(v, nextDeg);
        if (nextDeg === 0) {
          queue.push(v);
          queue.sort(compareNodeIds);
        }
      }
    }
    // Defensive fallback (should be unreachable after DFS back-edge removal).
    if (topo.length < compIds.length) {
      const seen = new Set(topo);
      for (const id of compIds) {
        if (!seen.has(id)) topo.push(id);
      }
    }

    // Group nodes into layers.
    let compLayerCount = 1;
    for (const id of compIds) {
      compLayerCount = Math.max(compLayerCount, (layerOf.get(id) ?? 0) + 1);
    }
    maxLayerCount = Math.max(maxLayerCount, compLayerCount);

    const layers: string[][] = Array.from({ length: compLayerCount }, () => []);
    for (const id of compIds) {
      layers[layerOf.get(id) ?? 0]!.push(id);
    }
    for (const layer of layers) {
      layer.sort((a, b) => {
        const na = nodeById.get(a)!;
        const nb = nodeById.get(b)!;
        return na.priority - nb.priority || compareNodeIds(a, b);
      });
    }

    // 4. Barycenter crossing reduction (2 forward + backward sweeps).
    const orderOf = new Map<string, number>();
    const syncOrders = () => {
      for (const layer of layers) {
        layer.forEach((id, idx) => orderOf.set(id, idx));
      }
    };
    const barycenterSort = (layer: string[], neighborMap: Map<string, string[]>) => {
      layer.sort((a, b) => {
        const aNeighbors = neighborMap.get(a) ?? [];
        const bNeighbors = neighborMap.get(b) ?? [];
        const aScore =
          aNeighbors.length > 0
            ? aNeighbors.reduce((sum, n) => sum + (orderOf.get(n) ?? 0), 0) / aNeighbors.length
            : (orderOf.get(a) ?? 0);
        const bScore =
          bNeighbors.length > 0
            ? bNeighbors.reduce((sum, n) => sum + (orderOf.get(n) ?? 0), 0) / bNeighbors.length
            : (orderOf.get(b) ?? 0);
        if (Math.abs(aScore - bScore) > 1e-6) return aScore - bScore;
        const na = nodeById.get(a)!;
        const nb = nodeById.get(b)!;
        return na.priority - nb.priority || compareNodeIds(a, b);
      });
    };

    syncOrders();
    for (let sweep = 0; sweep < 2; sweep += 1) {
      for (let i = 1; i < layers.length; i += 1) {
        barycenterSort(layers[i]!, dagIn);
        layers[i]!.forEach((id, idx) => orderOf.set(id, idx));
      }
      for (let i = layers.length - 2; i >= 0; i -= 1) {
        barycenterSort(layers[i]!, dagOut);
        layers[i]!.forEach((id, idx) => orderOf.set(id, idx));
      }
    }

    // 5. Assign exact coordinates, centering shorter layers vertically within the component.
    const maxRows = layers.reduce((best, layer) => Math.max(best, layer.length), 1);
    const compHeight = maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * NODE_GAP_Y;

    layers.forEach((layer, layerIdx) => {
      const layerHeight = layer.length * NODE_HEIGHT + Math.max(0, layer.length - 1) * NODE_GAP_Y;
      const offsetY = (compHeight - layerHeight) / 2;
      const x = CANVAS_PAD + layerIdx * (NODE_WIDTH + LAYER_GAP_X);
      maxX = Math.max(maxX, x + NODE_WIDTH + CANVAS_PAD);

      layer.forEach((id, rowIdx) => {
        const y = cursorY + offsetY + rowIdx * (NODE_HEIGHT + NODE_GAP_Y);
        const item: LayoutNode = {
          node: nodeById.get(id)!,
          x,
          y,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          layer: layerIdx,
          row: rowIdx,
          component: compIdx,
        };
        layoutNodes.push(item);
        byId.set(id, item);
      });
    });

    cursorY += compHeight + COMPONENT_GAP_Y;
  });

  const height = Math.max(320, cursorY - COMPONENT_GAP_Y + CANVAS_PAD);
  return {
    nodes: layoutNodes,
    byId,
    width: Math.max(640, maxX),
    height,
    layerCount: maxLayerCount,
  };
}

// ---------------------------------------------------------------------------
// Visual helpers
// ---------------------------------------------------------------------------

type AnomalyFilter = 'all' | 'anomalies' | 'critical' | 'open';

type ConnectMode =
  | null
  | { kind: 'blocks'; sourceId: string }
  | { kind: 'reparent'; nodeId: string };

const PRIORITY_COLORS: Record<number, { bg: string; text: string; border: string }> = {
  0: { bg: 'rgba(239,68,68,0.16)', text: '#dc2626', border: 'rgba(239,68,68,0.45)' },
  1: { bg: 'rgba(249,115,22,0.16)', text: '#ea580c', border: 'rgba(249,115,22,0.45)' },
  2: { bg: 'rgba(100,116,139,0.15)', text: '#475569', border: 'rgba(100,116,139,0.4)' },
  3: { bg: 'rgba(148,163,184,0.14)', text: '#64748b', border: 'rgba(148,163,184,0.35)' },
  4: { bg: 'rgba(148,163,184,0.08)', text: '#94a3b8', border: 'rgba(148,163,184,0.25)' },
};

const CLOSED_STATES = new Set(['completed', 'canceled']);

function isNodeClosed(node: GraphNode): boolean {
  return (
    CLOSED_STATES.has(node.stateType) ||
    node.status === 'closed' ||
    node.status === 'done' ||
    node.status === 'canceled'
  );
}

function statusDotColor(node: GraphNode): string {
  if (isNodeClosed(node)) return '#94a3b8';
  if (node.status === 'blocked') return '#f59e0b';
  if (node.stateType === 'started' || node.status === 'in_progress') return '#3b82f6';
  if (node.isReady) return '#10b981';
  return '#64748b';
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function buildEdgePath(
  source: LayoutNode,
  target: LayoutNode,
): { d: string; labelX: number; labelY: number } {
  if (source.node.id === target.node.id) {
    // Self-loop arc above the node card.
    const cx = source.x + source.width / 2;
    const top = source.y;
    const d = `M ${cx - 18} ${top} C ${cx - 34} ${top - 52}, ${cx + 34} ${top - 52}, ${cx + 18} ${top - 2}`;
    return { d, labelX: cx, labelY: top - 44 };
  }

  const forward = source.x + source.width <= target.x;
  const x1 = forward ? source.x + source.width : source.x;
  const y1 = source.y + source.height / 2;
  const x2 = forward ? target.x : target.x + target.width;
  const y2 = target.y + target.height / 2;

  if (forward) {
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    return { d, labelX: (x1 + x2) / 2, labelY: (y1 + y2) / 2 };
  }

  // Backward / feedback edge: arc gracefully underneath to keep DAG legible.
  const arcOffset = Math.min(110, 48 + Math.abs(x1 - x2) * 0.15);
  const cy1 = y1 + arcOffset;
  const cy2 = y2 + arcOffset;
  const d = `M ${x1} ${y1} C ${x1 - 36} ${cy1}, ${x2 + 36} ${cy2}, ${x2} ${y2}`;
  return { d, labelX: (x1 + x2) / 2, labelY: Math.max(cy1, cy2) - 18 };
}

function actionBadgeTone(category: RepairAction['category']): string {
  switch (category) {
    case 'cycle':
      return 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300';
    case 'stale_blocker':
      return 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'parent_conflict':
      return 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300';
    case 'dangling':
      return 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    case 'redundant':
      return 'border-slate-500/40 bg-slate-500/10 text-slate-700 dark:text-slate-300';
    case 'clamped':
      return 'border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300';
  }
}

function describeActionTarget(action: RepairAction): string {
  if (action.type === 'remove_dep') {
    return `${action.toId} → ${action.fromId} (${action.edgeType})`;
  }
  if (action.type === 'add_dep') {
    return `${action.toId} → ${action.fromId} (${action.edgeType})`;
  }
  if (action.type === 'set_status') {
    return `${action.beadId} → ${action.status}`;
  }
  return `${action.beadId}: parent ${action.oldParentId ?? 'root'} → ${action.newParentId ?? 'root'}`;
}

function totalAnomalies(report: GraphHealthReport | undefined): number {
  if (!report) return 0;
  const s = report.summary;
  return (
    s.cycleCount +
    s.staleBlockerCount +
    s.parentConflictCount +
    s.danglingRefCount +
    s.redundantEdgeCount +
    s.clampedSubtreeCount
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export type DependencyGraphEditorProps = {
  workspaceId: number | undefined;
  projectId?: number;
  className?: string;
  onSelectIssue?: (issueId: number) => void;
};

const MIN_SCALE = 0.2;
const MAX_SCALE = 2.5;

export default function DependencyGraphEditor({
  workspaceId,
  projectId: initialProjectId,
  className,
  onSelectIssue,
}: DependencyGraphEditorProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<number | undefined>(initialProjectId);
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectMode, setConnectMode] = useState<ConnectMode>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Pan & zoom viewport state
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const hasFittedRef = useRef(false);

  // Repair modal state
  const [repairOpen, setRepairOpen] = useState(false);
  const [pruneTransitive, setPruneTransitive] = useState(false);
  const [flattenClamped, setFlattenClamped] = useState(false);
  const [repairPreview, setRepairPreview] = useState<GraphRepairResult | null>(null);
  const [repairError, setRepairError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedProjectId(initialProjectId);
  }, [initialProjectId]);

  const graphQuery = useWorkspaceGraphQuery(workspaceId, selectedProjectId);
  const data = graphQuery.data;
  const report = data?.report;

  // Build project filter choices from loaded graph (keep seen projects even when filtered).
  const [knownProjects, setKnownProjects] = useState<Array<{ id: number; key: string }>>([]);
  useEffect(() => {
    if (!data?.nodes.length) return;
    setKnownProjects((prev) => {
      const map = new Map(prev.map((p) => [p.id, p]));
      let changed = false;
      for (const node of data.nodes) {
        if (!map.has(node.projectId)) {
          map.set(node.projectId, {
            id: node.projectId,
            key: node.projectKey || `Project ${node.projectId}`,
          });
          changed = true;
        }
      }
      if (!changed) return prev;
      return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
    });
  }, [data?.nodes]);

  // Anomaly membership sets derived from report + edge flags.
  const cycleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const cycle of report?.cycles ?? []) {
      for (const id of cycle.nodes) set.add(id);
    }
    for (const edge of data?.edges ?? []) {
      if (edge.isCycle) {
        set.add(edge.source);
        set.add(edge.target);
      }
    }
    return set;
  }, [report?.cycles, data?.edges]);

  const staleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const stale of report?.staleBlockers ?? []) set.add(stale.beadId);
    return set;
  }, [report?.staleBlockers]);

  const parentConflictNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const conflict of report?.parentConflicts ?? []) {
      set.add(conflict.beadId);
      set.add(conflict.relatedBeadId);
    }
    return set;
  }, [report?.parentConflicts]);

  const danglingNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const ref of report?.danglingRefs ?? []) set.add(ref.beadId);
    return set;
  }, [report?.danglingRefs]);

  const clampedNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const node of data?.nodes ?? []) {
      if (node.depthClamped) set.add(node.id);
    }
    for (const item of report?.clampedSubtrees ?? []) set.add(item.beadId);
    return set;
  }, [data?.nodes, report?.clampedSubtrees]);

  const criticalEdgePairs = useMemo(() => {
    const pairs = new Set<string>();
    const path = report?.criticalPath.nodes ?? data?.criticalPath.nodes ?? [];
    for (let i = 0; i < path.length - 1; i += 1) {
      pairs.add(`${path[i]}\0${path[i + 1]}`);
    }
    return pairs;
  }, [report?.criticalPath.nodes, data?.criticalPath.nodes]);

  const isAnomalyNode = useCallback(
    (node: GraphNode) =>
      cycleNodeIds.has(node.id) ||
      staleNodeIds.has(node.id) ||
      parentConflictNodeIds.has(node.id) ||
      danglingNodeIds.has(node.id) ||
      clampedNodeIds.has(node.id),
    [cycleNodeIds, staleNodeIds, parentConflictNodeIds, danglingNodeIds, clampedNodeIds],
  );

  // Filter visible nodes & edges.
  const filteredNodes = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (data?.nodes ?? []).filter((node) => {
      if (anomalyFilter === 'anomalies' && !isAnomalyNode(node)) return false;
      if (anomalyFilter === 'critical' && !node.onCriticalPath) return false;
      if (anomalyFilter === 'open' && isNodeClosed(node)) return false;
      if (query) {
        const hay = `${node.id} ${node.beadId ?? ''} ${node.identifier ?? ''} ${node.title}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [data?.nodes, anomalyFilter, isAnomalyNode, search]);

  const visibleNodeIdSet = useMemo(
    () => new Set(filteredNodes.map((node) => node.id)),
    [filteredNodes],
  );

  const filteredEdges = useMemo(
    () =>
      (data?.edges ?? []).filter(
        (edge) => visibleNodeIdSet.has(edge.source) && visibleNodeIdSet.has(edge.target),
      ),
    [data?.edges, visibleNodeIdSet],
  );

  // Deterministic layered layout.
  const layout = useMemo(
    () => computeLayeredLayout(filteredNodes, filteredEdges),
    [filteredNodes, filteredEdges],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? (data?.nodes.find((n) => n.id === selectedNodeId) ?? null) : null),
    [data?.nodes, selectedNodeId],
  );

  const selectedEdge = useMemo(
    () => (selectedEdgeId ? (data?.edges.find((e) => e.id === selectedEdgeId) ?? null) : null),
    [data?.edges, selectedEdgeId],
  );

  // Resolve target projectId for mutate / repair operations.
  const activeProjectId = useMemo(() => {
    if (selectedProjectId != null) return selectedProjectId;
    if (selectedNode) return selectedNode.projectId;
    if (selectedEdge) {
      const node = data?.nodes.find((n) => n.id === selectedEdge.source || n.id === selectedEdge.target);
      if (node) return node.projectId;
    }
    if (knownProjects.length === 1) return knownProjects[0]!.id;
    return data?.nodes[0]?.projectId;
  }, [selectedProjectId, selectedNode, selectedEdge, knownProjects, data?.nodes]);

  const mutateMutation = useMutateGraphMutation(activeProjectId);
  const repairMutation = useRepairGraphMutation(activeProjectId);

  // Fit graph to viewport.
  const fitToScreen = useCallback(() => {
    const el = viewportRef.current;
    const vw = el?.clientWidth || 960;
    const vh = el?.clientHeight || 560;
    if (layout.nodes.length === 0) {
      setTransform({ x: 0, y: 0, scale: 1 });
      return;
    }
    const scaleX = (vw - 32) / layout.width;
    const scaleY = (vh - 32) / layout.height;
    const scale = Math.max(MIN_SCALE, Math.min(1, Math.min(scaleX, scaleY)));
    const x = (vw - layout.width * scale) / 2;
    const y = (vh - layout.height * scale) / 2;
    setTransform({ x, y, scale });
  }, [layout.height, layout.nodes.length, layout.width]);

  useEffect(() => {
    if (layout.nodes.length > 0 && !hasFittedRef.current) {
      hasFittedRef.current = true;
      fitToScreen();
    }
  }, [layout.nodes.length, fitToScreen]);

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    setTransform((prev) => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
      if (nextScale === prev.scale) return prev;
      const rect = viewportRef.current?.getBoundingClientRect();
      const px = clientX != null && rect ? clientX - rect.left : (rect?.width ?? 960) / 2;
      const py = clientY != null && rect ? clientY - rect.top : (rect?.height ?? 560) / 2;
      const worldX = (px - prev.x) / prev.scale;
      const worldY = (py - prev.y) / prev.scale;
      return {
        scale: nextScale,
        x: px - worldX * nextScale,
        y: py - worldY * nextScale,
      };
    });
  }, []);

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAt(factor, event.clientX, event.clientY);
    },
    [zoomAt],
  );

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | SVGElement;
    if (target.closest('[data-graph-interactive="true"]')) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: transform.x,
      originY: transform.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [transform.x, transform.y]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
    setTransform((prev) => ({
      ...prev,
      x: drag.originX + dx,
      y: drag.originY + dy,
    }));
  }, []);

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) {
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
    }
  }, []);

  // Mutation handlers
  const handleNodeClick = useCallback(
    async (node: GraphNode, event: ReactMouseEvent<SVGGElement>) => {
      event.stopPropagation();
      setActionError(null);

      if (connectMode) {
        if (connectMode.kind === 'blocks') {
          if (connectMode.sourceId === node.id) {
            setConnectMode(null);
            return;
          }
          try {
            await mutateMutation.mutateAsync({
              action: 'add_edge',
              sourceId: connectMode.sourceId,
              targetId: node.id,
              edgeType: 'blocks',
            });
            setConnectMode(null);
          } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Failed to add dependency edge');
          }
          return;
        }
        if (connectMode.kind === 'reparent') {
          if (connectMode.nodeId === node.id) {
            setConnectMode(null);
            return;
          }
          try {
            await mutateMutation.mutateAsync({
              action: 'reparent',
              nodeId: connectMode.nodeId,
              newParentId: node.id,
            });
            setConnectMode(null);
          } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Failed to reparent node');
          }
          return;
        }
      }

      setSelectedEdgeId(null);
      setSelectedNodeId(node.id);
    },
    [connectMode, mutateMutation],
  );

  const handleEdgeClick = useCallback((edge: GraphEdge, event: ReactMouseEvent<SVGGElement>) => {
    event.stopPropagation();
    setActionError(null);
    setConnectMode(null);
    setSelectedNodeId(null);
    setSelectedEdgeId(edge.id);
  }, []);

  const handleFlipSelectedEdge = useCallback(async () => {
    if (!selectedEdge) return;
    setActionError(null);
    try {
      await mutateMutation.mutateAsync({
        action: 'flip_edge',
        sourceId: selectedEdge.dependsOnId,
        targetId: selectedEdge.issueId,
        edgeType: selectedEdge.type,
      });
      setSelectedEdgeId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to flip edge direction');
    }
  }, [mutateMutation, selectedEdge]);

  const handleRemoveSelectedEdge = useCallback(async () => {
    if (!selectedEdge) return;
    setActionError(null);
    try {
      await mutateMutation.mutateAsync({
        action: 'remove_edge',
        sourceId: selectedEdge.dependsOnId,
        targetId: selectedEdge.issueId,
        edgeType: selectedEdge.type,
      });
      setSelectedEdgeId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to remove edge');
    }
  }, [mutateMutation, selectedEdge]);

  const handleReparentToRoot = useCallback(
    async (nodeId: string) => {
      setActionError(null);
      try {
        await mutateMutation.mutateAsync({
          action: 'reparent',
          nodeId,
          newParentId: null,
        });
        setConnectMode(null);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Failed to clear parent');
      }
    },
    [mutateMutation],
  );

  // Repair modal preview runner
  const runRepairPreview = useCallback(
    async (nextPrune: boolean, nextFlatten: boolean) => {
      setRepairError(null);
      try {
        const result = await repairMutation.mutateAsync({
          dryRun: true,
          fixCycles: true,
          fixStaleBlockers: true,
          fixDangling: true,
          fixParentConflicts: true,
          pruneTransitive: nextPrune,
          flattenClamped: nextFlatten,
        });
        setRepairPreview(result);
      } catch (err) {
        setRepairError(err instanceof Error ? err.message : 'Failed to preview graph repairs');
      }
    },
    [repairMutation],
  );

  const handleOpenRepairModal = useCallback(() => {
    setRepairOpen(true);
    setRepairPreview(null);
    void runRepairPreview(pruneTransitive, flattenClamped);
  }, [flattenClamped, pruneTransitive, runRepairPreview]);

  const handleTogglePrune = useCallback(
    (checked: boolean) => {
      setPruneTransitive(checked);
      void runRepairPreview(checked, flattenClamped);
    },
    [flattenClamped, runRepairPreview],
  );

  const handleToggleFlatten = useCallback(
    (checked: boolean) => {
      setFlattenClamped(checked);
      void runRepairPreview(pruneTransitive, checked);
    },
    [pruneTransitive, runRepairPreview],
  );

  const handleApplyRepair = useCallback(async () => {
    setRepairError(null);
    try {
      const result = await repairMutation.mutateAsync({
        dryRun: false,
        fixCycles: true,
        fixStaleBlockers: true,
        fixDangling: true,
        fixParentConflicts: true,
        pruneTransitive,
        flattenClamped,
        actions: repairPreview?.actions,
      });
      if (result.failed.length > 0) {
        setRepairError(
          `Applied ${result.appliedCount} action(s), ${result.failed.length} failed: ${result.failed[0]!.error}`,
        );
        setRepairPreview(result);
        return;
      }
      setRepairOpen(false);
      setRepairPreview(null);
      setSelectedEdgeId(null);
      void graphQuery.refetch();
    } catch (err) {
      setRepairError(err instanceof Error ? err.message : 'Failed to apply graph repairs');
    }
  }, [flattenClamped, graphQuery, pruneTransitive, repairMutation, repairPreview?.actions]);

  // Minimap click handler
  const minimapWidth = 148;
  const minimapHeight = 92;
  const miniScale = Math.min(minimapWidth / layout.width, minimapHeight / layout.height);

  const handleMinimapClick = useCallback(
    (event: ReactMouseEvent<SVGSVGElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const worldX = mx / miniScale;
      const worldY = my / miniScale;
      const vp = viewportRef.current;
      const vw = vp?.clientWidth || 960;
      const vh = vp?.clientHeight || 560;
      setTransform((prev) => ({
        ...prev,
        x: vw / 2 - worldX * prev.scale,
        y: vh / 2 - worldY * prev.scale,
      }));
    },
    [miniScale],
  );

  const anomalyTotal = totalAnomalies(report);
  const summary = report?.summary;

  return (
    <div className={cn('flex flex-col gap-3', className)} data-testid="dependency-graph-editor">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2.5">
        {/* Health Summary */}
        {summary && (
          <div className="flex flex-wrap items-center gap-1.5 pe-2">
            {summary.healthy && anomalyTotal === 0 ? (
              <Badge
                variant="outline"
                className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="size-3" />
                Healthy
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300"
              >
                <AlertTriangle className="size-3" />
                {anomalyTotal} anomalies
              </Badge>
            )}
            {summary.cycleCount > 0 && (
              <Badge variant="outline" className="border-red-500/40 text-red-600 dark:text-red-400">
                {summary.cycleCount} cycle{summary.cycleCount === 1 ? '' : 's'}
              </Badge>
            )}
            {summary.staleBlockerCount > 0 && (
              <Badge
                variant="outline"
                className="border-amber-500/40 text-amber-700 dark:text-amber-300"
              >
                {summary.staleBlockerCount} stale
              </Badge>
            )}
            {summary.parentConflictCount > 0 && (
              <Badge
                variant="outline"
                className="border-orange-500/40 text-orange-700 dark:text-orange-300"
              >
                {summary.parentConflictCount} conflict{summary.parentConflictCount === 1 ? '' : 's'}
              </Badge>
            )}
            {summary.clampedSubtreeCount > 0 && (
              <Badge
                variant="outline"
                className="border-purple-500/40 text-purple-700 dark:text-purple-300"
              >
                {summary.clampedSubtreeCount} clamped
              </Badge>
            )}
          </div>
        )}

        {/* Project Filter */}
        <select
          aria-label="Filter by project"
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={selectedProjectId ?? ''}
          onChange={(event) => {
            const val = event.target.value;
            setSelectedProjectId(val ? Number(val) : undefined);
            hasFittedRef.current = false;
            setSelectedNodeId(null);
            setSelectedEdgeId(null);
            setConnectMode(null);
          }}
        >
          <option value="">All projects</option>
          {knownProjects.map((proj) => (
            <option key={proj.id} value={proj.id}>
              {proj.key}
            </option>
          ))}
        </select>

        {/* Anomaly Filter */}
        <select
          aria-label="Filter nodes"
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={anomalyFilter}
          onChange={(event) => {
            setAnomalyFilter(event.target.value as AnomalyFilter);
            hasFittedRef.current = false;
          }}
        >
          <option value="all">All</option>
          <option value="anomalies">Anomalies Only</option>
          <option value="critical">Critical Path Only</option>
          <option value="open">Open Only</option>
        </select>

        {/* Search */}
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute start-2 size-3.5 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search graph nodes"
            placeholder="Search bead, key, title…"
            className="h-8 w-44 rounded-md border border-input bg-background ps-7 pe-2 text-xs focus:ring-1 focus:ring-ring focus:outline-none"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <div className="ms-auto flex items-center gap-2">
          {/* Quick Edge Actions when an edge is selected */}
          {selectedEdge && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutateMutation.isPending}
                onClick={() => void handleFlipSelectedEdge()}
              >
                <ArrowLeftRight className="size-3.5" />
                Flip Direction
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={mutateMutation.isPending}
                onClick={() => void handleRemoveSelectedEdge()}
              >
                <Trash2 className="size-3.5" />
                Remove Edge
              </Button>
            </>
          )}

          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="Refresh graph"
            onClick={() => void graphQuery.refetch()}
            disabled={graphQuery.isFetching}
          >
            <RefreshCw className={cn('size-3.5', graphQuery.isFetching && 'animate-spin')} />
          </Button>

          <Button
            type="button"
            size="sm"
            variant={anomalyTotal > 0 ? 'destructive' : 'outline'}
            disabled={activeProjectId == null || graphQuery.isLoading}
            onClick={handleOpenRepairModal}
            data-testid="auto-unfuck-button"
          >
            <Wrench className="size-3.5" />
            Auto-Unfuck Graph
          </Button>
        </div>
      </div>

      {/* Connect / Reparent Mode Banner */}
      {connectMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
          <span>
            {connectMode.kind === 'blocks' ? (
              <>
                <strong>Connect dependency:</strong> click a target node so{' '}
                <code className="rounded bg-background/70 px-1">{connectMode.sourceId}</code> blocks it.
              </>
            ) : (
              <>
                <strong>Reparent mode:</strong> click a new parent node for{' '}
                <code className="rounded bg-background/70 px-1">{connectMode.nodeId}</code>.
              </>
            )}
          </span>
          <div className="flex items-center gap-2">
            {connectMode.kind === 'reparent' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mutateMutation.isPending}
                onClick={() => void handleReparentToRoot(connectMode.nodeId)}
              >
                Make Root
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setConnectMode(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Action Error Banner */}
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <span>{actionError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            className="rounded p-0.5 hover:bg-destructive/20"
            onClick={() => setActionError(null)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* Main Split: Canvas + Inspector */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* Interactive Pan & Zoom SVG Canvas */}
        <div
          ref={viewportRef}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="relative h-[560px] w-full cursor-grab overflow-hidden rounded-lg border bg-muted/20 select-none active:cursor-grabbing"
          data-testid="graph-canvas"
        >
          {/* Subtle dot grid */}
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              backgroundImage: 'radial-gradient(circle, var(--border) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          />

          {graphQuery.isLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading dependency graph…
            </div>
          ) : graphQuery.isError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-destructive">
              <AlertTriangle className="size-5" />
              <p>{graphQuery.error instanceof Error ? graphQuery.error.message : 'Failed to load graph'}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void graphQuery.refetch()}>
                Retry
              </Button>
            </div>
          ) : layout.nodes.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              No graph nodes match the current filter.
            </div>
          ) : (
            <svg
              width="100%"
              height="100%"
              className="block"
              role="img"
              aria-label="Beads dependency graph"
            >
              <defs>
                <style>{`
                  @keyframes graph-dash-flow {
                    to { stroke-dashoffset: -20; }
                  }
                  .graph-cycle-dash {
                    animation: graph-dash-flow 0.9s linear infinite;
                  }
                `}</style>
                <marker id="arrow-blocks" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
                </marker>
                <marker id="arrow-parent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#0ea5e9" />
                </marker>
                <marker id="arrow-relates" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
                </marker>
                <marker id="arrow-cycle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
                </marker>
                <marker id="arrow-stale" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
                </marker>
                <marker id="arrow-critical" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#eab308" />
                </marker>
                <marker id="arrow-selected" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6" />
                </marker>
              </defs>

              <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.scale})`}>
                {/* Edges Layer */}
                <g data-layer="edges">
                  {filteredEdges.map((edge) => {
                    const source = layout.byId.get(edge.source);
                    const target = layout.byId.get(edge.target);
                    if (!source || !target) return null;

                    const { d } = buildEdgePath(source, target);
                    const isSelected = selectedEdgeId === edge.id;
                    const isCritical =
                      edge.kind === 'blocks' &&
                      !edge.isCycle &&
                      criticalEdgePairs.has(`${edge.source}\0${edge.target}`);
                    const isWarning = edge.isStale || edge.isDangling;

                    let stroke = '#64748b';
                    let strokeWidth = 1.6;
                    let strokeDasharray: string | undefined;
                    let markerEnd = 'url(#arrow-blocks)';
                    let classNameAttr = '';

                    if (edge.kind === 'parent-child') {
                      stroke = '#0ea5e9';
                      strokeDasharray = '3 4';
                      markerEnd = 'url(#arrow-parent)';
                    } else if (edge.kind === 'relates' || edge.kind === 'duplicates' || edge.kind === 'other') {
                      stroke = '#94a3b8';
                      strokeWidth = 1.2;
                      strokeDasharray = '5 5';
                      markerEnd = 'url(#arrow-relates)';
                    }

                    if (edge.isRedundant) {
                      strokeDasharray = '2 4';
                      strokeWidth = 1.3;
                    }
                    if (isCritical) {
                      stroke = '#eab308';
                      strokeWidth = 3;
                      strokeDasharray = undefined;
                      markerEnd = 'url(#arrow-critical)';
                    }
                    if (isWarning) {
                      stroke = '#f59e0b';
                      strokeWidth = 2.2;
                      strokeDasharray = '6 3';
                      markerEnd = 'url(#arrow-stale)';
                    }
                    if (edge.isCycle) {
                      stroke = '#ef4444';
                      strokeWidth = 2.6;
                      strokeDasharray = '6 4';
                      markerEnd = 'url(#arrow-cycle)';
                      classNameAttr = 'graph-cycle-dash';
                    }
                    if (isSelected) {
                      stroke = '#3b82f6';
                      strokeWidth = Math.max(strokeWidth, 3);
                      markerEnd = 'url(#arrow-selected)';
                    }

                    return (
                      <g
                        key={edge.id}
                        data-graph-interactive="true"
                        data-edge-id={edge.id}
                        data-edge-cycle={edge.isCycle ? 'true' : undefined}
                        data-edge-stale={isWarning ? 'true' : undefined}
                        data-edge-critical={isCritical ? 'true' : undefined}
                        role="button"
                        aria-label={`${edge.type} edge from ${edge.source} to ${edge.target}`}
                        className="cursor-pointer"
                        onClick={(event) => handleEdgeClick(edge, event)}
                      >
                        <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                        {isSelected && (
                          <path
                            d={d}
                            fill="none"
                            stroke="rgba(59,130,246,0.28)"
                            strokeWidth={8}
                          />
                        )}
                        <path
                          d={d}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={strokeWidth}
                          strokeDasharray={strokeDasharray}
                          markerEnd={markerEnd}
                          className={classNameAttr}
                          opacity={edge.isRedundant && !isSelected ? 0.55 : 0.95}
                        />
                      </g>
                    );
                  })}
                </g>

                {/* Nodes Layer */}
                <g data-layer="nodes">
                  {layout.nodes.map(({ node, x, y, width, height }) => {
                    const isSelected = selectedNodeId === node.id;
                    const isCycle = cycleNodeIds.has(node.id);
                    const isStale = staleNodeIds.has(node.id);
                    const isClamped = clampedNodeIds.has(node.id);
                    const isCritical = node.onCriticalPath;
                    const isConnectSource =
                      (connectMode?.kind === 'blocks' && connectMode.sourceId === node.id) ||
                      (connectMode?.kind === 'reparent' && connectMode.nodeId === node.id);

                    const pStyle = PRIORITY_COLORS[node.priority] ?? PRIORITY_COLORS[2]!;
                    const primaryId = node.beadId ?? node.id;

                    let ringColor = 'var(--border)';
                    let ringWidth = 1.25;
                    if (isCritical) {
                      ringColor = '#eab308';
                      ringWidth = 2;
                    }
                    if (isStale) {
                      ringColor = '#f59e0b';
                      ringWidth = 2;
                    }
                    if (isCycle) {
                      ringColor = '#ef4444';
                      ringWidth = 2.5;
                    }
                    if (isSelected || isConnectSource) {
                      ringColor = '#3b82f6';
                      ringWidth = 2.5;
                    }

                    return (
                      <g
                        key={node.id}
                        transform={`translate(${x} ${y})`}
                        data-graph-interactive="true"
                        data-node-id={node.id}
                        data-node-cycle={isCycle ? 'true' : undefined}
                        data-node-stale={isStale ? 'true' : undefined}
                        data-node-clamped={isClamped ? 'true' : undefined}
                        role="button"
                        aria-label={`${primaryId}: ${node.title}`}
                        className="cursor-pointer"
                        onClick={(event) => void handleNodeClick(node, event)}
                      >
                        {/* Outer anomaly glow ring */}
                        {(isCycle || isConnectSource || isSelected) && (
                          <rect
                            x={-4}
                            y={-4}
                            width={width + 8}
                            height={height + 8}
                            rx={13}
                            fill="none"
                            stroke={isCycle ? 'rgba(239,68,68,0.45)' : 'rgba(59,130,246,0.45)'}
                            strokeWidth={2}
                          />
                        )}

                        {/* Card background */}
                        <rect
                          x={0}
                          y={0}
                          width={width}
                          height={height}
                          rx={10}
                          fill="var(--card)"
                          stroke={ringColor}
                          strokeWidth={ringWidth}
                          style={{ opacity: isNodeClosed(node) ? 0.7 : 1 }}
                        />

                        {/* Top row: status dot + beadId + identifier + priority pill */}
                        <circle cx={15} cy={19} r={4.5} fill={statusDotColor(node)} />
                        <text
                          x={26}
                          y={23}
                          fontSize={11}
                          fontWeight={600}
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                          fill="var(--foreground)"
                        >
                          {truncateText(primaryId, 16)}
                        </text>

                        {node.identifier && (
                          <text
                            x={width - 42}
                            y={23}
                            textAnchor="end"
                            fontSize={10}
                            fontFamily="ui-monospace, SFMono-Regular, monospace"
                            fill="var(--muted-foreground)"
                          >
                            {truncateText(node.identifier, 10)}
                          </text>
                        )}

                        {/* Priority pill */}
                        <rect
                          x={width - 36}
                          y={10}
                          width={26}
                          height={17}
                          rx={5}
                          fill={pStyle.bg}
                          stroke={pStyle.border}
                          strokeWidth={1}
                        />
                        <text
                          x={width - 23}
                          y={22}
                          textAnchor="middle"
                          fontSize={10}
                          fontWeight={700}
                          fill={pStyle.text}
                        >
                          P{node.priority}
                        </text>

                        {/* Title */}
                        <text
                          x={12}
                          y={47}
                          fontSize={12}
                          fontWeight={500}
                          fill="var(--foreground)"
                        >
                          {truncateText(node.title, 28)}
                        </text>

                        {/* Bottom row: blocker/unblocks counts + anomaly badges */}
                        <text
                          x={12}
                          y={75}
                          fontSize={10.5}
                          fill="var(--muted-foreground)"
                          fontFamily="ui-monospace, SFMono-Regular, monospace"
                        >
                          ↓{node.blockerCount} blk · ↑{node.unblocksCount} unblk
                        </text>

                        {/* Anomaly badges on bottom-right */}
                        <g transform={`translate(${width - 10} 63)`}>
                          {isClamped && (
                            <g transform="translate(-52 0)">
                              <rect
                                x={0}
                                y={0}
                                width={52}
                                height={17}
                                rx={4}
                                fill="rgba(168,85,247,0.18)"
                                stroke="rgba(168,85,247,0.5)"
                                strokeWidth={1}
                              />
                              <text
                                x={26}
                                y={12}
                                textAnchor="middle"
                                fontSize={9}
                                fontWeight={600}
                                fill="#9333ea"
                              >
                                clamped
                              </text>
                            </g>
                          )}
                          {isStale && (
                            <g transform={`translate(${isClamped ? -94 : -38} 0)`}>
                              <rect
                                x={0}
                                y={0}
                                width={38}
                                height={17}
                                rx={4}
                                fill="rgba(245,158,11,0.2)"
                                stroke="rgba(245,158,11,0.55)"
                                strokeWidth={1}
                              />
                              <text
                                x={19}
                                y={12}
                                textAnchor="middle"
                                fontSize={9}
                                fontWeight={600}
                                fill="#d97706"
                              >
                                stale
                              </text>
                            </g>
                          )}
                          {isCycle && !isStale && !isClamped && (
                            <g transform="translate(-38 0)">
                              <rect
                                x={0}
                                y={0}
                                width={38}
                                height={17}
                                rx={4}
                                fill="rgba(239,68,68,0.18)"
                                stroke="rgba(239,68,68,0.55)"
                                strokeWidth={1}
                              />
                              <text
                                x={19}
                                y={12}
                                textAnchor="middle"
                                fontSize={9}
                                fontWeight={600}
                                fill="#dc2626"
                              >
                                cycle
                              </text>
                            </g>
                          )}
                        </g>
                      </g>
                    );
                  })}
                </g>
              </g>
            </svg>
          )}

          {/* Zoom Controls (top-left) */}
          <div
            data-graph-interactive="true"
            className="absolute start-3 top-3 flex items-center gap-1 rounded-md border bg-card/90 p-1 shadow-xs backdrop-blur-xs"
          >
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Zoom out"
              onClick={() => zoomAt(1 / 1.2)}
            >
              <Minus className="size-3.5" />
            </Button>
            <span className="min-w-11 text-center text-xs tabular-nums text-muted-foreground">
              {Math.round(transform.scale * 100)}%
            </span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Zoom in"
              onClick={() => zoomAt(1.2)}
            >
              <Plus className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Fit to screen"
              onClick={fitToScreen}
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </div>

          {/* Legend (bottom-left) */}
          <div className="pointer-events-none absolute start-3 bottom-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border bg-card/90 px-2.5 py-1.5 text-[10px] text-muted-foreground shadow-xs backdrop-blur-xs">
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 bg-slate-500" /> blocks
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 border-t border-dashed border-sky-500" /> parent-child
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 border-t-2 border-dashed border-red-500" /> cycle
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 border-t-2 border-dashed border-amber-500" /> stale/dangling
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 bg-yellow-500" /> critical path
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 rounded-sm bg-purple-500/40 ring-1 ring-purple-500" /> clamped
            </span>
          </div>

          {/* Minimap (bottom-right) */}
          {layout.nodes.length > 0 && (
            <div
              data-graph-interactive="true"
              className="absolute end-3 bottom-3 overflow-hidden rounded-md border bg-card/90 p-1 shadow-xs backdrop-blur-xs"
            >
              <svg
                width={minimapWidth}
                height={minimapHeight}
                className="block cursor-pointer"
                onClick={handleMinimapClick}
                aria-label="Graph minimap"
              >
                {layout.nodes.map((ln) => {
                  const fill = cycleNodeIds.has(ln.node.id)
                    ? '#ef4444'
                    : staleNodeIds.has(ln.node.id)
                      ? '#f59e0b'
                      : clampedNodeIds.has(ln.node.id)
                        ? '#a855f7'
                        : ln.node.onCriticalPath
                          ? '#eab308'
                          : '#64748b';
                  return (
                    <rect
                      key={ln.node.id}
                      x={ln.x * miniScale}
                      y={ln.y * miniScale}
                      width={Math.max(4, ln.width * miniScale)}
                      height={Math.max(2.5, ln.height * miniScale)}
                      rx={1}
                      fill={fill}
                      opacity={selectedNodeId === ln.node.id ? 1 : 0.75}
                    />
                  );
                })}
                {viewportRef.current && (
                  <rect
                    x={(-transform.x / transform.scale) * miniScale}
                    y={(-transform.y / transform.scale) * miniScale}
                    width={(viewportRef.current.clientWidth / transform.scale) * miniScale}
                    height={(viewportRef.current.clientHeight / transform.scale) * miniScale}
                    fill="rgba(59,130,246,0.08)"
                    stroke="#3b82f6"
                    strokeWidth={1}
                  />
                )}
              </svg>
            </div>
          )}
        </div>

        {/* Inspector Side Panel */}
        <aside className="flex flex-col gap-3 rounded-lg border bg-card p-3 text-sm">
          {selectedNode ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
                    <span>{selectedNode.beadId ?? selectedNode.id}</span>
                    {selectedNode.identifier && (
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                        {selectedNode.identifier}
                      </Badge>
                    )}
                    <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                      P{selectedNode.priority}
                    </Badge>
                  </div>
                  <h3 className="mt-1 font-medium leading-snug">{selectedNode.title}</h3>
                </div>
                <button
                  type="button"
                  aria-label="Close inspector"
                  className="rounded p-1 text-muted-foreground hover:bg-muted"
                  onClick={() => setSelectedNodeId(null)}
                >
                  <X className="size-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/30 p-2 text-xs">
                <div>
                  <span className="text-muted-foreground">Status</span>
                  <div className="font-medium">{selectedNode.status}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Type</span>
                  <div className="font-medium">{selectedNode.issueType}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Blockers</span>
                  <div className="tabular-nums font-medium">{selectedNode.blockerCount}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Unblocks</span>
                  <div className="tabular-nums font-medium">{selectedNode.unblocksCount}</div>
                </div>
                <div>
                  <span className="text-muted-foreground">Depth</span>
                  <div className="tabular-nums font-medium">
                    {selectedNode.depth}
                    {selectedNode.depthClamped ? ' (clamped)' : ''}
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground">Bottleneck</span>
                  <div className="tabular-nums font-medium">{selectedNode.bottleneckScore}</div>
                </div>
              </div>

              {/* Node Anomaly Flags */}
              <div className="flex flex-wrap gap-1">
                {cycleNodeIds.has(selectedNode.id) && (
                  <Badge variant="outline" className="border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300">
                    Cycle member
                  </Badge>
                )}
                {staleNodeIds.has(selectedNode.id) && (
                  <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                    Stale blocker
                  </Badge>
                )}
                {clampedNodeIds.has(selectedNode.id) && (
                  <Badge variant="outline" className="border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300">
                    depthClamped
                  </Badge>
                )}
                {selectedNode.onCriticalPath && (
                  <Badge variant="outline" className="border-yellow-500/40 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300">
                    Critical path
                  </Badge>
                )}
              </div>

              {/* Direct Graph Actions */}
              <div className="flex flex-col gap-2 border-t pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={mutateMutation.isPending}
                  onClick={() => setConnectMode({ kind: 'blocks', sourceId: selectedNode.id })}
                >
                  <Link2 className="size-3.5" />
                  Connect dependency (blocks)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={mutateMutation.isPending}
                  onClick={() => setConnectMode({ kind: 'reparent', nodeId: selectedNode.id })}
                >
                  <GitBranch className="size-3.5" />
                  Reparent under…
                </Button>
                {selectedNode.parentId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={mutateMutation.isPending}
                    onClick={() => void handleReparentToRoot(selectedNode.id)}
                  >
                    Clear parent ({selectedNode.parentId})
                  </Button>
                )}
                {selectedNode.issueId != null && onSelectIssue && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onSelectIssue(selectedNode.issueId!)}
                  >
                    Open issue
                  </Button>
                )}
              </div>
            </>
          ) : selectedEdge ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs text-muted-foreground">Selected Edge</div>
                  <h3 className="mt-0.5 font-mono text-xs font-medium break-all">
                    {selectedEdge.source} → {selectedEdge.target}
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label="Close inspector"
                  className="rounded p-1 text-muted-foreground hover:bg-muted"
                  onClick={() => setSelectedEdgeId(null)}
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Badge variant="secondary">{selectedEdge.type}</Badge>
                {selectedEdge.isCycle && (
                  <Badge variant="outline" className="border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300">
                    cycle
                  </Badge>
                )}
                {selectedEdge.isStale && (
                  <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                    stale
                  </Badge>
                )}
                {selectedEdge.isDangling && (
                  <Badge variant="outline" className="border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300">
                    dangling
                  </Badge>
                )}
                {selectedEdge.isRedundant && (
                  <Badge variant="outline">redundant</Badge>
                )}
              </div>
              <div className="flex flex-col gap-2 border-t pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={mutateMutation.isPending}
                  onClick={() => void handleFlipSelectedEdge()}
                >
                  <ArrowLeftRight className="size-3.5" />
                  Flip Direction
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={mutateMutation.isPending}
                  onClick={() => void handleRemoveSelectedEdge()}
                >
                  <Trash2 className="size-3.5" />
                  Remove Edge
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Graph Inspector
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Click any node to inspect, connect dependencies, or reparent. Click an edge to flip
                  or remove it.
                </p>
              </div>

              {summary && (
                <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/30 p-2 text-xs">
                  <div>
                    <span className="text-muted-foreground">Nodes</span>
                    <div className="tabular-nums font-medium">{summary.nodeCount}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Edges</span>
                    <div className="tabular-nums font-medium">{summary.edgeCount}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Critical Path</span>
                    <div className="tabular-nums font-medium">{summary.criticalPathLength}</div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Feedback Edges</span>
                    <div className="tabular-nums font-medium">{summary.feedbackEdgeCount}</div>
                  </div>
                </div>
              )}

              {(report?.criticalPath.bottlenecks.length ?? 0) > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="text-xs font-medium text-muted-foreground">Top Bottlenecks</div>
                  <div className="flex flex-col gap-1">
                    {report!.criticalPath.bottlenecks.slice(0, 5).map((bn) => (
                      <button
                        key={bn.beadId}
                        type="button"
                        className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/60"
                        onClick={() => {
                          setSelectedEdgeId(null);
                          setSelectedNodeId(bn.beadId);
                        }}
                      >
                        <span className="truncate font-mono">{bn.beadId}</span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          ↓{bn.downstreamCount} · s{bn.score}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Auto-Unfuck Graph Confirmation Modal */}
      <Dialog open={repairOpen} onOpenChange={setRepairOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wrench className="size-4" />
              Auto-Unfuck Graph Preview
            </DialogTitle>
            <DialogDescription>
              Review every detected anomaly and planned repair action before applying changes to
              Postgres and queueing sync back to Beads.
            </DialogDescription>
          </DialogHeader>

          {/* Repair Options Toggles */}
          <div className="grid grid-cols-1 gap-2 rounded-md border bg-muted/30 p-3 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 text-xs">
              <span>
                <span className="block font-medium">Prune transitive edges</span>
                <span className="text-muted-foreground">Remove redundant shortcut dependencies</span>
              </span>
              <Switch
                aria-label="pruneTransitive"
                checked={pruneTransitive}
                onCheckedChange={handleTogglePrune}
                disabled={repairMutation.isPending}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-xs">
              <span>
                <span className="block font-medium">Flatten clamped trees</span>
                <span className="text-muted-foreground">Reparent nodes exceeding max depth</span>
              </span>
              <Switch
                aria-label="flattenClamped"
                checked={flattenClamped}
                onCheckedChange={handleToggleFlatten}
                disabled={repairMutation.isPending}
              />
            </label>
          </div>

          {repairError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {repairError}
            </div>
          )}

          {repairMutation.isPending && !repairPreview ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Analyzing graph and simulating repairs…
            </div>
          ) : repairPreview ? (
            <div className="flex flex-col gap-4">
              {/* Before → After Summary */}
              <div className="grid grid-cols-3 gap-2 text-xs sm:grid-cols-6">
                {(
                  [
                    ['Cycles', repairPreview.reportBefore.summary.cycleCount, repairPreview.reportAfter.summary.cycleCount],
                    ['Stale', repairPreview.reportBefore.summary.staleBlockerCount, repairPreview.reportAfter.summary.staleBlockerCount],
                    ['Conflicts', repairPreview.reportBefore.summary.parentConflictCount, repairPreview.reportAfter.summary.parentConflictCount],
                    ['Dangling', repairPreview.reportBefore.summary.danglingRefCount, repairPreview.reportAfter.summary.danglingRefCount],
                    ['Redundant', repairPreview.reportBefore.summary.redundantEdgeCount, repairPreview.reportAfter.summary.redundantEdgeCount],
                    ['Clamped', repairPreview.reportBefore.summary.clampedSubtreeCount, repairPreview.reportAfter.summary.clampedSubtreeCount],
                  ] as const
                ).map(([label, before, after]) => (
                  <div key={label} className="rounded-md border bg-card p-2 text-center">
                    <div className="text-[10px] text-muted-foreground">{label}</div>
                    <div className="mt-0.5 tabular-nums font-semibold">
                      <span className={before > 0 ? 'text-destructive' : ''}>{before}</span>
                      <span className="mx-1 text-muted-foreground">→</span>
                      <span className={after === 0 && before > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                        {after}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Detected Anomalies Breakdown */}
              <div className="flex flex-col gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Detected Anomalies
                </h4>
                <div className="flex flex-col gap-1.5 text-xs">
                  {repairPreview.reportBefore.cycles.map((cycle, idx) => (
                    <div key={`cycle-${idx}`} className="rounded-md border border-red-500/30 bg-red-500/5 px-2.5 py-1.5">
                      <span className="font-semibold text-red-700 dark:text-red-300">Cycle:</span>{' '}
                      <span className="font-mono">{cycle.nodes.join(' ↔ ')}</span>
                    </div>
                  ))}
                  {repairPreview.reportBefore.staleBlockers.map((stale, idx) => (
                    <div key={`stale-${idx}`} className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-1.5">
                      <span className="font-semibold text-amber-700 dark:text-amber-300">Stale blocker:</span>{' '}
                      {stale.kind === 'closed_blocker'
                        ? `${stale.beadId} waits on closed ${stale.blockerId} (${stale.blockerStatus})`
                        : `${stale.beadId} is marked blocked with zero open blockers`}
                    </div>
                  ))}
                  {repairPreview.reportBefore.parentConflicts.map((conflict, idx) => (
                    <div key={`conflict-${idx}`} className="rounded-md border border-orange-500/30 bg-orange-500/5 px-2.5 py-1.5">
                      <span className="font-semibold text-orange-700 dark:text-orange-300">Parent conflict:</span>{' '}
                      {conflict.description}
                    </div>
                  ))}
                  {repairPreview.reportBefore.danglingRefs.map((ref, idx) => (
                    <div key={`dangling-${idx}`} className="rounded-md border border-rose-500/30 bg-rose-500/5 px-2.5 py-1.5">
                      <span className="font-semibold text-rose-700 dark:text-rose-300">Dangling {ref.kind}:</span>{' '}
                      {ref.beadId} references missing {ref.missingId}
                    </div>
                  ))}
                  {repairPreview.reportBefore.redundantEdges.map((item, idx) => (
                    <div key={`redundant-${idx}`} className="rounded-md border px-2.5 py-1.5 text-muted-foreground">
                      <span className="font-semibold text-foreground">Redundant edge:</span>{' '}
                      <span className="font-mono">
                        {item.from} → {item.to}
                      </span>{' '}
                      (via {item.via.join(' → ')})
                    </div>
                  ))}
                  {repairPreview.reportBefore.clampedSubtrees.map((item, idx) => (
                    <div key={`clamped-${idx}`} className="rounded-md border border-purple-500/30 bg-purple-500/5 px-2.5 py-1.5">
                      <span className="font-semibold text-purple-700 dark:text-purple-300">Clamped tree:</span>{' '}
                      {item.beadId} at depth {item.depth}
                      {item.suggestedParentId ? ` (suggested parent: ${item.suggestedParentId})` : ''}
                    </div>
                  ))}
                  {totalAnomalies(repairPreview.reportBefore) === 0 && (
                    <p className="py-2 text-muted-foreground">No anomalies detected — graph is healthy.</p>
                  )}
                </div>
              </div>

              {/* Planned Repair Actions */}
              <div className="flex flex-col gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Planned Repair Actions ({repairPreview.actions.length})
                </h4>
                {repairPreview.actions.length === 0 ? (
                  <p className="rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                    No repair actions required for the selected options.
                  </p>
                ) : (
                  <ul className="flex max-h-52 flex-col gap-1.5 overflow-y-auto text-xs">
                    {repairPreview.actions.map((action, idx) => (
                      <li
                        key={`${action.type}-${action.category}-${idx}`}
                        className="flex flex-col gap-0.5 rounded-md border bg-card px-2.5 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant="outline"
                            className={cn('px-1.5 py-0 text-[10px]', actionBadgeTone(action.category))}
                          >
                            {action.category}
                          </Badge>
                          <span className="font-mono font-semibold">{action.type}</span>
                          <span className="font-mono text-muted-foreground">
                            {describeActionTarget(action)}
                          </span>
                        </div>
                        <span className="text-muted-foreground">{action.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRepairOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={
                repairMutation.isPending || !repairPreview || repairPreview.actions.length === 0
              }
              onClick={() => void handleApplyRepair()}
              data-testid="apply-repair-button"
            >
              {repairMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Wrench className="size-3.5" />
              )}
              Apply Repair
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
