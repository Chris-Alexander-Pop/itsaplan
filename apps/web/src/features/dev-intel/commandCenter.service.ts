import { useQuery } from '@tanstack/react-query';
import {
  getAgentRoi,
  getFlow,
  getIssueBead,
  getMomentum,
  getReadyQueue,
  type MetricsParams,
} from '@/lib/api/endpoints/devIntel';
import { qk } from '@/services/queryKeys';

export function useReadyQueueQuery(workspaceId: number | undefined, params: MetricsParams) {
  return useQuery({
    queryKey: qk.devIntelReady(workspaceId ?? 0, params),
    queryFn: () => getReadyQueue(workspaceId!, params),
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
