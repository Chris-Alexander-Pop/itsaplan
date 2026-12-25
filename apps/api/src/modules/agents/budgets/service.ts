import { db, aiAgent, project, team } from '@repo/db';
import { agentBudgets } from '@repo/db/dev-intel';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { HttpError, iso, num } from '#shared/lib';
import { ownPrices, workspaceScope } from '../core/runtime/analytics';
import { estimateCost } from '../core/runtime/model-pricing';

export const BUDGET_PERIODS = ['daily', 'weekly', 'monthly'] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

export interface BudgetEvaluation {
  spendUsdMicros: number;
  spendTokens: number;
  percentUsed: number;
  usdPercentUsed: number;
  tokenPercentUsed: number | null;
  status: BudgetStatus;
  blocked: boolean;
}

export interface AgentBudgetRow {
  id: number;
  workspaceId: number;
  projectId: number | null;
  projectName: string | null;
  agentId: number | null;
  agentName: string | null;
  name: string;
  period: BudgetPeriod;
  periodStart: string;
  limitUsdMicros: number;
  limitTokens: number | null;
  warnThresholdPct: number;
  hardStop: boolean;
  enabled: boolean;
  spendUsdMicros: number;
  spendTokens: number;
  percentUsed: number;
  usdPercentUsed: number;
  tokenPercentUsed: number | null;
  status: BudgetStatus;
  blocked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAgentBudgetInput {
  name: string;
  period?: BudgetPeriod;
  projectId?: number | null;
  agentId?: number | null;
  limitUsdMicros: number;
  limitTokens?: number | null;
  warnThresholdPct?: number;
  hardStop?: boolean;
  enabled?: boolean;
}

export interface UpdateAgentBudgetInput {
  name?: string;
  period?: BudgetPeriod;
  projectId?: number | null;
  agentId?: number | null;
  limitUsdMicros?: number;
  limitTokens?: number | null;
  warnThresholdPct?: number;
  hardStop?: boolean;
  enabled?: boolean;
}

export interface BudgetCheckViolation {
  budgetId: number;
  name: string;
  period: BudgetPeriod;
  limitUsdMicros: number;
  spendUsdMicros: number;
  limitTokens: number | null;
  spendTokens: number;
  percentUsed: number;
  reason: string;
}

export interface BudgetCheckResult {
  allowed: boolean;
  violatedBudgets: BudgetCheckViolation[];
}

export function isBudgetPeriod(value: string): value is BudgetPeriod {
  return (BUDGET_PERIODS as readonly string[]).includes(value);
}

// Start of the current UTC budget window (daily: 00:00Z, weekly: Monday 00:00Z,
// monthly: 1st of month 00:00Z).
export function periodStart(period: BudgetPeriod, now: Date = new Date()): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  if (period === 'daily') {
    return new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
  }
  if (period === 'weekly') {
    // getUTCDay(): 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
    const daysSinceMonday = (now.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(year, month, day - daysSinceMonday, 0, 0, 0, 0));
  }
  return new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
}

// Evaluates current period spend against a budget's limits and warning threshold.
export function evaluateBudgetStatus(params: {
  spendUsdMicros: number;
  spendTokens: number;
  limitUsdMicros: number;
  limitTokens: number | null;
  warnThresholdPct: number;
  hardStop: boolean;
}): BudgetEvaluation {
  const spendUsdMicros = Math.max(0, Math.round(params.spendUsdMicros));
  const spendTokens = Math.max(0, Math.round(params.spendTokens));

  const usdPercentUsed =
    params.limitUsdMicros > 0
      ? Math.round((spendUsdMicros / params.limitUsdMicros) * 1000) / 10
      : spendUsdMicros > 0
        ? 100
        : 0;

  const tokenPercentUsed =
    params.limitTokens != null && params.limitTokens > 0
      ? Math.round((spendTokens / params.limitTokens) * 1000) / 10
      : params.limitTokens === 0 && spendTokens > 0
        ? 100
        : null;

  const percentUsed =
    tokenPercentUsed == null ? usdPercentUsed : Math.max(usdPercentUsed, tokenPercentUsed);

  const usdExceeded =
    params.limitUsdMicros > 0 ? spendUsdMicros >= params.limitUsdMicros : spendUsdMicros > 0;
  const tokensExceeded =
    params.limitTokens != null
      ? params.limitTokens > 0
        ? spendTokens >= params.limitTokens
        : spendTokens > 0
      : false;

  let status: BudgetStatus = 'ok';
  if (usdExceeded || tokensExceeded || percentUsed >= 100) {
    status = 'exceeded';
  } else if (percentUsed >= params.warnThresholdPct) {
    status = 'warning';
  }

  return {
    spendUsdMicros,
    spendTokens,
    percentUsed,
    usdPercentUsed,
    tokenPercentUsed,
    status,
    blocked: params.hardStop && status === 'exceeded',
  };
}

