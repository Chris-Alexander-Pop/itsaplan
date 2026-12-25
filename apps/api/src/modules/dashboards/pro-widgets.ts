import { db, initiative, project, team } from '@repo/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { HttpError } from '#shared/lib';
import { readableProjectIds } from '#shared/access';
import { seesWorkspace } from '#modules/workspaces/service';

export const PRO_REPORT_WIDGET_TYPES = [
  'report_figures',
  'report_compare',
  'report_flow',
  'report_cycle_time',
  'report_stuck',
  'report_time',
  'report_table',
  'report_forecast',
  'roadmap',
] as const;

export type ProReportWidgetType = (typeof PRO_REPORT_WIDGET_TYPES)[number];

export interface ReportWidgetPayload {
  type: ProReportWidgetType;
  workspaceId: number;
  projectId: number | null;
  days: number;
  generatedAt: string;
  data: Record<string, unknown>;
}

function clampDays(raw?: number): number {
  if (!raw || !Number.isFinite(raw)) return 30;
  return Math.max(7, Math.min(365, Math.round(raw)));
}

async function resolveScopeProjectIds(
  workspaceId: number,
  userId: string,
  requestedProjectId?: number | null,
): Promise<number[]> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You do not have access to this workspace');
  }
  const readable = await readableProjectIds(userId, [['work_items', 'read']]);
  if (readable.length === 0) return [];

  const wsProjects = await db
    .select({ id: project.id })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(and(eq(team.workspaceId, workspaceId), inArray(project.id, readable)));

  const wsIds = wsProjects.map((r) => r.id);
  if (requestedProjectId != null) {
    return wsIds.includes(requestedProjectId) ? [requestedProjectId] : [];
  }
  return wsIds;
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: T[] }).rows;
  }
  return [];
}

