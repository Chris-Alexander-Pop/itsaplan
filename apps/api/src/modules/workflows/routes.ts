import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { noContent } from '#shared/http';
import { commonErrors, errors } from '#shared/responses';
import {
  createWorkflow,
  deleteWorkflow,
  listWorkflowRuns,
  listWorkflows,
  testWorkflow,
  updateWorkflow,
} from './service';

const workspaceParams = t.Object({ workspaceId: t.Numeric() });
const workflowParams = t.Object({ workspaceId: t.Numeric(), workflowId: t.Numeric() });

const TriggerTypeSchema = t.Union([
  t.Literal('issue.created'),
  t.Literal('issue.updated'),
  t.Literal('issue.status_changed'),
  t.Literal('pr.merged'),
  t.Literal('ci.failed'),
]);

const WorkflowSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Nullable(t.Number()),
  name: t.String(),
  description: t.String(),
  triggerType: t.String(),
  conditions: t.Array(t.Record(t.String(), t.Unknown())),
  actions: t.Array(t.Record(t.String(), t.Unknown())),
  enabled: t.Boolean(),
  createdBy: t.Nullable(t.String()),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const WorkflowRunSchema = t.Object({
  id: t.Number(),
  workflowId: t.Number(),
  workspaceId: t.Number(),
  status: t.String(),
  triggerEvent: t.Record(t.String(), t.Unknown()),
  result: t.Record(t.String(), t.Unknown()),
  error: t.Nullable(t.String()),
  startedAt: t.String(),
  completedAt: t.Nullable(t.String()),
});

const createWorkflowBody = t.Object({
  projectId: t.Optional(t.Nullable(t.Integer())),
  name: t.String({ minLength: 1, maxLength: 160 }),
  description: t.Optional(t.String({ maxLength: 2000 })),
  triggerType: TriggerTypeSchema,
  conditions: t.Optional(t.Array(t.Record(t.String(), t.Unknown()))),
  actions: t.Optional(t.Array(t.Record(t.String(), t.Unknown()))),
  enabled: t.Optional(t.Boolean()),
});

const updateWorkflowBody = t.Partial(createWorkflowBody);

const testWorkflowBody = t.Optional(
  t.Object({
    event: t.Optional(
      t.Object({
        type: t.String({ minLength: 1 }),
        payload: t.Optional(t.Record(t.String(), t.Unknown())),
      }),
    ),
  }),
);

export const workflowRoutes = new Elysia({ name: 'workflows', detail: { tags: ['Workflows'] } })
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/workflows',
    async ({ params, user }) => listWorkflows(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: t.Array(WorkflowSchema), ...errors(400, 401, 403) },
      detail: { summary: 'List workflows in a workspace' },
    },
  )
  .post(
    '/workspaces/:workspaceId/workflows',
    async ({ params, body, user, set }) => {
      set.status = 201;
      return createWorkflow(params.workspaceId, requireUser(user).id, body);
    },
    {
      params: workspaceParams,
      body: createWorkflowBody,
      response: { 201: WorkflowSchema, ...commonErrors },
      detail: { summary: 'Create a workflow rule' },
    },
  )
  .patch(
    '/workspaces/:workspaceId/workflows/:workflowId',
    async ({ params, body, user }) =>
      updateWorkflow(params.workspaceId, params.workflowId, requireUser(user).id, body),
    {
      params: workflowParams,
      body: updateWorkflowBody,
      response: { 200: WorkflowSchema, ...commonErrors },
      detail: { summary: 'Update a workflow rule' },
    },
  )
  .delete(
    '/workspaces/:workspaceId/workflows/:workflowId',
    async ({ params, user }) => {
      await deleteWorkflow(params.workspaceId, params.workflowId, requireUser(user).id);
      return noContent();
    },
    {
      params: workflowParams,
      response: { 204: t.Void(), ...commonErrors },
      detail: { summary: 'Delete a workflow rule' },
    },
  )
  .post(
    '/workspaces/:workspaceId/workflows/:workflowId/test',
    async ({ params, body, user }) =>
      testWorkflow(params.workspaceId, params.workflowId, requireUser(user).id, body?.event),
    {
      params: workflowParams,
      body: testWorkflowBody,
      response: {
        200: t.Object({
          evaluation: t.Object({
            workflowId: t.Nullable(t.Number()),
            workflowName: t.String(),
            triggerType: t.String(),
            eventType: t.String(),
            matched: t.Boolean(),
            skippedReason: t.Nullable(t.String()),
            conditionResults: t.Array(
              t.Object({
                field: t.String(),
                operator: t.String(),
                expected: t.Unknown(),
                actual: t.Unknown(),
                passed: t.Boolean(),
              }),
            ),
            plannedActions: t.Array(
              t.Object({
                type: t.String(),
                config: t.Record(t.String(), t.Unknown()),
                summary: t.String(),
              }),
            ),
          }),
          run: WorkflowRunSchema,
        }),
        ...commonErrors,
      },
      detail: { summary: 'Dry-run a workflow rule against a sample event and log the run' },
    },
  )
  .get(
    '/workspaces/:workspaceId/workflows/:workflowId/runs',
    async ({ params, query, user }) =>
      listWorkflowRuns(
        params.workspaceId,
        params.workflowId,
        requireUser(user).id,
        query.limit ? Number(query.limit) : undefined,
      ),
    {
      params: workflowParams,
      query: t.Object({ limit: t.Optional(t.Numeric()) }),
      response: { 200: t.Array(WorkflowRunSchema), ...commonErrors },
      detail: { summary: 'List execution history runs for a workflow' },
    },
  );