// Determines whether a budget applies to a specific (projectId, agentId) target.
export function budgetMatchesScope(
  budget: { projectId: number | null; agentId: number | null },
  projectId: number | null,
  agentId: number | null,
): boolean {
  if (budget.projectId != null && budget.projectId !== projectId) return false;
  if (budget.agentId != null && budget.agentId !== agentId) return false;
  return true;
}

const sqlIds = (list: number[]) =>
  sql.join(
    list.map((id) => sql`${id}`),
    sql`, `,
  );

type TraceSpendRow = {
  provider: string | null;
  model: string | null;
  calls: number;
  input_tokens: unknown;
  output_tokens: unknown;
  cache_read: unknown;
  cache_write: unknown;
};

type TokenRow = {
  tokens: unknown;
  cost_micros: unknown;
};

// Computes period spend in USD micros and tokens from agent traces (authoritative model
// cost), untraced agent_run rows (token fallback), and dev_intel.repo_telemetry_events.
export async function computePeriodSpend(
  workspaceId: number,
  projectId: number | null,
  agentId: number | null,
  since: Date,
  cached?: {
    teamIds: number[];
    own: Awaited<ReturnType<typeof ownPrices>>;
  },
): Promise<{ spendUsdMicros: number; spendTokens: number }> {
  const scope = cached
    ? { teamIds: cached.teamIds }
    : await workspaceScope(workspaceId);
  const teamIds = scope.teamIds;
  const own = cached ? cached.own : await ownPrices(scope);

  let traceUsd = 0;
  let traceTokens = 0;
  let runFallbackTokens = 0;

  if (teamIds.length > 0) {
    const projectFilter = projectId != null ? sql`AND ${projectId} = ANY(t.project_ids)` : sql``;
    const agentFilter = agentId != null ? sql`AND t.agent_id = ${agentId}` : sql``;

    const traceRows = (await db.execute(sql`
      SELECT s.provider,
             s.model,
             count(*)::int AS calls,
             coalesce(sum(s.input_tokens), 0) AS input_tokens,
             coalesce(sum(s.output_tokens), 0) AS output_tokens,
             coalesce(sum(s.cache_read_tokens), 0) AS cache_read,
             coalesce(sum(s.cache_write_tokens), 0) AS cache_write
        FROM agent_trace_span s
        JOIN agent_trace t ON t.id = s.trace_id
       WHERE t.team_id IN (${sqlIds(teamIds)})
         AND t.counted
         AND t.started_at >= ${since.toISOString()}::timestamptz
         AND s.type = 'model_inference'
         ${projectFilter}
         ${agentFilter}
       GROUP BY 1, 2
    `)) as unknown as TraceSpendRow[];

    for (const row of traceRows) {
      const inputTokens = num(row.input_tokens);
      const outputTokens = num(row.output_tokens);
      const cacheReadTokens = num(row.cache_read);
      const cacheWriteTokens = num(row.cache_write);
      traceTokens += inputTokens + outputTokens;

      const provider = row.provider ?? '';
      const model = row.model ?? '';
      if (provider && model) {
        const cost = estimateCost(
          provider,
          model,
          { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
          row.calls,
          own,
        );
        if (cost != null) traceUsd += cost;
      }
    }

    const runProjectFilter = projectId != null ? sql`AND r.project_id = ${projectId}` : sql``;
    const runAgentFilter = agentId != null ? sql`AND r.agent_id = ${agentId}` : sql``;

    const fallbackRows = (await db.execute(sql`
      SELECT coalesce(sum(coalesce(r.input_tokens, 0) + coalesce(r.output_tokens, 0)), 0) AS tokens,
             0 AS cost_micros
        FROM agent_run r
        JOIN project p ON p.id = r.project_id
       WHERE p.team_id IN (${sqlIds(teamIds)})
         AND r.created_at >= ${since.toISOString()}::timestamptz
         ${runProjectFilter}
         ${runAgentFilter}
         AND NOT EXISTS (
           SELECT 1 FROM agent_trace t WHERE t.run_id = r.id
         )
    `)) as unknown as TokenRow[];

    runFallbackTokens = num(fallbackRows[0]?.tokens);
  }

  // Telemetry events recorded in dev_intel.repo_telemetry_events for agent runs.
  const telemetryProjectFilter =
    projectId != null ? sql`AND e.project_id = ${projectId}` : sql``;
  const telemetryAgentFilter =
    agentId != null ? sql`AND e.payload->>'agentId' = ${String(agentId)}` : sql``;

  const telemetryRows = (await db.execute(sql`
    SELECT coalesce(sum(coalesce(e.tokens_in, 0) + coalesce(e.tokens_out, 0)), 0) AS tokens,
           coalesce(sum(coalesce(e.cost_micros, 0)), 0) AS cost_micros
      FROM dev_intel.repo_telemetry_events e
     WHERE e.workspace_id = ${workspaceId}
       AND e.event_type = 'agent_run'
       AND e.occurred_at >= ${since.toISOString()}::timestamptz
       ${telemetryProjectFilter}
       ${telemetryAgentFilter}
  `)) as unknown as TokenRow[];

  const telemetryTokens = num(telemetryRows[0]?.tokens);
  const telemetryCostMicros = num(telemetryRows[0]?.cost_micros);

  return {
    spendUsdMicros: Math.round(traceUsd * 1_000_000) + Math.round(telemetryCostMicros),
    spendTokens: Math.round(traceTokens + runFallbackTokens + telemetryTokens),
  };
}

async function assertBudgetScopeValid(
  workspaceId: number,
  projectId: number | null | undefined,
  agentId: number | null | undefined,
): Promise<void> {
  if (projectId != null) {
    const [proj] = await db
      .select({ id: project.id })
      .from(project)
      .innerJoin(team, eq(team.id, project.teamId))
      .where(and(eq(project.id, projectId), eq(team.workspaceId, workspaceId)))
      .limit(1);
    if (!proj) throw new HttpError(400, 'Project does not belong to this workspace');
  }
  if (agentId != null) {
    const [agent] = await db
      .select({ id: aiAgent.id })
      .from(aiAgent)
      .innerJoin(team, eq(team.id, aiAgent.teamId))
      .where(and(eq(aiAgent.id, agentId), eq(team.workspaceId, workspaceId)))
      .limit(1);
    if (!agent) throw new HttpError(400, 'Agent does not belong to this workspace');
  }
}

async function hydrateBudgets(
  workspaceId: number,
  rows: (typeof agentBudgets.$inferSelect)[],
): Promise<AgentBudgetRow[]> {
  if (rows.length === 0) return [];

  const scope = await workspaceScope(workspaceId);
  const own = await ownPrices(scope);
  const cached = { teamIds: scope.teamIds, own };

  const projectIds = [...new Set(rows.map((r) => r.projectId).filter((id): id is number => id != null))];
  const agentIds = [...new Set(rows.map((r) => r.agentId).filter((id): id is number => id != null))];

  const [projectRows, agentRows] = await Promise.all([
    projectIds.length > 0
      ? db.select({ id: project.id, name: project.name }).from(project).where(inArray(project.id, projectIds))
      : Promise.resolve([]),
    agentIds.length > 0
      ? db
          .select({ id: aiAgent.id, name: sql<string>`(SELECT u.name FROM "user" u WHERE u.id = ${aiAgent.userId})` })
          .from(aiAgent)
          .where(inArray(aiAgent.id, agentIds))
      : Promise.resolve([]),
  ]);

  const projectNames = new Map(projectRows.map((p) => [p.id, p.name]));
  const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));

  const now = new Date();

  return Promise.all(
    rows.map(async (row) => {
      const period: BudgetPeriod = isBudgetPeriod(row.period) ? row.period : 'monthly';
      const since = periodStart(period, now);
      const spend = await computePeriodSpend(workspaceId, row.projectId, row.agentId, since, cached);
      const evalResult = evaluateBudgetStatus({
        spendUsdMicros: spend.spendUsdMicros,
        spendTokens: spend.spendTokens,
        limitUsdMicros: row.limitUsdMicros,
        limitTokens: row.limitTokens,
        warnThresholdPct: row.warnThresholdPct,
        hardStop: row.hardStop,
      });

      return {
        id: row.id,
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        projectName: row.projectId != null ? (projectNames.get(row.projectId) ?? null) : null,
        agentId: row.agentId,
        agentName: row.agentId != null ? (agentNames.get(row.agentId) ?? null) : null,
        name: row.name,
        period,
        periodStart: iso(since),
        limitUsdMicros: row.limitUsdMicros,
        limitTokens: row.limitTokens,
        warnThresholdPct: row.warnThresholdPct,
        hardStop: row.hardStop,
        enabled: row.enabled,
        ...evalResult,
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
      };
    }),
  );
}

