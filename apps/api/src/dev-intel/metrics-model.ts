import { t } from 'elysia';
import { idListQuery } from '#shared/schemas';

export const workspaceMetricsParams = t.Object({
  workspaceId: t.Numeric(),
});

export const issueBeadParams = t.Object({
  issueId: t.Numeric(),
});

const metricsFilters = {
  projectIds: idListQuery('Comma-separated project ids to keep.'),
  typeId: t.Optional(t.Numeric()),
  executor: t.Optional(t.Union([t.Literal('human'), t.Literal('agent')])),
  days: t.Optional(t.Numeric({ minimum: 1, maximum: 365 })),
};

export const readyQueueQuery = t.Object({
  ...metricsFilters,
  wp: t.Optional(t.Numeric()),
  wu: t.Optional(t.Numeric()),
  wd: t.Optional(t.Numeric()),
  ws: t.Optional(t.Numeric()),
  w_proj: t.Optional(t.Numeric()),
});

export const metricsQuery = t.Object(metricsFilters);

const ScoreParts = t.Object({
  priority: t.Number(),
  unblocks: t.Number(),
  urgency: t.Number(),
  staleness: t.Number(),
  projectBoost: t.Optional(t.Number()),
  score: t.Number(),
});

export const ReadyQueueResponse = t.Object({
  weights: t.Object({
    wp: t.Number(),
    wu: t.Number(),
    wd: t.Number(),
    ws: t.Number(),
    w_proj: t.Optional(t.Number()),
  }),
  items: t.Array(
    t.Object({
      issueId: t.Number(),
      identifier: t.String(),
      title: t.String(),
      sequenceNumber: t.Number(),
      projectId: t.Number(),
      projectRef: t.String(),
      projectName: t.String(),
      teamId: t.Number(),
      beadId: t.Union([t.String(), t.Null()]),
      claimCommand: t.Union([t.String(), t.Null()]),
      projectPriority: t.Number(),
      projectDeadlineAt: t.Union([t.String(), t.Null()]),
      rankReasons: t.Array(t.String()),
      parts: ScoreParts,
    }),
  ),
});

export const MomentumResponse = t.Object({
  projects: t.Array(
    t.Object({
      projectId: t.Number(),
      projectRef: t.String(),
      name: t.String(),
      branch: t.Union([t.String(), t.Null()]),
      sparkline: t.Array(t.Number()),
      wip: t.Number(),
      burnup: t.Number(),
      health: t.Union([t.Literal('Active'), t.Literal('Blocked'), t.Literal('Stalled')]),
      projectPriority: t.Number(),
      projectDeadlineAt: t.Union([t.String(), t.Null()]),
      groupName: t.Union([t.String(), t.Null()]),
      tags: t.Array(t.String()),
      isPinned: t.Boolean(),
    }),
  ),
});

export const FlowResponse = t.Object({
  leadTime: t.Object({ median: t.Number(), p90: t.Number() }),
  cycleTime: t.Object({ median: t.Number(), p90: t.Number() }),
  blockers: t.Array(
    t.Object({
      issueId: t.Number(),
      identifier: t.String(),
      title: t.String(),
      projectRef: t.String(),
      sequenceNumber: t.Number(),
      downstream: t.Number(),
    }),
  ),
  weeks: t.Array(
    t.Object({
      week: t.String(),
      projects: t.Array(
        t.Object({
          projectId: t.Number(),
          name: t.String(),
          completed: t.Number(),
          commits: t.Number(),
        }),
      ),
    }),
  ),
});

export const AgentsResponse = t.Object({
  live: t.Array(
    t.Object({
      runId: t.Number(),
      agentId: t.Number(),
      agentName: t.String(),
      projectId: t.Number(),
      projectRef: t.String(),
      issueId: t.Union([t.Number(), t.Null()]),
      lastSeenAt: t.Union([t.String(), t.Null()]),
    }),
  ),
  byModel: t.Array(
    t.Object({
      model: t.String(),
      tokensIn: t.Number(),
      tokensOut: t.Number(),
      cost: t.Number(),
    }),
  ),
  byProject: t.Array(
    t.Object({
      projectId: t.Number(),
      name: t.String(),
      tokensIn: t.Number(),
      tokensOut: t.Number(),
      cost: t.Number(),
    }),
  ),
  success: t.Number(),
  failed: t.Number(),
  closedIssues: t.Number(),
  costPerClosedIssue: t.Number(),
  depthClamped: t.Number(),
});

export const BeadLookupResponse = t.Object({
  beadId: t.Union([t.String(), t.Null()]),
  status: t.Union([t.String(), t.Null()]),
  isReady: t.Boolean(),
});
