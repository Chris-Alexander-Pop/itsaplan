import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { guards } from '#shared/guards';
import { noContent } from '#shared/http';
import { HttpError } from '#shared/lib';
import { commonErrors } from '#shared/responses';
import { workspaceParams } from '#modules/workspaces/model';
import {
  BUDGET_PERIODS,
  createAgentBudget,
  deleteAgentBudget,
  listAgentBudgets,
  updateAgentBudget,
} from './service';

const budgetParams = t.Object({
  workspaceId: t.Numeric(),
  budgetId: t.Numeric(),
});

const budgetPeriodSchema = t.UnionEnum([...BUDGET_PERIODS], { default: undefined });

const AgentBudgetResponse = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Nullable(t.Number()),
  projectName: t.Nullable(t.String()),
  agentId: t.Nullable(t.Number()),
  agentName: t.Nullable(t.String()),
  name: t.String(),
  period: t.UnionEnum([...BUDGET_PERIODS]),
  periodStart: t.String(),
  limitUsdMicros: t.Number(),
  limitTokens: t.Nullable(t.Number()),
  warnThresholdPct: t.Number(),
  hardStop: t.Boolean(),
  enabled: t.Boolean(),
  spendUsdMicros: t.Number(),
  spendTokens: t.Number(),
  percentUsed: t.Number(),
  usdPercentUsed: t.Number(),
  tokenPercentUsed: t.Nullable(t.Number()),
  status: t.Union([t.Literal('ok'), t.Literal('warning'), t.Literal('exceeded')]),
  blocked: t.Boolean(),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const createBudgetBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 120 }),
  period: t.Optional(budgetPeriodSchema),
  projectId: t.Optional(t.Nullable(t.Number())),
  agentId: t.Optional(t.Nullable(t.Number())),
  limitUsdMicros: t.Number({ minimum: 0 }),
  limitTokens: t.Optional(t.Nullable(t.Number({ minimum: 0 }))),
  warnThresholdPct: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
  hardStop: t.Optional(t.Boolean()),
  enabled: t.Optional(t.Boolean()),
});

const updateBudgetBody = t.Partial(createBudgetBody);

export const agentBudgetRoutes = new Elysia({
  name: 'agent-budgets',
  detail: { tags: ['Agent Budgets'] },
})
  .use(authContext)
  .use(guards)

  .get(
    '/workspaces/:workspaceId/agent-budgets',
    ({ standing }) => listAgentBudgets(standing.workspaceId),
    {
      workspaceManager: true,
      params: workspaceParams,
      response: { 200: t.Array(AgentBudgetResponse), ...commonErrors },
      detail: {
        summary: 'List workspace agent budgets',
        description:
          'List agent budgets for a workspace with live computed spend, percent used, and status.',
      },
    },
  )

  .post(
    '/workspaces/:workspaceId/agent-budgets',
    async ({ standing, body, set }) => {
      set.status = 201;
      return createAgentBudget(standing.workspaceId, body);
    },
    {
      workspaceManager: true,
      params: workspaceParams,
      body: createBudgetBody,
      response: { 201: AgentBudgetResponse, ...commonErrors },
      detail: {
        summary: 'Create an agent budget',
        description: 'Create a daily, weekly, or monthly spend/token cap for a workspace, project, or agent.',
      },
    },
  )

  .patch(
    '/workspaces/:workspaceId/agent-budgets/:budgetId',
    async ({ standing, params, body }) => {
      const updated = await updateAgentBudget(standing.workspaceId, params.budgetId, body);
      if (!updated) throw new HttpError(404, 'Budget not found');
      return updated;
    },
    {
      workspaceManager: true,
      params: budgetParams,
      body: updateBudgetBody,
      response: { 200: AgentBudgetResponse, ...commonErrors },
      detail: {
        summary: 'Update an agent budget',
        description: 'Update an existing workspace agent budget.',
      },
    },
  )

  .delete(
    '/workspaces/:workspaceId/agent-budgets/:budgetId',
    async ({ standing, params }) => {
      const ok = await deleteAgentBudget(standing.workspaceId, params.budgetId);
      if (!ok) throw new HttpError(404, 'Budget not found');
      return noContent();
    },
    {
      workspaceManager: true,
      params: budgetParams,
      response: { 204: t.Void(), ...commonErrors },
      detail: {
        summary: 'Delete an agent budget',
        description: 'Delete a workspace agent budget.',
      },
    },
  );