export async function listAgentBudgets(workspaceId: number): Promise<AgentBudgetRow[]> {
  const rows = await db
    .select()
    .from(agentBudgets)
    .where(eq(agentBudgets.workspaceId, workspaceId))
    .orderBy(desc(agentBudgets.createdAt), desc(agentBudgets.id));

  return hydrateBudgets(workspaceId, rows);
}

export async function createAgentBudget(
  workspaceId: number,
  input: CreateAgentBudgetInput,
): Promise<AgentBudgetRow> {
  const name = input.name.trim();
  if (!name) throw new HttpError(400, 'Budget name is required');
  const period: BudgetPeriod = input.period ?? 'monthly';
  if (!isBudgetPeriod(period)) throw new HttpError(400, 'Invalid budget period');
  if (!Number.isFinite(input.limitUsdMicros) || input.limitUsdMicros < 0) {
    throw new HttpError(400, 'USD limit must be a non-negative number');
  }
  if (input.limitTokens != null && (!Number.isFinite(input.limitTokens) || input.limitTokens < 0)) {
    throw new HttpError(400, 'Token limit must be a non-negative number');
  }
  const warnThresholdPct = input.warnThresholdPct ?? 80;
  if (warnThresholdPct < 1 || warnThresholdPct > 100) {
    throw new HttpError(400, 'Warning threshold must be between 1 and 100');
  }

  await assertBudgetScopeValid(workspaceId, input.projectId, input.agentId);

  const [created] = await db
    .insert(agentBudgets)
    .values({
      workspaceId,
      projectId: input.projectId ?? null,
      agentId: input.agentId ?? null,
      name,
      period,
      limitUsdMicros: Math.round(input.limitUsdMicros),
      limitTokens: input.limitTokens != null ? Math.round(input.limitTokens) : null,
      warnThresholdPct: Math.round(warnThresholdPct),
      hardStop: input.hardStop ?? false,
      enabled: input.enabled ?? true,
    })
    .returning();

  const [hydrated] = await hydrateBudgets(workspaceId, [created!]);
  return hydrated!;
}