async function computeFigures(projectIds: number[], days: number): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) {
    return {
      open: 0,
      inProgress: 0,
      completed: 0,
      overdue: 0,
      unassigned: 0,
      weeklyVelocity: 0,
    };
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE pc.state_type IN ('backlog', 'unstarted', 'started'))::int AS open,
      count(*) FILTER (WHERE pc.state_type = 'started')::int AS in_progress,
      count(*) FILTER (
        WHERE pc.state_type = 'completed' AND i.updated_at >= ${since}::timestamptz
      )::int AS completed,
      count(*) FILTER (
        WHERE pc.state_type IN ('backlog', 'unstarted', 'started')
          AND i.due_date IS NOT NULL
          AND i.due_date < CURRENT_DATE
      )::int AS overdue,
      count(*) FILTER (
        WHERE pc.state_type IN ('backlog', 'unstarted', 'started')
          AND i.assignee_user_id IS NULL
          AND i.delegate_user_id IS NULL
      )::int AS unassigned
    FROM issue i
    JOIN project_column pc ON pc.id = i.column_id
    WHERE ${inArray(sql`i.project_id`, projectIds)}
      AND i.archived_at IS NULL
  `);
  const row = rowsOf<{
    open: number;
    in_progress: number;
    completed: number;
    overdue: number;
    unassigned: number;
  }>(res)[0];
  const completed = Number(row?.completed ?? 0);
  const weeks = Math.max(1, days / 7);
  return {
    open: Number(row?.open ?? 0),
    inProgress: Number(row?.in_progress ?? 0),
    completed,
    overdue: Number(row?.overdue ?? 0),
    unassigned: Number(row?.unassigned ?? 0),
    weeklyVelocity: Number((completed / weeks).toFixed(1)),
  };
}

async function computeCompare(projectIds: number[], days: number): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) return { projects: [] };
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await db.execute(sql`
    SELECT
      p.id AS project_id,
      p.key AS project_key,
      p.name AS project_name,
      count(i.id) FILTER (WHERE pc.state_type IN ('backlog', 'unstarted'))::int AS open,
      count(i.id) FILTER (WHERE pc.state_type = 'started')::int AS in_progress,
      count(i.id) FILTER (
        WHERE pc.state_type = 'completed' AND i.updated_at >= ${since}::timestamptz
      )::int AS completed,
      count(i.id) FILTER (WHERE pc.state_type = 'completed')::int AS total_completed,
      count(i.id) FILTER (
        WHERE pc.state_type IN ('backlog', 'unstarted', 'started')
          AND i.due_date IS NOT NULL
          AND i.due_date < CURRENT_DATE
      )::int AS overdue,
      count(i.id)::int AS total
    FROM project p
    LEFT JOIN issue i ON i.project_id = p.id AND i.archived_at IS NULL
    LEFT JOIN project_column pc ON pc.id = i.column_id
    WHERE ${inArray(sql`p.id`, projectIds)}
    GROUP BY p.id, p.key, p.name
    ORDER BY total DESC, p.name ASC
    LIMIT 12
  `);
  const projects = rowsOf<{
    project_id: number;
    project_key: string;
    project_name: string;
    open: number;
    in_progress: number;
    completed: number;
    total_completed: number;
    overdue: number;
    total: number;
  }>(res).map((r) => ({
    projectId: Number(r.project_id),
    projectKey: r.project_key,
    projectName: r.project_name,
    open: Number(r.open),
    inProgress: Number(r.in_progress),
    completed: Number(r.completed),
    overdue: Number(r.overdue),
    total: Number(r.total),
    completionRate: Number(r.total) > 0 ? Math.round((Number(r.total_completed) / Number(r.total)) * 100) : 0,
  }));
  return { projects };
}

async function computeFlow(projectIds: number[], days: number): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) return { points: [] };
  const buckets = days <= 14 ? days : Math.min(16, Math.ceil(days / 7));
  const stepDays = Math.max(1, Math.round(days / buckets));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  const res = await db.execute(sql`
    WITH series AS (
      SELECT generate_series(
        date_trunc('day', ${since}::timestamptz),
        date_trunc('day', now()),
        (${stepDays} || ' days')::interval
      ) AS day
    )
    SELECT
      to_char(s.day, 'YYYY-MM-DD') AS date,
      count(i.id) FILTER (WHERE pc.state_type = 'backlog')::int AS backlog,
      count(i.id) FILTER (WHERE pc.state_type = 'unstarted')::int AS unstarted,
      count(i.id) FILTER (WHERE pc.state_type = 'started')::int AS started,
      count(i.id) FILTER (WHERE pc.state_type = 'completed')::int AS completed
    FROM series s
    LEFT JOIN issue i
      ON ${inArray(sql`i.project_id`, projectIds)}
     AND i.archived_at IS NULL
     AND i.created_at <= s.day + interval '1 day'
    LEFT JOIN LATERAL (
      SELECT ist.state_type
      FROM issue_status ist
      WHERE ist.issue_id = i.id
        AND ist.entered_at <= s.day + interval '1 day'
      ORDER BY ist.entered_at DESC, ist.id DESC
      LIMIT 1
    ) hist ON true
    LEFT JOIN project_column pc_cur ON pc_cur.id = i.column_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(hist.state_type, pc_cur.state_type) AS state_type
    ) pc
    GROUP BY s.day
    ORDER BY s.day ASC
  `);

  const points = rowsOf<{
    date: string;
    backlog: number;
    unstarted: number;
    started: number;
    completed: number;
  }>(res).map((r) => ({
    date: r.date,
    backlog: Number(r.backlog),
    unstarted: Number(r.unstarted),
    started: Number(r.started),
    completed: Number(r.completed),
  }));
  return { points };
}

async function computeCycleTime(projectIds: number[], days: number): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) {
    return {
      sampleSize: 0,
      avgHours: 0,
      medianHours: 0,
      p90Hours: 0,
      minHours: 0,
      maxHours: 0,
      buckets: [],
    };
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await db.execute(sql`
    WITH completed_issues AS (
      SELECT
        i.id,
        COALESCE(
          (SELECT min(s.entered_at) FROM issue_status s WHERE s.issue_id = i.id AND s.state_type = 'started'),
          i.created_at
        ) AS started_at,
        COALESCE(
          (SELECT max(s.entered_at) FROM issue_status s WHERE s.issue_id = i.id AND s.state_type = 'completed'),
          i.updated_at
        ) AS completed_at
      FROM issue i
      JOIN project_column pc ON pc.id = i.column_id
      WHERE ${inArray(sql`i.project_id`, projectIds)}
        AND i.archived_at IS NULL
        AND pc.state_type = 'completed'
        AND i.updated_at >= ${since}::timestamptz
    ),
    durations AS (
      SELECT GREATEST(0, EXTRACT(EPOCH FROM (completed_at - started_at)) / 3600.0) AS hours
      FROM completed_issues
    )
    SELECT
      count(*)::int AS sample_size,
      COALESCE(round(avg(hours)::numeric, 1), 0)::float AS avg_hours,
      COALESCE(round((percentile_cont(0.5) WITHIN GROUP (ORDER BY hours))::numeric, 1), 0)::float AS median_hours,
      COALESCE(round((percentile_cont(0.9) WITHIN GROUP (ORDER BY hours))::numeric, 1), 0)::float AS p90_hours,
      COALESCE(round(min(hours)::numeric, 1), 0)::float AS min_hours,
      COALESCE(round(max(hours)::numeric, 1), 0)::float AS max_hours,
      count(*) FILTER (WHERE hours < 24)::int AS lt_1d,
      count(*) FILTER (WHERE hours >= 24 AND hours < 72)::int AS d1_3,
      count(*) FILTER (WHERE hours >= 72 AND hours < 168)::int AS d3_7,
      count(*) FILTER (WHERE hours >= 168 AND hours < 336)::int AS d7_14,
      count(*) FILTER (WHERE hours >= 336)::int AS gt_14d
    FROM durations
  `);

  const row = rowsOf<{
    sample_size: number;
    avg_hours: number;
    median_hours: number;
    p90_hours: number;
    min_hours: number;
    max_hours: number;
    lt_1d: number;
    d1_3: number;
    d3_7: number;
    d7_14: number;
    gt_14d: number;
  }>(res)[0];

  return {
    sampleSize: Number(row?.sample_size ?? 0),
    avgHours: Number(row?.avg_hours ?? 0),
    medianHours: Number(row?.median_hours ?? 0),
    p90Hours: Number(row?.p90_hours ?? 0),
    minHours: Number(row?.min_hours ?? 0),
    maxHours: Number(row?.max_hours ?? 0),
    buckets: [
      { label: '<1d', count: Number(row?.lt_1d ?? 0) },
      { label: '1-3d', count: Number(row?.d1_3 ?? 0) },
      { label: '3-7d', count: Number(row?.d3_7 ?? 0) },
      { label: '7-14d', count: Number(row?.d7_14 ?? 0) },
      { label: '>14d', count: Number(row?.gt_14d ?? 0) },
    ],
  };
}

async function computeStuck(projectIds: number[]): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) return { items: [] };
  const res = await db.execute(sql`
    SELECT
      i.id,
      p.key || '-' || i.sequence_number AS issue_key,
      p.key AS project_key,
      i.title,
      i.priority,
      pc.name AS column_name,
      pc.state_type,
      COALESCE(s.entered_at, i.updated_at, i.created_at) AS entered_at,
      round((EXTRACT(EPOCH FROM (now() - COALESCE(s.entered_at, i.updated_at, i.created_at))) / 3600.0)::numeric, 1)::float AS hours_in_state
    FROM issue i
    JOIN project p ON p.id = i.project_id
    JOIN project_column pc ON pc.id = i.column_id
    LEFT JOIN issue_status s ON s.issue_id = i.id AND s.left_at IS NULL
    WHERE ${inArray(sql`i.project_id`, projectIds)}
      AND i.archived_at IS NULL
      AND pc.state_type IN ('started', 'unstarted')
    ORDER BY entered_at ASC
    LIMIT 10
  `);
  const items = rowsOf<{
    id: number;
    issue_key: string;
    project_key: string;
    title: string;
    priority: string | null;
    column_name: string;
    state_type: string;
    entered_at: string;
    hours_in_state: number;
  }>(res).map((r) => ({
    id: Number(r.id),
    key: r.issue_key,
    projectKey: r.project_key,
    title: r.title,
    priority: r.priority,
    columnName: r.column_name,
    stateType: r.state_type,
    enteredAt: new Date(r.entered_at).toISOString(),
    hoursInState: Number(r.hours_in_state ?? 0),
  }));
  return { items };
}

async function computeTime(projectIds: number[], days: number): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) {
    return { totalLoggedMinutes: 0, totalEstimatedMinutes: 0, daily: [], topIssues: [] };
  }
  const sinceDate = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

  const [totalsRes, dailyRes, topRes] = await Promise.all([
    db.execute(sql`
      SELECT
        COALESCE((
          SELECT sum(w.minutes)::int
          FROM issue_worklog w
          JOIN issue i2 ON i2.id = w.issue_id
          WHERE ${inArray(sql`i2.project_id`, projectIds)}
            AND w.spent_on >= ${sinceDate}::date
        ), 0)::int AS logged_minutes,
        COALESCE((
          SELECT sum(COALESCE(i3.estimate_minutes, 0))::int
          FROM issue i3
          WHERE ${inArray(sql`i3.project_id`, projectIds)}
            AND i3.archived_at IS NULL
        ), 0)::int AS estimated_minutes
    `),
    db.execute(sql`
      SELECT
        to_char(w.spent_on, 'YYYY-MM-DD') AS date,
        sum(w.minutes)::int AS minutes
      FROM issue_worklog w
      JOIN issue i ON i.id = w.issue_id
      WHERE ${inArray(sql`i.project_id`, projectIds)}
        AND w.spent_on >= ${sinceDate}::date
      GROUP BY w.spent_on
      ORDER BY w.spent_on ASC
    `),
    db.execute(sql`
      SELECT
        i.id,
        p.key || '-' || i.sequence_number AS issue_key,
        i.title,
        sum(w.minutes)::int AS minutes
      FROM issue_worklog w
      JOIN issue i ON i.id = w.issue_id
      JOIN project p ON p.id = i.project_id
      WHERE ${inArray(sql`i.project_id`, projectIds)}
        AND w.spent_on >= ${sinceDate}::date
      GROUP BY i.id, p.key, i.sequence_number, i.title
      ORDER BY minutes DESC
      LIMIT 6
    `),
  ]);

  const totals = rowsOf<{ logged_minutes: number; estimated_minutes: number }>(totalsRes)[0];
  return {
    totalLoggedMinutes: Number(totals?.logged_minutes ?? 0),
    totalEstimatedMinutes: Number(totals?.estimated_minutes ?? 0),
    daily: rowsOf<{ date: string; minutes: number }>(dailyRes).map((r) => ({
      date: r.date,
      minutes: Number(r.minutes),
    })),
    topIssues: rowsOf<{ id: number; issue_key: string; title: string; minutes: number }>(topRes).map(
      (r) => ({
        id: Number(r.id),
        key: r.issue_key,
        title: r.title,
        minutes: Number(r.minutes),
      }),
    ),
  };
}

async function computeTable(projectIds: number[]): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) return { rows: [] };
  const res = await db.execute(sql`
    SELECT
      i.id,
      p.key || '-' || i.sequence_number AS issue_key,
      p.key AS project_key,
      i.title,
      pc.name AS column_name,
      pc.state_type,
      i.priority,
      u.name AS assignee_name,
      i.due_date,
      i.updated_at
    FROM issue i
    JOIN project p ON p.id = i.project_id
    JOIN project_column pc ON pc.id = i.column_id
    LEFT JOIN "user" u ON u.id = COALESCE(i.assignee_user_id, i.delegate_user_id)
    WHERE ${inArray(sql`i.project_id`, projectIds)}
      AND i.archived_at IS NULL
    ORDER BY i.updated_at DESC
    LIMIT 25
  `);
  const rows = rowsOf<{
    id: number;
    issue_key: string;
    project_key: string;
    title: string;
    column_name: string;
    state_type: string;
    priority: string | null;
    assignee_name: string | null;
    due_date: string | null;
    updated_at: string;
  }>(res).map((r) => ({
    id: Number(r.id),
    key: r.issue_key,
    projectKey: r.project_key,
    title: r.title,
    columnName: r.column_name,
    stateType: r.state_type,
    priority: r.priority,
    assigneeName: r.assignee_name,
    dueDate: r.due_date,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
  return { rows };
}

async function computeForecast(projectIds: number[]): Promise<Record<string, unknown>> {
  if (projectIds.length === 0) {
    return {
      remainingOpen: 0,
      avgWeeklyVelocity: 0,
      projectedWeeks: null,
      projectedDate: null,
      weeks: [],
    };
  }
  const [openRes, weeksRes] = await Promise.all([
    db.execute(sql`
      SELECT count(*)::int AS open
      FROM issue i
      JOIN project_column pc ON pc.id = i.column_id
      WHERE ${inArray(sql`i.project_id`, projectIds)}
        AND i.archived_at IS NULL
        AND pc.state_type IN ('backlog', 'unstarted', 'started')
    `),
    db.execute(sql`
      WITH w AS (
        SELECT generate_series(
          date_trunc('week', now()) - interval '7 weeks',
          date_trunc('week', now()),
          interval '1 week'
        ) AS week_start
      )
      SELECT
        to_char(w.week_start, 'YYYY-MM-DD') AS week,
        count(i.id)::int AS completed
      FROM w
      LEFT JOIN issue i
        ON ${inArray(sql`i.project_id`, projectIds)}
       AND i.archived_at IS NULL
       AND i.updated_at >= w.week_start
       AND i.updated_at < w.week_start + interval '1 week'
       AND EXISTS (
         SELECT 1 FROM project_column pc
         WHERE pc.id = i.column_id AND pc.state_type = 'completed'
       )
      GROUP BY w.week_start
      ORDER BY w.week_start ASC
    `),
  ]);

  const remainingOpen = Number(rowsOf<{ open: number }>(openRes)[0]?.open ?? 0);
  const weeks = rowsOf<{ week: string; completed: number }>(weeksRes).map((r) => ({
    week: r.week,
    completed: Number(r.completed),
  }));
  const totalCompleted = weeks.reduce((sum, w) => sum + w.completed, 0);
  const avgWeeklyVelocity = weeks.length > 0 ? Number((totalCompleted / weeks.length).toFixed(1)) : 0;
  const projectedWeeks =
    avgWeeklyVelocity > 0 ? Number((remainingOpen / avgWeeklyVelocity).toFixed(1)) : null;
  const projectedDate =
    projectedWeeks != null
      ? new Date(Date.now() + projectedWeeks * 7 * 86_400_000).toISOString().slice(0, 10)
      : null;

  return {
    remainingOpen,
    avgWeeklyVelocity,
    projectedWeeks,
    projectedDate,
    weeks,
  };
}

async function computeRoadmap(workspaceId: number, projectIds: number[]): Promise<Record<string, unknown>> {
  const inits = await db
    .select({
      id: initiative.id,
      title: initiative.title,
      status: initiative.status,
      priority: initiative.priority,
      startDate: initiative.startDate,
      targetDate: initiative.targetDate,
      teamName: team.name,
      createdAt: initiative.createdAt,
    })
    .from(initiative)
    .leftJoin(team, eq(team.id, initiative.teamId))
    .where(eq(initiative.workspaceId, workspaceId))
    .orderBy(asc(initiative.position), asc(initiative.id))
    .limit(20);

  if (inits.length === 0) return { initiatives: [] };

  const initIds = inits.map((i) => i.id);
  const countsMap = new Map<number, { total: number; completed: number }>();

  if (projectIds.length > 0) {
    const countRes = await db.execute(sql`
      SELECT
        i.initiative_id,
        count(*)::int AS total,
        count(*) FILTER (WHERE pc.state_type = 'completed')::int AS completed
      FROM issue i
      JOIN project_column pc ON pc.id = i.column_id
      WHERE ${inArray(sql`i.initiative_id`, initIds)}
        AND ${inArray(sql`i.project_id`, projectIds)}
        AND i.archived_at IS NULL
      GROUP BY i.initiative_id
    `);
    for (const r of rowsOf<{ initiative_id: number; total: number; completed: number }>(countRes)) {
      countsMap.set(Number(r.initiative_id), {
        total: Number(r.total),
        completed: Number(r.completed),
      });
    }
  }

  return {
    initiatives: inits.map((item) => {
      const counts = countsMap.get(item.id) ?? { total: 0, completed: 0 };
      const progressPct = counts.total > 0 ? Math.round((counts.completed / counts.total) * 100) : 0;
      return {
        id: item.id,
        title: item.title,
        status: item.status,
        priority: item.priority,
        teamName: item.teamName,
        startDate: item.startDate ?? item.createdAt.toISOString().slice(0, 10),
        targetDate: item.targetDate,
        totalIssues: counts.total,
        completedIssues: counts.completed,
        progressPct,
      };
    }),
  };
}

export async function getProReportWidget(
  workspaceId: number,
  userId: string,
  type: ProReportWidgetType,
  opts: { projectId?: number | null; days?: number } = {},
): Promise<ReportWidgetPayload> {
  const days = clampDays(opts.days);
  const projectIds = await resolveScopeProjectIds(workspaceId, userId, opts.projectId ?? null);

  let data: Record<string, unknown>;
  switch (type) {
    case 'report_figures':
      data = await computeFigures(projectIds, days);
      break;
    case 'report_compare':
      data = await computeCompare(projectIds, days);
      break;
    case 'report_flow':
      data = await computeFlow(projectIds, days);
      break;
    case 'report_cycle_time':
      data = await computeCycleTime(projectIds, days);
      break;
    case 'report_stuck':
      data = await computeStuck(projectIds);
      break;
    case 'report_time':
      data = await computeTime(projectIds, days);
      break;
    case 'report_table':
      data = await computeTable(projectIds);
      break;
    case 'report_forecast':
      data = await computeForecast(projectIds);
      break;
    case 'roadmap':
      data = await computeRoadmap(workspaceId, projectIds);
      break;
  }

  return {
    type,
    workspaceId,
    projectId: opts.projectId ?? null,
    days,
    generatedAt: new Date().toISOString(),
    data,
  };
}
