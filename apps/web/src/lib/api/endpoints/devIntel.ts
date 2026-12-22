import { request } from '@/lib/api/core/client';

export type LeverageWeights = { wp: number; wu: number; wd: number; ws: number };

export type ScoreParts = {
  priority: number;
  unblocks: number;
  urgency: number;
  staleness: number;
  score: number;
};

export type ReadyQueueItem = {
  issueId: number;
  identifier: string;
  title: string;
  sequenceNumber: number;
  projectId: number;
  projectRef: string;
  projectName: string;
  teamId: number;
  beadId: string | null;
  claimCommand: string | null;
  parts: ScoreParts;
};

export type ReadyQueue = { weights: LeverageWeights; items: ReadyQueueItem[] };

export type MomentumProject = {
  projectId: number;
  projectRef: string;
  name: string;
  branch: string | null;
  sparkline: number[];
  wip: number;
  burnup: number;
  health: 'Active' | 'Blocked' | 'Stalled';
};

export type FlowMetrics = {
  leadTime: { median: number; p90: number };
  cycleTime: { median: number; p90: number };
  blockers: {
    issueId: number;
    identifier: string;
    title: string;
    projectRef: string;
    sequenceNumber: number;
    downstream: number;
  }[];
  weeks: {
    week: string;
    projects: { projectId: number; name: string; completed: number; commits: number }[];
  }[];
};

export type AgentRoi = {
  live: {
    runId: number;
    agentId: number;
    agentName: string;
    projectId: number;
    projectRef: string;
    issueId: number | null;
    lastSeenAt: string | null;
  }[];
  byModel: { model: string; tokensIn: number; tokensOut: number; cost: number }[];
  byProject: { projectId: number; name: string; tokensIn: number; tokensOut: number; cost: number }[];
  success: number;
  failed: number;
  closedIssues: number;
  costPerClosedIssue: number;
  depthClamped: number;
};

export type BeadLookup = {
  beadId: string | null;
  status: string | null;
  isReady: boolean;
};

export type MetricsParams = {
  projectIds?: number[];
  typeId?: number;
  executor?: 'human' | 'agent';
  days?: number;
  weights?: Partial<LeverageWeights>;
};

function queryOf(params: MetricsParams = {}): string {
  const search = new URLSearchParams();
  if (params.projectIds?.length) search.set('projectIds', params.projectIds.join(','));
  if (params.typeId != null) search.set('typeId', String(params.typeId));
  if (params.executor) search.set('executor', params.executor);
  if (params.days != null) search.set('days', String(params.days));
  if (params.weights?.wp != null) search.set('wp', String(params.weights.wp));
  if (params.weights?.wu != null) search.set('wu', String(params.weights.wu));
  if (params.weights?.wd != null) search.set('wd', String(params.weights.wd));
  if (params.weights?.ws != null) search.set('ws', String(params.weights.ws));
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export const getReadyQueue = (workspaceId: number, params?: MetricsParams) =>
  request<ReadyQueue>(`/dev-intel/workspaces/${workspaceId}/ready-queue${queryOf(params)}`);

export const getMomentum = (workspaceId: number, params?: MetricsParams) =>
  request<{ projects: MomentumProject[] }>(
    `/dev-intel/workspaces/${workspaceId}/momentum${queryOf(params)}`,
  );

export const getFlow = (workspaceId: number, params?: MetricsParams) =>
  request<FlowMetrics>(`/dev-intel/workspaces/${workspaceId}/flow${queryOf(params)}`);

export const getAgentRoi = (workspaceId: number, params?: MetricsParams) =>
  request<AgentRoi>(`/dev-intel/workspaces/${workspaceId}/agents${queryOf(params)}`);

export const getIssueBead = (issueId: number) =>
  request<BeadLookup>(`/dev-intel/issues/${issueId}/bead`);