export async function updateAgentBudget(
  workspaceId: number,
  budgetId: number,
  patch: UpdateAgentBudgetInput,
): Promise<AgentBudgetRow | null> {
  const [existing] = await db
    .select()
    .from(agentBudgets)
    .where(and(eq(agentBudgets.id, budgetId), eq(agentBudgets.workspaceId, workspaceId)))
    .limit(1);
  if (!existing) return null;

  const nextProjectId = patch.projectId === undefined ? existing.projectId : patch.projectId;
  const nextAgentId = patch.agentId === undefined ? existing.agentId : patch.agentId;
  await assertBudgetScopeValid(workspaceId, nextProjectId, nextAgentId);

  const updates: Partial<typeof agentBudgets.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new HttpError(400, 'Budget name cannot be empty');
    updates.name = trimmed;
  }
  if (patch.period !== undefined) {
    if (!isBudgetPeriod(patch.period)) throw new HttpError(400, 'Invalid budget period');
    updates.period = patch.period;
  }
  if (patch.projectId !== undefined) updates.projectId = patch.projectId;
  if (patch.agentId !== undefined) updates.agentId = patch.agentId;
  if (patch.limitUsdMicros !== undefined) {
    if (!Number.isFinite(patch.limitUsdMicros) || patch.limitUsdMicros < 0) {
      throw new HttpError(400, 'USD limit must be a non-negative number');
    }
    updates.limitUsdMicros = Math.round(patch.limitUsdMicros);
  }
  if (patch.limitTokens !== undefined) {
    if (patch.limitTokens != null && (!Number.isFinite(patch.limitTokens) || patch.limitTokens < 0)) {
      throw new HttpError(400, 'Token limit must be a non-negative number');
    }
    updates.limitTokens = patch.limitTokens != null ? Math.round(patch.limitTokens) : null;
  }
  if (patch.warnThresholdPct !== undefined) {
    if (patch.warnThresholdPct < 1 || patch.warnThresholdPct > 100) {
      throw new HttpError(400, 'Warning threshold must be between 1 and 100');
    }
    updates.warnThresholdPct = Math.round(patch.warnThresholdPct);
  }
  if (patch.hardStop !== undefined) updates.hardStop = patch.hardStop;
  if (patch.enabled !== undefined) updates.enabled = patch.enabled;

  const [updated] = await db
    .update(agentBudgets)
    .set(updates)
    .where(and(eq(agentBudgets.id, budgetId), eq(agentBudgets.workspaceId, workspaceId)))
    .returning();

  if (!updated) return null;
  const [hydrated] = await hydrateBudgets(workspaceId, [updated]);
  return hydrated!;
}

