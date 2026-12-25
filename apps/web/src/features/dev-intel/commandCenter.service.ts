import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';
import {
  getAgentRoi,
  getFlow,
  getIssueBead,
  getMomentum,
  getReadyQueue,
  type LeverageWeights,
  type MetricsParams,
  type ReadyQueue,
  type ReadyQueueItem,
} from '@/lib/api/endpoints/devIntel';
import { qk } from '@/services/queryKeys';

export type EnrichedLeverageWeights = LeverageWeights & { w_proj?: number };

export type EnrichedReadyQueueItem = ReadyQueueItem & {
  projectPriority?: number;
  projectDeadlineAt?: string | null;
  rankReasons?: string[];
  parts: ReadyQueueItem['parts'] & { projectBoost?: number };
};

export type EnrichedReadyQueue = Omit<ReadyQueue, 'weights' | 'items'> & {
  weights: EnrichedLeverageWeights;
  items: EnrichedReadyQueueItem[];
};

export type ProjectMeta = {
  projectId: number;
  workspaceId: number;
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  defaultBoardView: Record<string, unknown> | null;
  latestSummary: Record<string, unknown>;
  updatedAt: string;
};

export type ProjectMetaPatch = {
  priority?: number;
  deadlineAt?: string | null;
  groupName?: string | null;
  tags?: string[];
  isPinned?: boolean;
};

export type BulkProjectMetaPatch = ProjectMetaPatch & {
  projectIds?: number[];
};

export type RepoSummaryNextTask = {
  issueId: number;
  identifier: string;
  title: string;
  projectRef: string;
  sequenceNumber: number;
  beadId: string | null;
  claimCommand: string | null;
  score: number;
  rankReasons: string[];
};

export type RepoSummary = {
  projectId: number;
  projectName: string;
  projectRef: string;
  sourceKey: string;
  generatedAt: string;
  generationMode: 'deterministic' | 'llm';
  latestWorkText: string;
  whatsNextText: string;
  commits7d: {
    count: number;
    insertions: number;
    deletions: number;
    topSubjects: string[];
  };
  recentlyClosed: {
    count: number;
    items: Array<{
      issueId: number;
      identifier: string;
      title: string;
      beadId: string | null;
      closedAt: string;
    }>;
  };
  prs: {
    openCount: number;
    mergedCount7d: number;
    items: Array<{
      number: number | null;
      title: string;
      state: string;
      url: string | null;
      sourceBranch: string | null;
      updatedAt: string;
    }>;
  };
  lastAgentRun: {
    id: number;
    status: string;
    error: string | null;
    createdAt: string;
    finishedAt: string | null;
  } | null;
  nextTasks: RepoSummaryNextTask[];
};

export type RepoSummaryWithMeta = {
  projectId: number;
  projectRef: string;
  projectName: string;
  teamId: number;
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  summary: RepoSummary;
};

export const getWorkspaceSummaries = (workspaceId: number) =>
  request<{ summaries: RepoSummaryWithMeta[] }>(
    `/dev-intel/workspaces/${workspaceId}/summaries`,
  );

export const refreshProjectSummary = (projectId: number, useLlm = false) =>
  request<RepoSummaryWithMeta>(`/dev-intel/projects/${projectId}/summary/refresh`, {
    method: 'POST',
    body: JSON.stringify({ useLlm }),
  });

export const updateProjectMeta = (projectId: number, patch: ProjectMetaPatch) =>
  request<ProjectMeta>(`/dev-intel/projects/${projectId}/meta`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const bulkUpdateProjectMeta = (projectId: number, body: BulkProjectMetaPatch) =>
  request<{ updated: ProjectMeta[] }>(`/dev-intel/projects/${projectId}/meta/bulk`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export function useReadyQueueQuery(workspaceId: number | undefined, params: MetricsParams) {
  return useQuery<EnrichedReadyQueue>({
    queryKey: qk.devIntelReady(workspaceId ?? 0, params),
    queryFn: () => getReadyQueue(workspaceId!, params) as Promise<EnrichedReadyQueue>,
    enabled: workspaceId != null,
  });
}

export function useMomentumQuery(workspaceId: number | undefined, params: MetricsParams) {
  return useQuery({
    queryKey: qk.devIntelMomentum(workspaceId ?? 0, params),
    queryFn: () => getMomentum(workspaceId!, params),
    enabled: workspaceId != null,
  });
}

export function useFlowQuery(workspaceId: number | undefined, params: MetricsParams) {
  return useQuery({
    queryKey: qk.devIntelFlow(workspaceId ?? 0, params),
    queryFn: () => getFlow(workspaceId!, params),
    enabled: workspaceId != null,
  });
}

export function useAgentRoiQuery(workspaceId: number | undefined, params: MetricsParams) {
  return useQuery({
    queryKey: qk.devIntelAgents(workspaceId ?? 0, params),
    queryFn: () => getAgentRoi(workspaceId!, params),
    enabled: workspaceId != null,
  });
}

export function useIssueBeadQuery(issueId: number | null) {
  return useQuery({
    queryKey: qk.issueBead(issueId ?? 0),
    queryFn: () => getIssueBead(issueId!),
    enabled: issueId != null,
  });
}

export function useWorkspaceSummariesQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: ['devIntel', workspaceId ?? 0, 'summaries'] as const,
    queryFn: () => getWorkspaceSummaries(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function useRefreshRepoSummaryMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, useLlm }: { projectId: number; useLlm?: boolean }) =>
      refreshProjectSummary(projectId, useLlm),
    onSuccess: () => {
      if (workspaceId != null) {
        qc.invalidateQueries({ queryKey: qk.devIntel(workspaceId) });
      }
    },
  });
}

export function useUpdateProjectMetaMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, patch }: { projectId: number; patch: ProjectMetaPatch }) =>
      updateProjectMeta(projectId, patch),
    onSuccess: () => {
      if (workspaceId != null) {
        qc.invalidateQueries({ queryKey: qk.devIntel(workspaceId) });
      }
    },
  });
}

export function useBulkUpdateProjectMetaMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, body }: { projectId: number; body: BulkProjectMetaPatch }) =>
      bulkUpdateProjectMeta(projectId, body),
    onSuccess: () => {
      if (workspaceId != null) {
        qc.invalidateQueries({ queryKey: qk.devIntel(workspaceId) });
      }
    },
  });
}
