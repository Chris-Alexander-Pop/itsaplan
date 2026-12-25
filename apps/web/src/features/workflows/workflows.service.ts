import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type WorkflowTriggerType =
  | 'issue.created'
  | 'issue.updated'
  | 'issue.status_changed'
  | 'pr.merged'
  | 'ci.failed';

export type WorkflowConditionOperator = 'equals' | 'not_equals' | 'contains' | 'in';

export type WorkflowActionType =
  | 'move_column'
  | 'set_priority'
  | 'add_label'
  | 'delegate_agent'
  | 'webhook';

export interface WorkflowCondition {
  field: string;
  operator: WorkflowConditionOperator;
  value: unknown;
}

export interface WorkflowAction {
  type: WorkflowActionType;
  config?: Record<string, unknown>;
}

export interface Workflow {
  id: number;
  workspaceId: number;
  projectId: number | null;
  name: string;
  description: string;
  triggerType: WorkflowTriggerType | string;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRun {
  id: number;
  workflowId: number;
  workspaceId: number;
  status: string;
  triggerEvent: Record<string, unknown>;
  result: Record<string, unknown>;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface WorkflowEvaluationResult {
  workflowId: number | null;
  workflowName: string;
  triggerType: string;
  eventType: string;
  matched: boolean;
  skippedReason: string | null;
  conditionResults: Array<{
    field: string;
    operator: string;
    expected: unknown;
    actual: unknown;
    passed: boolean;
  }>;
  plannedActions: Array<{
    type: string;
    config: Record<string, unknown>;
    summary: string;
  }>;
}

export interface UpsertWorkflowInput {
  projectId?: number | null;
  name: string;
  description?: string;
  triggerType: WorkflowTriggerType;
  conditions?: Array<Record<string, unknown>>;
  actions?: Array<Record<string, unknown>>;
  enabled?: boolean;
}

export const workflowQueryKeys = {
  all: (workspaceId: number) => ['workflows', workspaceId] as const,
  runs: (workspaceId: number, workflowId: number) =>
    ['workflows', workspaceId, workflowId, 'runs'] as const,
};

export function listWorkflows(workspaceId: number) {
  return request<Workflow[]>(`/workspaces/${workspaceId}/workflows`);
}

export function createWorkflow(workspaceId: number, input: UpsertWorkflowInput) {
  return request<Workflow>(`/workspaces/${workspaceId}/workflows`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateWorkflow(
  workspaceId: number,
  workflowId: number,
  patch: Partial<UpsertWorkflowInput>,
) {
  return request<Workflow>(`/workspaces/${workspaceId}/workflows/${workflowId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteWorkflow(workspaceId: number, workflowId: number) {
  return request<void>(`/workspaces/${workspaceId}/workflows/${workflowId}`, {
    method: 'DELETE',
  });
}

export function testWorkflow(
  workspaceId: number,
  workflowId: number,
  event?: { type: string; payload?: Record<string, unknown> },
) {
  return request<{ evaluation: WorkflowEvaluationResult; run: WorkflowRun }>(
    `/workspaces/${workspaceId}/workflows/${workflowId}/test`,
    {
      method: 'POST',
      body: JSON.stringify(event ? { event } : {}),
    },
  );
}

export function listWorkflowRuns(workspaceId: number, workflowId: number, limit = 50) {
  return request<WorkflowRun[]>(
    `/workspaces/${workspaceId}/workflows/${workflowId}/runs?limit=${limit}`,
  );
}

export function useWorkflowsQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: workflowQueryKeys.all(workspaceId ?? 0),
    queryFn: () => listWorkflows(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function useWorkflowRunsQuery(
  workspaceId: number | undefined,
  workflowId: number | null,
) {
  return useQuery({
    queryKey: workflowQueryKeys.runs(workspaceId ?? 0, workflowId ?? 0),
    queryFn: () => listWorkflowRuns(workspaceId!, workflowId!),
    enabled: workspaceId != null && workflowId != null,
  });
}

export function useCreateWorkflowMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertWorkflowInput) => createWorkflow(workspaceId!, input),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: workflowQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useUpdateWorkflowMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ workflowId, patch }: { workflowId: number; patch: Partial<UpsertWorkflowInput> }) =>
      updateWorkflow(workspaceId!, workflowId, patch),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: workflowQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useDeleteWorkflowMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workflowId: number) => deleteWorkflow(workspaceId!, workflowId),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: workflowQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useTestWorkflowMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      workflowId,
      event,
    }: {
      workflowId: number;
      event?: { type: string; payload?: Record<string, unknown> };
    }) => testWorkflow(workspaceId!, workflowId, event),
    onSuccess: (_data, vars) => {
      if (workspaceId != null) {
        void qc.invalidateQueries({
          queryKey: workflowQueryKeys.runs(workspaceId, vars.workflowId),
        });
      }
    },
  });
}
