import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  cancelWorkspaceWorkflowRun,
  createAutoIssueRule,
  deleteAutoIssueRule,
  listWorkspaceAutoIssueRules,
  listWorkspaceWorkflowRuns,
  rerunWorkspaceWorkflowRun,
  syncWorkspaceWorkflowRuns,
  updateAutoIssueRule,
} from './ci-actions';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const runParams = t.Object({
  workspaceId: t.Numeric(),
  runId: t.Numeric(),
});

const projectParams = t.Object({
  projectKey: t.String({ minLength: 1 }),
});

const ruleParams = t.Object({
  ruleId: t.Numeric(),
});

const listRunsQuery = t.Object({
  projectId: t.Optional(t.Numeric()),
  status: t.Optional(t.String()),
  branch: t.Optional(t.String()),
  repository: t.Optional(t.String()),
  limit: t.Optional(t.Numeric()),
});

const CiWorkflowRunSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Number(),
  projectKey: t.String(),
  projectRef: t.String(),
  projectName: t.String(),
  provider: t.String(),
  repository: t.String(),
  externalRunId: t.String(),
  workflowName: t.String(),
  branch: t.Nullable(t.String()),
  commitSha: t.Nullable(t.String()),
  prNumber: t.Nullable(t.Number()),
  status: t.String(),
  htmlUrl: t.Nullable(t.String()),
  errorExcerpt: t.Nullable(t.String()),
  linkedIssueId: t.Nullable(t.Number()),
  linkedIssueIdentifier: t.Nullable(t.String()),
  linkedIssueTitle: t.Nullable(t.String()),
  linkedIssueProjectRef: t.Nullable(t.String()),
  linkedIssueSequenceNumber: t.Nullable(t.Number()),
  startedAt: t.Nullable(t.String()),
  completedAt: t.Nullable(t.String()),
  updatedAt: t.String(),
});

const CiRunsListResponse = t.Object({
  runs: t.Array(CiWorkflowRunSchema),
  repositories: t.Array(t.String()),
});

const SyncRunsResponse = t.Object({
  syncedRuns: t.Number(),
  createdIssues: t.Number(),
  commentedIssues: t.Number(),
  errors: t.Array(
    t.Object({
      repositoryId: t.Number(),
      repositoryFullName: t.String(),
      provider: t.String(),
      error: t.String(),
    }),
  ),
  syncedAt: t.String(),
});

const RunActionResponse = t.Object({
  ok: t.Literal(true),
  runId: t.Number(),
  status: t.String(),
});

const CiAutoIssueRuleSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Number(),
  projectKey: t.String(),
  projectRef: t.String(),
  projectName: t.String(),
  teamId: t.Number(),
  workflowPattern: t.String(),
  branchPattern: t.String(),
  enabled: t.Boolean(),
  autoDelegateAgentId: t.Nullable(t.Number()),
  autoDelegateAgentUsername: t.Nullable(t.String()),
  priority: t.Number(),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const createRuleBody = t.Object({
  workflowPattern: t.Optional(t.String({ minLength: 1 })),
  branchPattern: t.Optional(t.String({ minLength: 1 })),
  enabled: t.Optional(t.Boolean()),
  autoDelegateAgentId: t.Optional(t.Nullable(t.Number())),
  priority: t.Optional(t.Integer({ minimum: 0, maximum: 4 })),
});

const updateRuleBody = t.Object({
  workflowPattern: t.Optional(t.String({ minLength: 1 })),
  branchPattern: t.Optional(t.String({ minLength: 1 })),
  enabled: t.Optional(t.Boolean()),
  autoDelegateAgentId: t.Optional(t.Nullable(t.Number())),
  priority: t.Optional(t.Integer({ minimum: 0, maximum: 4 })),
});

export const ciActionsRoutes = new Elysia({
  name: 'ci-actions',
  detail: { tags: ['CI Actions'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/ci-actions',
    ({ params, query, user }) =>
      listWorkspaceWorkflowRuns(params.workspaceId, requireUser(user).id, {
        projectId: query.projectId,
        status: query.status,
        branch: query.branch,
        repository: query.repository,
        limit: query.limit,
      }),
    {
      params: workspaceParams,
      query: listRunsQuery,
      response: { 200: CiRunsListResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List CI/Actions workflow runs across a workspace',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/ci-actions/sync',
    ({ params, user }) => syncWorkspaceWorkflowRuns(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: SyncRunsResponse, ...errors(400, 401, 403, 502) },
      detail: {
        summary: 'Refresh CI/Actions workflow runs from connected repositories',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/ci-actions/:runId/rerun',
    ({ params, user }) =>
      rerunWorkspaceWorkflowRun(params.workspaceId, requireUser(user), params.runId),
    {
      params: runParams,
      response: { 200: RunActionResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Re-run a CI/Actions workflow run on the remote provider',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/ci-actions/:runId/cancel',
    ({ params, user }) =>
      cancelWorkspaceWorkflowRun(params.workspaceId, requireUser(user), params.runId),
    {
      params: runParams,
      response: { 200: RunActionResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Cancel an active CI/Actions workflow run on the remote provider',
      },
    },
  )
  .get(
    '/workspaces/:workspaceId/ci-actions/rules',
    ({ params, user }) => listWorkspaceAutoIssueRules(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: t.Array(CiAutoIssueRuleSchema), ...errors(400, 401, 403) },
      detail: {
        summary: 'List CI failure auto-issue rules for projects in a workspace',
      },
    },
  )
  .post(
    '/projects/:projectKey/ci-actions/rules',
    ({ params, body, user }) => createAutoIssueRule(params.projectKey, requireUser(user), body),
    {
      params: projectParams,
      body: createRuleBody,
      response: { 200: CiAutoIssueRuleSchema, ...commonErrors },
      detail: {
        summary: 'Create a CI failure auto-issue rule for a project',
      },
    },
  )
  .patch(
    '/ci-actions/rules/:ruleId',
    ({ params, body, user }) => updateAutoIssueRule(params.ruleId, requireUser(user), body),
    {
      params: ruleParams,
      body: updateRuleBody,
      response: { 200: CiAutoIssueRuleSchema, ...commonErrors },
      detail: {
        summary: 'Update a CI failure auto-issue rule',
      },
    },
  )
  .delete(
    '/ci-actions/rules/:ruleId',
    ({ params, user }) => deleteAutoIssueRule(params.ruleId, requireUser(user)),
    {
      params: ruleParams,
      response: { 200: t.Object({ ok: t.Literal(true), id: t.Number() }), ...commonErrors },
      detail: {
        summary: 'Delete a CI failure auto-issue rule',
      },
    },
  );
