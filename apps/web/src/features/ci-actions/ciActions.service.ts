import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type CiRunStatus = 'pending' | 'running' | 'success' | 'failed' | 'canceled' | 'skipped';

export interface CiWorkflowRun {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  provider: string;
  repository: string;
  externalRunId: string;
  workflowName: string;
  branch: string | null;
  commitSha: string | null;
  prNumber: number | null;
  status: CiRunStatus | string;
  htmlUrl: string | null;
  errorExcerpt: string | null;
  linkedIssueId: number | null;
  linkedIssueIdentifier: string | null;
  linkedIssueTitle: string | null;
  linkedIssueProjectRef: string | null;
  linkedIssueSequenceNumber: number | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface CiRunsListResponse {
  runs: CiWorkflowRun[];
  repositories: string[];
}

export interface CiActionRepoError {
  repositoryId: number;
  repositoryFullName: string;
  provider: string;
  error: string;
}

export interface SyncCiRunsResponse {
  syncedRuns: number;
  createdIssues: number;
  commentedIssues: number;
  errors: CiActionRepoError[];
  syncedAt: string;
}

export interface RunActionResponse {
  ok: true;
  runId: number;
  status: string;
}

export interface CiAutoIssueRule {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  teamId: number;
  workflowPattern: string;
  branchPattern: string;
  enabled: boolean;
  autoDelegateAgentId: number | null;
  autoDelegateAgentUsername: string | null;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAutoIssueRuleInput {
  workflowPattern?: string;
  branchPattern?: string;
  enabled?: boolean;
  autoDelegateAgentId?: number | null;
  priority?: number;
}

export interface UpdateAutoIssueRuleInput {
  workflowPattern?: string;
  branchPattern?: string;
  enabled?: boolean;
  autoDelegateAgentId?: number | null;
  priority?: number;
}

export interface CiActionsFilterParams {
  projectId?: number;
  status?: string;
  branch?: string;
  repository?: string;
  limit?: number;
}

export const ciActionsQueryKeys = {
  runs: (workspaceId: number, filters?: CiActionsFilterParams) =>
    ['ci-actions', workspaceId, 'runs', filters ?? {}] as const,
  runsRoot: (workspaceId: number) => ['ci-actions', workspaceId, 'runs'] as const,
  rules: (workspaceId: number) => ['ci-actions', workspaceId, 'rules'] as const,
};

export function listCiWorkflowRuns(workspaceId: number, filters: CiActionsFilterParams = {}) {
  const params = new URLSearchParams();
  if (filters.projectId != null) params.set('projectId', String(filters.projectId));
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.branch?.trim()) params.set('branch', filters.branch.trim());
  if (filters.repository && filters.repository !== 'all') {
    params.set('repository', filters.repository);
  }
  if (filters.limit != null) params.set('limit', String(filters.limit));
  const qs = params.toString();
  return request<CiRunsListResponse>(`/workspaces/${workspaceId}/ci-actions${qs ? `?${qs}` : ''}`);
}

export function syncCiWorkflowRuns(workspaceId: number) {
  return request<SyncCiRunsResponse>(`/workspaces/${workspaceId}/ci-actions/sync`, {
    method: 'POST',
  });
}

export function rerunCiWorkflowRun(workspaceId: number, runId: number) {
  return request<RunActionResponse>(`/workspaces/${workspaceId}/ci-actions/${runId}/rerun`, {
    method: 'POST',
  });
}

export function cancelCiWorkflowRun(workspaceId: number, runId: number) {
  return request<RunActionResponse>(`/workspaces/${workspaceId}/ci-actions/${runId}/cancel`, {
    method: 'POST',
  });
}

export function listCiAutoIssueRules(workspaceId: number) {
  return request<CiAutoIssueRule[]>(`/workspaces/${workspaceId}/ci-actions/rules`);
}

export function createCiAutoIssueRule(projectKey: string, input: CreateAutoIssueRuleInput) {
  return request<CiAutoIssueRule>(
    `/projects/${encodeURIComponent(projectKey)}/ci-actions/rules`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function updateCiAutoIssueRule(ruleId: number, patch: UpdateAutoIssueRuleInput) {
  return request<CiAutoIssueRule>(`/ci-actions/rules/${ruleId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteCiAutoIssueRule(ruleId: number) {
  return request<{ ok: true; id: number }>(`/ci-actions/rules/${ruleId}`, {
    method: 'DELETE',
  });
}

export function useCiActionsQuery(
  workspaceId: number | undefined,
  filters: CiActionsFilterParams = {},
) {
  return useQuery({
    queryKey: ciActionsQueryKeys.runs(workspaceId ?? 0, filters),
    queryFn: () => listCiWorkflowRuns(workspaceId!, filters),
    enabled: workspaceId != null,
    staleTime: 20_000,
  });
}

export function useSyncCiActionsMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return syncCiWorkflowRuns(workspaceId);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.runsRoot(workspaceId) });
    },
  });
}

export function useRerunWorkflowMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: number) => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return rerunCiWorkflowRun(workspaceId, runId);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.runsRoot(workspaceId) });
    },
  });
}

export function useCancelWorkflowMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: number) => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return cancelCiWorkflowRun(workspaceId, runId);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.runsRoot(workspaceId) });
    },
  });
}

export function useCiAutoIssueRulesQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: ciActionsQueryKeys.rules(workspaceId ?? 0),
    queryFn: () => listCiAutoIssueRules(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function useCreateAutoIssueRuleMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectKey,
      input,
    }: {
      projectKey: string;
      input: CreateAutoIssueRuleInput;
    }) => createCiAutoIssueRule(projectKey, input),
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.rules(workspaceId) });
    },
  });
}

export function useUpdateAutoIssueRuleMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ruleId, patch }: { ruleId: number; patch: UpdateAutoIssueRuleInput }) =>
      updateCiAutoIssueRule(ruleId, patch),
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.rules(workspaceId) });
    },
  });
}

export function useDeleteAutoIssueRuleMutation(workspaceId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: number) => deleteCiAutoIssueRule(ruleId),
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: ciActionsQueryKeys.rules(workspaceId) });
    },
  });
}
