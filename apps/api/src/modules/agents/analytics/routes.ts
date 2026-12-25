import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { guards } from '#shared/guards';
import { commonErrors } from '#shared/responses';
import { workspaceParams } from '#modules/workspaces/model';
import { getAgentAnalyticsBreakdown } from './service';

const breakdownQuery = t.Object({
  days: t.Optional(t.Numeric({ minimum: 1, maximum: 365 })),
});

const BreakdownResponse = t.Object({
  from: t.String(),
  to: t.String(),
  days: t.Number(),
  summary: t.Object({
    totalRuns: t.Number(),
    succeededRuns: t.Number(),
    failedRuns: t.Number(),
    successRate: t.Nullable(t.Number()),
    failureRate: t.Nullable(t.Number()),
    p50DurationMs: t.Nullable(t.Number()),
    p90DurationMs: t.Nullable(t.Number()),
    avgDurationMs: t.Nullable(t.Number()),
    totalInputTokens: t.Number(),
    totalOutputTokens: t.Number(),
    totalCostUsd: t.Nullable(t.Number()),
  }),
  byModel: t.Array(
    t.Object({
      provider: t.String(),
      model: t.String(),
      calls: t.Number(),
      inputTokens: t.Number(),
      outputTokens: t.Number(),
      costUsd: t.Nullable(t.Number()),
      sharePct: t.Number(),
    }),
  ),
  byProject: t.Array(
    t.Object({
      projectId: t.Number(),
      name: t.String(),
      runs: t.Number(),
      succeededRuns: t.Number(),
      failedRuns: t.Number(),
      successRate: t.Nullable(t.Number()),
      p50DurationMs: t.Nullable(t.Number()),
      p90DurationMs: t.Nullable(t.Number()),
      inputTokens: t.Number(),
      outputTokens: t.Number(),
      costUsd: t.Nullable(t.Number()),
    }),
  ),
  byAgent: t.Array(
    t.Object({
      agentId: t.Number(),
      name: t.String(),
      runs: t.Number(),
      succeededRuns: t.Number(),
      failedRuns: t.Number(),
      successRate: t.Nullable(t.Number()),
      p50DurationMs: t.Nullable(t.Number()),
      p90DurationMs: t.Nullable(t.Number()),
      inputTokens: t.Number(),
      outputTokens: t.Number(),
      costUsd: t.Nullable(t.Number()),
    }),
  ),
});

export const agentAnalyticsExtraRoutes = new Elysia({
  name: 'agent-analytics-extras',
  detail: { tags: ['Agent Analytics'] },
})
  .use(authContext)
  .use(guards)

  .get(
    '/workspaces/:workspaceId/agent-analytics/breakdown',
    ({ standing, query }) => getAgentAnalyticsBreakdown(standing.workspaceId, query.days ?? 30),
    {
      workspaceManager: true,
      params: workspaceParams,
      query: breakdownQuery,
      response: { 200: BreakdownResponse, ...commonErrors },
      detail: {
        summary: 'Read detailed agent analytics breakdown',
        description:
          'Returns spend and token breakdown by model, project, and agent, plus p50/p90 duration and success/failure rates.',
      },
    },
  );
