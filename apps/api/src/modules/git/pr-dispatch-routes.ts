import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import { executionModeSchema } from '#modules/agents/runner/model';
import {
  dispatchPrFix,
  dispatchPrReview,
  listWorkspaceDispatchAgents,
} from './pr-dispatch';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const pullRequestParams = t.Object({
  workspaceId: t.Numeric(),
  repositoryId: t.Numeric(),
  prNumber: t.Numeric(),
});

const dispatchBodySchema = t.Object({
  agentId: t.Integer({ minimum: 1 }),
  model: t.Optional(t.Nullable(t.String({ maxLength: 200 }))),
  executionMode: t.Optional(executionModeSchema),
  harness: t.Optional(t.Nullable(t.String({ maxLength: 100 }))),
  extraInstructions: t.Optional(t.Nullable(t.String({ maxLength: 4_000 }))),
});

const DispatchAgentOptionSchema = t.Object({
  id: t.Number(),
  teamId: t.Number(),
  teamName: t.String(),
  username: t.String(),
  name: t.String(),
  kind: t.Union([t.Literal('external'), t.Literal('internal')]),
  model: t.Nullable(t.String()),
  harnessModels: t.Array(t.String()),
  executionMode: executionModeSchema,
  harness: t.Nullable(t.String()),
  runnerState: t.Nullable(
    t.Union([
      t.Literal('push'),
      t.Literal('online'),
      t.Literal('offline'),
      t.Literal('never'),
    ]),
  ),
});

const DispatchAgentsResponse = t.Object({
  agents: t.Array(DispatchAgentOptionSchema),
});

const DispatchPrResponse = t.Object({
  runId: t.Number(),
  agentId: t.Number(),
  projectId: t.Number(),
  projectRef: t.String(),
  mode: t.Union([t.Literal('review'), t.Literal('fix')]),
  executionMode: executionModeSchema,
  harness: t.Nullable(t.String()),
  prNumber: t.Number(),
});

export const prDispatchRoutes = new Elysia({
  name: 'pull-request-dispatch',
  detail: { tags: ['Pull Requests'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/pull-requests/dispatch-agents',
    async ({ params, user }) => ({
      agents: await listWorkspaceDispatchAgents(params.workspaceId, requireUser(user).id),
    }),
    {
      params: workspaceParams,
      response: { 200: DispatchAgentsResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List workspace agents available for PR review and fix dispatch',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/pull-requests/:repositoryId/:prNumber/dispatch-review',
    ({ params, body, user }) =>
      dispatchPrReview(
        params.workspaceId,
        params.repositoryId,
        params.prNumber,
        requireUser(user),
        body,
      ),
    {
      params: pullRequestParams,
      body: dispatchBodySchema,
      response: { 200: DispatchPrResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Dispatch an agent run to review a pull request',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/pull-requests/:repositoryId/:prNumber/dispatch-fix',
    ({ params, body, user }) =>
      dispatchPrFix(
        params.workspaceId,
        params.repositoryId,
        params.prNumber,
        requireUser(user),
        body,
      ),
    {
      params: pullRequestParams,
      body: dispatchBodySchema,
      response: { 200: DispatchPrResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Dispatch an agent run to fix failing CI checks and review feedback on a PR',
      },
    },
  );
