import { db, aiAgent, project, user } from '@repo/db';
import { eq, inArray, sql } from 'drizzle-orm';
import { iso, num } from '#shared/lib';
import {
  analyticsWindow,
  inputBand,
  ownPrices,
  tracedRuns,
  workspaceScope,
} from '../core/runtime/analytics';
import { estimateCost } from '../core/runtime/model-pricing';

export interface AnalyticsBreakdownSummary {
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  failureRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  avgDurationMs: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number | null;
}

export interface ModelBreakdownRow {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  sharePct: number;
}

export interface ProjectBreakdownRow {
  projectId: number;
  name: string;
  runs: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface AgentBreakdownRow {
  agentId: number;
  name: string;
  runs: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface AgentAnalyticsBreakdown {
  from: string;
  to: string;
  days: number;
  summary: AnalyticsBreakdownSummary;
  byModel: ModelBreakdownRow[];
  byProject: ProjectBreakdownRow[];
  byAgent: AgentBreakdownRow[];
}

type CallAggRow = {
  agent_id: number | null;
  project_ids: number[];
  provider: string | null;
  model: string | null;
  calls: number;
  input_tokens: unknown;
  output_tokens: unknown;
  cache_read: unknown;
  cache_write: unknown;
};

type DurationSummaryRow = {
  total_runs: number;
  failed_runs: number;
  p50_ms: unknown;
  p90_ms: unknown;
  avg_ms: unknown;
};

type EntityDurationRow = {
  entity_id: number;
  runs: number;
  failed_runs: number;
  p50_ms: unknown;
  p90_ms: unknown;
};

function toRoundedOrNull(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function ratioPct(part: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((part / total) * 1000) / 10;
}

function addCost(current: number | null, next: number | null): number | null {
  if (next == null) return current;
  return (current ?? 0) + next;
}

export async function getAgentAnalyticsBreakdown(
  workspaceId: number,
  days: number = 30,
): Promise<AgentAnalyticsBreakdown> {
  const safeDays = Math.min(365, Math.max(1, Math.round(days)));
  const window = analyticsWindow(safeDays);
  const scope = await workspaceScope(workspaceId);

  const empty: AgentAnalyticsBreakdown = {
    from: iso(window.from),
    to: iso(window.to),
    days: safeDays,
    summary: {
      totalRuns: 0,
      succeededRuns: 0,
      failedRuns: 0,
      successRate: null,
      failureRate: null,
      p50DurationMs: null,
      p90DurationMs: null,
      avgDurationMs: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: null,
    },
    byModel: [],
    byProject: [],
    byAgent: [],
  };

  if (scope.teamIds.length === 0) return empty;

  const [callRows, summaryRows, projectStatRows, agentStatRows, projectRows, agentRows, own] =
    await Promise.all([
      db.execute(sql`
        WITH runs AS (${tracedRuns(scope, window.from)})
        SELECT runs.agent_id,
               runs.project_ids,
               s.provider,
               s.model,
               ${inputBand(sql`s.input_tokens`)} AS input_band,
               count(*)::int AS calls,
               coalesce(sum(s.input_tokens), 0) AS input_tokens,
               coalesce(sum(s.output_tokens), 0) AS output_tokens,
               coalesce(sum(s.cache_read_tokens), 0) AS cache_read,
               coalesce(sum(s.cache_write_tokens), 0) AS cache_write
          FROM agent_trace_span s
          JOIN runs ON runs.trace_id = s.trace_id
         WHERE s.type = 'model_inference'
         GROUP BY 1, 2, 3, 4, 5
      `) as Promise<unknown>,
      db.execute(sql`
        WITH runs AS (${tracedRuns(scope, window.from)}),
        durations AS (
          SELECT failed,
                 CASE
                   WHEN ended_at IS NOT NULL AND ended_at >= started_at
                   THEN EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000.0
                   ELSE NULL
                 END AS duration_ms
            FROM runs
        )
        SELECT count(*)::int AS total_runs,
               count(*) FILTER (WHERE failed)::int AS failed_runs,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,
               avg(duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS avg_ms
          FROM durations
      `) as Promise<unknown>,
      db.execute(sql`
        WITH runs AS (${tracedRuns(scope, window.from)}),
        expanded AS (
          SELECT pid AS entity_id,
                 failed,
                 CASE
                   WHEN ended_at IS NOT NULL AND ended_at >= started_at
                   THEN EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000.0
                   ELSE NULL
                 END AS duration_ms
            FROM runs, unnest(runs.project_ids) AS pid
        )
        SELECT entity_id,
               count(*)::int AS runs,
               count(*) FILTER (WHERE failed)::int AS failed_runs,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms
          FROM expanded
         GROUP BY 1
      `) as Promise<unknown>,
      db.execute(sql`
        WITH runs AS (${tracedRuns(scope, window.from)}),
        durations AS (
          SELECT agent_id AS entity_id,
                 failed,
                 CASE
                   WHEN ended_at IS NOT NULL AND ended_at >= started_at
                   THEN EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000.0
                   ELSE NULL
                 END AS duration_ms
            FROM runs
           WHERE agent_id IS NOT NULL
        )
        SELECT entity_id,
               count(*)::int AS runs,
               count(*) FILTER (WHERE failed)::int AS failed_runs,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms
          FROM durations
         GROUP BY 1
      `) as Promise<unknown>,
      db
        .select({ id: project.id, name: project.name })
        .from(project)
        .where(inArray(project.teamId, scope.teamIds)),
      db
        .select({ id: aiAgent.id, name: user.name })
        .from(aiAgent)
        .innerJoin(user, eq(user.id, aiAgent.userId))
        .where(inArray(aiAgent.teamId, scope.teamIds)),
      ownPrices(scope),
    ]);

  const calls = callRows as CallAggRow[];
  const sumRow = (summaryRows as DurationSummaryRow[])[0];
  const projectNames = new Map(projectRows.map((p) => [p.id, p.name]));
  const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));

  const modelMap = new Map<string, ModelBreakdownRow>();
  const projectMap = new Map<number, ProjectBreakdownRow>();
  const agentMap = new Map<number, AgentBreakdownRow>();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd: number | null = null;

  const ensureProject = (projectId: number): ProjectBreakdownRow => {
    let row = projectMap.get(projectId);
    if (!row) {
      row = {
        projectId,
        name: projectNames.get(projectId) ?? '',
        runs: 0,
        succeededRuns: 0,
        failedRuns: 0,
        successRate: null,
        p50DurationMs: null,
        p90DurationMs: null,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
      };
      projectMap.set(projectId, row);
    }
    return row;
  };

  const ensureAgent = (agentId: number): AgentBreakdownRow => {
    let row = agentMap.get(agentId);
    if (!row) {
      row = {
        agentId,
        name: agentNames.get(agentId) ?? '',
        runs: 0,
        succeededRuns: 0,
        failedRuns: 0,
        successRate: null,
        p50DurationMs: null,
        p90DurationMs: null,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
      };
      agentMap.set(agentId, row);
    }
    return row;
  };

  for (const row of calls) {
    const inputTokens = num(row.input_tokens);
    const outputTokens = num(row.output_tokens);
    const cacheReadTokens = num(row.cache_read);
    const cacheWriteTokens = num(row.cache_write);
    const provider = row.provider ?? '';
    const model = row.model ?? '';
    const cost =
      provider && model
        ? estimateCost(
            provider,
            model,
            { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
            row.calls,
            own,
          )
        : null;

    totalInputTokens += inputTokens;
    totalOutputTokens += outputTokens;
    totalCostUsd = addCost(totalCostUsd, cost);

    const modelKey = `${provider}/${model}`;
    let modelRow = modelMap.get(modelKey);
    if (!modelRow) {
      modelRow = {
        provider,
        model,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        sharePct: 0,
      };
      modelMap.set(modelKey, modelRow);
    }
    modelRow.calls += row.calls;
    modelRow.inputTokens += inputTokens;
    modelRow.outputTokens += outputTokens;
    modelRow.costUsd = addCost(modelRow.costUsd, cost);

    if (row.agent_id != null) {
      const a = ensureAgent(row.agent_id);
      a.inputTokens += inputTokens;
      a.outputTokens += outputTokens;
      a.costUsd = addCost(a.costUsd, cost);
    }

    const projectCount = row.project_ids?.length ?? 0;
    if (projectCount > 0) {
      const share = 1 / projectCount;
      for (const pid of row.project_ids) {
        const p = ensureProject(pid);
        p.inputTokens += Math.round(inputTokens * share);
        p.outputTokens += Math.round(outputTokens * share);
        p.costUsd = addCost(p.costUsd, cost == null ? null : cost * share);
      }
    }
  }

  for (const stat of projectStatRows as EntityDurationRow[]) {
    const p = ensureProject(stat.entity_id);
    p.runs = stat.runs;
    p.failedRuns = stat.failed_runs;
    p.succeededRuns = Math.max(0, stat.runs - stat.failed_runs);
    p.successRate = ratioPct(p.succeededRuns, p.runs);
    p.p50DurationMs = toRoundedOrNull(stat.p50_ms);
    p.p90DurationMs = toRoundedOrNull(stat.p90_ms);
  }

  for (const stat of agentStatRows as EntityDurationRow[]) {
    const a = ensureAgent(stat.entity_id);
    a.runs = stat.runs;
    a.failedRuns = stat.failed_runs;
    a.succeededRuns = Math.max(0, stat.runs - stat.failed_runs);
    a.successRate = ratioPct(a.succeededRuns, a.runs);
    a.p50DurationMs = toRoundedOrNull(stat.p50_ms);
    a.p90DurationMs = toRoundedOrNull(stat.p90_ms);
  }

  const totalTokens = totalInputTokens + totalOutputTokens;
  const byModel = [...modelMap.values()]
    .map((m) => ({
      ...m,
      sharePct:
        totalCostUsd != null && totalCostUsd > 0 && m.costUsd != null
          ? Math.round((m.costUsd / totalCostUsd) * 1000) / 10
          : totalTokens > 0
            ? Math.round(((m.inputTokens + m.outputTokens) / totalTokens) * 1000) / 10
            : 0,
    }))
    .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));

  const byProject = [...projectMap.values()].sort(
    (a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.runs - a.runs,
  );
  const byAgent = [...agentMap.values()].sort(
    (a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.runs - a.runs,
  );

  const totalRuns = sumRow?.total_runs ?? 0;
  const failedRuns = sumRow?.failed_runs ?? 0;
  const succeededRuns = Math.max(0, totalRuns - failedRuns);

  return {
    from: iso(window.from),
    to: iso(window.to),
    days: safeDays,
    summary: {
      totalRuns,
      succeededRuns,
      failedRuns,
      successRate: ratioPct(succeededRuns, totalRuns),
      failureRate: ratioPct(failedRuns, totalRuns),
      p50DurationMs: toRoundedOrNull(sumRow?.p50_ms),
      p90DurationMs: toRoundedOrNull(sumRow?.p90_ms),
      avgDurationMs: toRoundedOrNull(sumRow?.avg_ms),
      totalInputTokens,
      totalOutputTokens,
      totalCostUsd,
    },
    byModel,
    byProject,
    byAgent,
  };
}