export async function deleteAgentBudget(workspaceId: number, budgetId: number): Promise<boolean> {
  const deleted = await db
    .delete(agentBudgets)
    .where(and(eq(agentBudgets.id, budgetId), eq(agentBudgets.workspaceId, workspaceId)))
    .returning({ id: agentBudgets.id });
  return deleted.length > 0;
}

// Evaluates all active hard-stop budgets matching (workspaceId, projectId, agentId).
// Called by the agent queue service before enqueueing/claiming runs.
export async function checkAgentBudget(
  workspaceId: number,
  projectId: number | null,
  agentId: number | null,
): Promise<BudgetCheckResult> {
  const rows = await db
    .select()
    .from(agentBudgets)
    .where(
      and(
        eq(agentBudgets.workspaceId, workspaceId),
        eq(agentBudgets.enabled, true),
        eq(agentBudgets.hardStop, true),
      ),
    );

  const matching = rows.filter((row) => budgetMatchesScope(row, projectId, agentId));
  if (matching.length === 0) return { allowed: true, violatedBudgets: [] };

  const scope = await workspaceScope(workspaceId);
  const own = await ownPrices(scope);
  const cached = { teamIds: scope.teamIds, own };
  const now = new Date();

  const violatedBudgets: BudgetCheckViolation[] = [];

  for (const row of matching) {
    const period: BudgetPeriod = isBudgetPeriod(row.period) ? row.period : 'monthly';
    const since = periodStart(period, now);
    const spend = await computePeriodSpend(workspaceId, row.projectId, row.agentId, since, cached);
    const evaluation = evaluateBudgetStatus({
      spendUsdMicros: spend.spendUsdMicros,
      spendTokens: spend.spendTokens,
      limitUsdMicros: row.limitUsdMicros,
      limitTokens: row.limitTokens,
      warnThresholdPct: row.warnThresholdPct,
      hardStop: row.hardStop,
    });

    if (evaluation.blocked) {
      violatedBudgets.push({
        budgetId: row.id,
        name: row.name,
        period,
        limitUsdMicros: row.limitUsdMicros,
        spendUsdMicros: evaluation.spendUsdMicros,
        limitTokens: row.limitTokens,
        spendTokens: evaluation.spendTokens,
        percentUsed: evaluation.percentUsed,
        reason: `Hard-stop ${period} budget "${row.name}" exceeded (${evaluation.percentUsed.toFixed(1)}% used)`,
      });
    }
  }

  return {
    allowed: violatedBudgets.length === 0,
    violatedBudgets,
  };
}
