import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type BeadsEdge = {
  issueId: string;
  dependsOnId: string;
  type: string;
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

export type WorkspaceGraphResponse = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  report: GraphHealthReport;
  criticalPath: CriticalPathReport;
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

export type GraphRepairResult = {
  dryRun: boolean;
  actions: RepairAction[];
  appliedCount: number;
  failed: { action: RepairAction; error: string }[];
  reportBefore: GraphHealthReport;
  reportAfter: GraphHealthReport;
};

export type GraphMutateInput =
  | { action: 'add_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'remove_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'flip_edge'; sourceId: string; targetId: string; edgeType?: string }
  | { action: 'reparent'; nodeId: string; newParentId: string | null };

export type GraphMutateResult = {
  ok: true;
  mutation: GraphMutateInput;
  nodes: GraphNode[];
  edges: GraphEdge[];
  report: GraphHealthReport;
};

export const workspaceGraphQueryKey = (workspaceId: number, projectId?: number) =>
  ['devIntel', workspaceId, 'graph', projectId ?? null] as const;

export const getWorkspaceGraph = (workspaceId: number, projectId?: number) => {
  const query = projectId != null ? `?projectId=${encodeURIComponent(String(projectId))}` : '';
  return request<WorkspaceGraphResponse>(`/dev-intel/workspaces/${workspaceId}/graph${query}`);
};

export const repairProjectGraph = (projectId: number, input: GraphRepairInput = {}) =>
  request<GraphRepairResult>(`/dev-intel/projects/${projectId}/graph/repair`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const mutateProjectGraph = (projectId: number, input: GraphMutateInput) =>
  request<GraphMutateResult>(`/dev-intel/projects/${projectId}/graph/mutate`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export function useWorkspaceGraphQuery(workspaceId: number | undefined, projectId?: number) {
  return useQuery<WorkspaceGraphResponse>({
    queryKey: workspaceGraphQueryKey(workspaceId ?? 0, projectId),
    queryFn: () => getWorkspaceGraph(workspaceId!, projectId),
    enabled: workspaceId != null,
  });
}

export function useRepairGraphMutation(projectId: number | undefined) {
  const qc = useQueryClient();
  return useMutation<GraphRepairResult, Error, GraphRepairInput>({
    mutationFn: (input) => {
      if (projectId == null) {
        return Promise.reject(new Error('Select a project before repairing the graph'));
      }
      return repairProjectGraph(projectId, input);
    },
    onSuccess: (result) => {
      if (!result.dryRun) {
        void qc.invalidateQueries({ queryKey: ['devIntel'] });
      }
    },
  });
}

export function useMutateGraphMutation(projectId: number | undefined) {
  const qc = useQueryClient();
  return useMutation<GraphMutateResult, Error, GraphMutateInput>({
    mutationFn: (input) => {
      if (projectId == null) {
        return Promise.reject(new Error('Select a project before editing the graph'));
      }
      return mutateProjectGraph(projectId, input);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['devIntel'] });
    },
  });
}
