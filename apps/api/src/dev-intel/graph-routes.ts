import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import { mutateProjectGraph, repairProjectGraph, workspaceGraph } from './graph-health';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const projectParams = t.Object({
  projectId: t.Numeric(),
});

const graphQuery = t.Object({
  projectId: t.Optional(t.Numeric()),
});

const RepairActionSchema = t.Union([
  t.Object({
    type: t.Literal('remove_dep'),
    fromId: t.String(),
    toId: t.String(),
    edgeType: t.String(),
    reason: t.String(),
    category: t.Union([
      t.Literal('cycle'),
      t.Literal('stale_blocker'),
      t.Literal('parent_conflict'),
      t.Literal('redundant'),
      t.Literal('dangling'),
    ]),
  }),
  t.Object({
    type: t.Literal('add_dep'),
    fromId: t.String(),
    toId: t.String(),
    edgeType: t.String(),
    reason: t.String(),
    category: t.Union([t.Literal('parent_conflict'), t.Literal('clamped')]),
  }),
  t.Object({
    type: t.Literal('set_status'),
    beadId: t.String(),
    status: t.String(),
    reason: t.String(),
    category: t.Literal('stale_blocker'),
  }),
  t.Object({
    type: t.Literal('reparent'),
    beadId: t.String(),
    newParentId: t.Union([t.String(), t.Null()]),
    oldParentId: t.Union([t.String(), t.Null()]),
    removeLabel: t.Optional(t.String()),
    reason: t.String(),
    category: t.Union([
      t.Literal('cycle'),
      t.Literal('parent_conflict'),
      t.Literal('dangling'),
      t.Literal('clamped'),
    ]),
  }),
]);

const repairBody = t.Object({
  dryRun: t.Optional(t.Boolean()),
  fixCycles: t.Optional(t.Boolean()),
  fixStaleBlockers: t.Optional(t.Boolean()),
  fixDangling: t.Optional(t.Boolean()),
  fixParentConflicts: t.Optional(t.Boolean()),
  pruneTransitive: t.Optional(t.Boolean()),
  flattenClamped: t.Optional(t.Boolean()),
  actions: t.Optional(t.Array(RepairActionSchema)),
});

const mutateBody = t.Union([
  t.Object({
    action: t.Literal('add_edge'),
    sourceId: t.String({ minLength: 1 }),
    targetId: t.String({ minLength: 1 }),
    edgeType: t.Optional(t.String({ minLength: 1 })),
  }),
  t.Object({
    action: t.Literal('remove_edge'),
    sourceId: t.String({ minLength: 1 }),
    targetId: t.String({ minLength: 1 }),
    edgeType: t.Optional(t.String({ minLength: 1 })),
  }),
  t.Object({
    action: t.Literal('flip_edge'),
    sourceId: t.String({ minLength: 1 }),
    targetId: t.String({ minLength: 1 }),
    edgeType: t.Optional(t.String({ minLength: 1 })),
  }),
  t.Object({
    action: t.Literal('reparent'),
    nodeId: t.String({ minLength: 1 }),
    newParentId: t.Union([t.String({ minLength: 1 }), t.Null()]),
  }),
]);

export const graphRoutes = new Elysia({ name: 'dev-intel-graph', detail: { tags: ['Dev intel'] } })
  .use(authContext)
  .get(
    '/dev-intel/workspaces/:workspaceId/graph',
    async ({ params, query, user }) =>
      workspaceGraph(params.workspaceId, requireUser(user).id, query.projectId),
    {
      params: workspaceParams,
      query: graphQuery,
      response: errors(400, 401, 403),
      detail: {
        summary: 'Load the Beads dependency DAG and health report',
        description:
          'Returns graph nodes, edges, anomaly health report, and critical path for a workspace or single project.',
      },
    },
  )
  .post(
    '/dev-intel/projects/:projectId/graph/repair',
    async ({ params, body, user }) =>
      repairProjectGraph(params.projectId, requireUser(user).id, body),
    {
      params: projectParams,
      body: repairBody,
      response: commonErrors,
      detail: {
        summary: 'Preview or apply Beads DAG repairs',
        description:
          'Defaults to dry-run preview. When dryRun is false, applies safe repairs in Postgres and marks affected links pending_pull.',
      },
    },
  )
  .post(
    '/dev-intel/projects/:projectId/graph/mutate',
    async ({ params, body, user }) =>
      mutateProjectGraph(params.projectId, requireUser(user).id, body),
    {
      params: projectParams,
      body: mutateBody,
      response: commonErrors,
      detail: {
        summary: 'Mutate a single edge or parent in the Beads DAG',
        description:
          'Supports add_edge, remove_edge, flip_edge, and reparent for the interactive DAG editor. Marks affected links pending_pull.',
      },
    },
  );
