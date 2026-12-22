import { Elysia } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { accessErrors, errors } from '#shared/responses';
import { idList } from '#shared/schemas';
import {
  AgentsResponse,
  BeadLookupResponse,
  FlowResponse,
  MomentumResponse,
  ReadyQueueResponse,
  issueBeadParams,
  metricsQuery,
  readyQueueQuery,
  workspaceMetricsParams,
} from './metrics-model';
import { agents, flow, lookupBead, momentum, readyQueue, type MetricsFilters } from './metrics';

function filtersOf(query: {
  projectIds?: string;
  typeId?: number;
  executor?: 'human' | 'agent';
  days?: number;
  wp?: number;
  wu?: number;
  wd?: number;
  ws?: number;
}): MetricsFilters {
  return {
    projectIds: idList(query.projectIds),
    typeId: query.typeId,
    executor: query.executor,
    days: query.days,
    weights: { wp: query.wp, wu: query.wu, wd: query.wd, ws: query.ws },
  };
}

export const metricsRoutes = new Elysia({ name: 'dev-intel-metrics', detail: { tags: ['Dev intel'] } })
  .use(authContext)
  .get(
    '/dev-intel/workspaces/:workspaceId/ready-queue',
    async ({ params, query, user }) =>
      readyQueue(params.workspaceId, requireUser(user).id, filtersOf(query)),
    {
      params: workspaceMetricsParams,
      query: readyQueueQuery,
      response: { 200: ReadyQueueResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List the workspace ready queue',
        description:
          'Rank unblocked work across readable projects by Leverage Score, including native issues and linked beads.',
      },
    },
  )
  .get(
    '/dev-intel/workspaces/:workspaceId/momentum',
    async ({ params, query, user }) =>
      momentum(params.workspaceId, requireUser(user).id, filtersOf(query)),
    {
      params: workspaceMetricsParams,
      query: metricsQuery,
      response: { 200: MomentumResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'Read the project momentum matrix',
        description:
          'One row per readable project: branch, 14-day shipping sparkline, WIP, burnup, and health.',
      },
    },
  )
  .get(
    '/dev-intel/workspaces/:workspaceId/flow',
    async ({ params, query, user }) => flow(params.workspaceId, requireUser(user).id, filtersOf(query)),
    {
      params: workspaceMetricsParams,
      query: metricsQuery,
      response: { 200: FlowResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'Read flow and bottleneck analytics',
        description:
          'Lead time, cycle time, the top blockers, and weekly completed issues plus commits.',
      },
    },
  )
  .get(
    '/dev-intel/workspaces/:workspaceId/agents',
    async ({ params, query, user }) =>
      agents(params.workspaceId, requireUser(user).id, filtersOf(query)),
    {
      params: workspaceMetricsParams,
      query: metricsQuery,
      response: { 200: AgentsResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'Read agent telemetry and ROI',
        description:
          'Live sessions, token and cost spend, success versus failure, and cost per closed issue.',
      },
    },
  )
  .get(
    '/dev-intel/issues/:issueId/bead',
    async ({ params, user }) => lookupBead(params.issueId, requireUser(user).id),
    {
      params: issueBeadParams,
      response: { 200: BeadLookupResponse, ...accessErrors },
      detail: {
        summary: 'Look up the bead linked to an issue',
        description: 'Return the bead id, status, and ready flag, or empty fields when the issue has no link.',
      },
    },
  );
