import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type BudgetPeriod = 'daily' | 'weekly' | 'monthly';
export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

export interface AgentBudget {
  id: number;
  workspaceId: number;
  projectId: number | null;
  projectName: string | null;
  agentId: number | null;
  agentName: string | null;
  name: string;
  period: BudgetPeriod;
  periodStart: string;
  limitUsdMicros: number;
  limitTokens: number | null;
  warnThresholdPct: number;
  hardStop: boolean;
  enabled: boolean;
  spendUsdMicros: number;
  spendTokens: number;
  percentUsed: number;
  usdPercentUsed: number;
  tokenPercentUsed: number | null;
  status: BudgetStatus;
  blocked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentBudgetInput {
  name: string;
  period: BudgetPeriod;
  projectId?: number | null;
  agentId?: number | null;
  limitUsdMicros: number;
  limitTokens?: number | null;
  warnThresholdPct?: number;
  hardStop?: boolean;
  enabled?: boolean;
}

export const agentBudgetsKey = (workspaceId: number) => ['agent-budgets', workspaceId] as const;

export const listAgentBudgets = (workspaceId: number) =>
  request<AgentBudget[]>(`/workspaces/${workspaceId}/agent-budgets`);

export const createAgentBudget = (workspaceId: number, input: AgentBudgetInput) =>
  request<AgentBudget>(`/workspaces/${workspaceId}/agent-budgets`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateAgentBudget = (
  workspaceId: number,
  budgetId: number,
  patch: Partial<AgentBudgetInput>,
) =>
  request<AgentBudget>(`/workspaces/${workspaceId}/agent-budgets/${budgetId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteAgentBudget = (workspaceId: number, budgetId: number) =>
  request<void>(`/workspaces/${workspaceId}/agent-budgets/${budgetId}`, {
    method: 'DELETE',
  });

export function useAgentBudgetsQuery(workspaceId: number) {
  return useQuery({
    queryKey: agentBudgetsKey(workspaceId),
    queryFn: () => listAgentBudgets(workspaceId),
  });
}

export function useCreateAgentBudgetMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AgentBudgetInput) => createAgentBudget(workspaceId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentBudgetsKey(workspaceId) }),
  });
}

export function useUpdateAgentBudgetMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ budgetId, patch }: { budgetId: number; patch: Partial<AgentBudgetInput> }) =>
      updateAgentBudget(workspaceId, budgetId, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentBudgetsKey(workspaceId) }),
  });
}

export function useDeleteAgentBudgetMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (budgetId: number) => deleteAgentBudget(workspaceId, budgetId),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentBudgetsKey(workspaceId) }),
  });
}
