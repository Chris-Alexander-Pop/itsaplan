import {
  agentRun,
  agentTrace,
  agentTraceSpan,
  aiAgent,
  cycle,
  db,
  initiative,
  integrationCredential,
  issue,
  issueDevelopmentLink,
  issueLink,
  issueStatus,
  project,
  projectColumn,
  team,
  user,
} from '@repo/db';
import { beadsIssueLinks, repoTelemetryEvents } from '@repo/db/dev-intel';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { assertPermission, readableProjectIds } from '#shared/access';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { projectRef } from '#modules/teams/ref';
import { getIssue } from '#modules/issues/service';
import { ownPrices } from '#modules/agents/core/runtime/analytics';
import { estimateCost, type CallUsage } from '#modules/agents/core/runtime/model-pricing';
import { isExcludedFromFlow, projectedLink, type BeadsEdge } from './mapping';
import {
  DEFAULT_WEIGHTS,
  addEdge,
  beadPriority,
  downstreamCount,
  explainLeverage,
  hoursBetween,
  leverageScore,
  nativePriority,
  percentile,
  soonestDays,
  stalenessFromAge,
  urgencyFromDays,
  type LeverageWeights,
} from './leverage';
import { getWorkspaceProjectMeta } from './project-meta';

const OPEN_STATES = new Set(['backlog', 'unstarted', 'started']);
const CLOSED_STATES = new Set(['completed', 'canceled']);
const STALL_MS = 48 * 3_600_000;

type MomentumHealth = 'Active' | 'Blocked' | 'Stalled';

export type MetricsFilters = {
  projectIds?: number[];
  typeId?: number;
  executor?: 'human' | 'agent';
  days?: number;
  weights?: Partial<LeverageWeights>;
};

type ProjectInfo = {
  id: number;
  key: string;
  name: string;
  teamId: number;
  ref: string;
};

type IssueInfo = {
  id: number;
  projectId: number;
  sequenceNumber: number;
  title: string;
  priority: string | null;
  typeId: number | null;
  cycleId: number | null;
  initiativeId: number | null;
  dueDate: string | null;
  delegateUserId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  stateType: string;
};

type LinkInfo = {
  issueId: number;
  beadId: string;
  status: string;
  priority: number;
  isReady: boolean;
  excluded: boolean;
  blockerCount: number;
  edges: BeadsEdge[];
  depthClamped: boolean;
};

function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function weightsOf(input?: Partial<LeverageWeights>): LeverageWeights {
  return {
    wp: input?.wp ?? DEFAULT_WEIGHTS.wp,
    wu: input?.wu ?? DEFAULT_WEIGHTS.wu,
    wd: input?.wd ?? DEFAULT_WEIGHTS.wd,
    ws: input?.ws ?? DEFAULT_WEIGHTS.ws,
    w_proj: input?.w_proj ?? DEFAULT_WEIGHTS.w_proj,
  };
}

function windowStart(days: number, now = new Date()): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

async function requireWorkspace(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }
}

async function workspaceProjects(
  workspaceId: number,
  userId: string,
  resource: 'work_items' | 'agent_usage',
  filterIds?: number[],
): Promise<ProjectInfo[]> {
  await requireWorkspace(workspaceId, userId);
  const readable = new Set(await readableProjectIds(userId, [[resource, 'read']]));
  const rows = await db
    .select({
      id: project.id,
      key: project.key,
      name: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
    })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(team.workspaceId, workspaceId));
  return rows
    .filter((row) => readable.has(row.id))
    .filter((row) => !filterIds || filterIds.length === 0 || filterIds.includes(row.id))
    .map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      teamId: row.teamId,
      ref: projectRef({ id: row.teamId, slug: row.teamSlug }, row.key),
    }));
}

async function loadIssues(projectIds: number[], typeId?: number): Promise<IssueInfo[]> {
  if (projectIds.length === 0) return [];
  const rows = await db
    .select({
      id: issue.id,
      projectId: issue.projectId,
      sequenceNumber: issue.sequenceNumber,
      title: issue.title,
      priority: issue.priority,
      typeId: issue.typeId,
      cycleId: issue.cycleId,
      initiativeId: issue.initiativeId,
      dueDate: issue.dueDate,
      delegateUserId: issue.delegateUserId,
      archivedAt: issue.archivedAt,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      stateType: projectColumn.stateType,
    })
    .from(issue)
    .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
    .where(
      and(
        inArray(issue.projectId, projectIds),
        typeId != null ? eq(issue.typeId, typeId) : undefined,
      ),
    );
  return rows;
}

async function loadLinks(projectIds: number[]): Promise<LinkInfo[]> {
  if (projectIds.length === 0) return [];
  const rows = await db
    .select()
    .from(beadsIssueLinks)
    .where(and(inArray(beadsIssueLinks.projectId, projectIds), sql`${beadsIssueLinks.issueId} IS NOT NULL`));
  return rows
    .filter((row) => row.issueId != null && row.syncState !== 'orphaned')
    .map((row) => ({
      issueId: row.issueId!,
      beadId: row.beadId,
      status: row.rawBeadStatus,
      priority: row.rawBeadPriority,
      isReady: row.isReady,
      excluded: row.isExcludedFromFlow || isExcludedFromFlow(row.rawBeadStatus),
      blockerCount: row.blockerCount,
      edges: (row.rawEdges as BeadsEdge[]) ?? [],
      depthClamped: row.depthClamped,
    }));
}

async function loadBlocks(issueIds: number[]): Promise<Map<number, number[]>> {
  const graph = new Map<number, number[]>();
  if (issueIds.length === 0) return graph;
  const rows = await db
    .select({
      source: issueLink.sourceIssueId,
      target: issueLink.targetIssueId,
    })
    .from(issueLink)
    .where(and(eq(issueLink.kind, 'blocks'), inArray(issueLink.sourceIssueId, issueIds)));
  for (const row of rows) addEdge(graph, row.source, row.target);
  return graph;
}

function mergeBeadEdges(graph: Map<number, number[]>, links: LinkInfo[]): void {
  const issueByBead = new Map(links.map((link) => [link.beadId, link.issueId]));
  for (const link of links) {
    for (const edge of link.edges) {
      const projected = projectedLink(edge);
      if (!projected || projected.kind !== 'blocks') continue;
      const source = issueByBead.get(projected.sourceBeadId);
      const target = issueByBead.get(projected.targetBeadId);
      if (source && target) addEdge(graph, source, target);
    }
  }
}

async function lastAgentIssues(issueIds: number[]): Promise<Set<number>> {
  if (issueIds.length === 0) return new Set();
  const rows = await db
    .select({ issueId: agentRun.issueId })
    .from(agentRun)
    .where(and(inArray(agentRun.issueId, issueIds), sql`${agentRun.issueId} IS NOT NULL`));
  return new Set(rows.flatMap((row) => (row.issueId != null ? [row.issueId] : [])));
}

function isAgentIssue(row: IssueInfo, agentIssues: Set<number>): boolean {
  return row.delegateUserId != null || agentIssues.has(row.id);
}

function matchesExecutor(
  row: IssueInfo,
  executor: MetricsFilters['executor'],
  agentIssues: Set<number>,
): boolean {
  if (!executor) return true;
  const agent = isAgentIssue(row, agentIssues);
  return executor === 'agent' ? agent : !agent;
}

function identifierOf(projectKey: string, sequenceNumber: number): string {
  return `${projectKey}-${sequenceNumber}`;
}

async function loadCycles(projectIds: number[], teamIds: number[]) {
  if (projectIds.length === 0 && teamIds.length === 0) return [];
  return db
    .select()
    .from(cycle)
    .where(
      sql`(${cycle.projectId} IS NOT NULL AND ${inArray(cycle.projectId, projectIds.length ? projectIds : [-1])})
        OR (${cycle.teamId} IS NOT NULL AND ${inArray(cycle.teamId, teamIds.length ? teamIds : [-1])})`,
    );
}

async function loadInitiatives(ids: number[]) {
  if (ids.length === 0) return [];
  return db.select().from(initiative).where(inArray(initiative.id, ids));
}

function cycleActive(
  row: { startDate: string; endDate: string; completedAt: Date | null },
  today: string,
): boolean {
  return row.completedAt == null && row.startDate <= today && row.endDate >= today;
}

export async function readyQueue(workspaceId: number, userId: string, filters: MetricsFilters) {
  const projects = await workspaceProjects(workspaceId, userId, 'work_items', filters.projectIds);
  const weights = weightsOf(filters.weights);
  if (projects.length === 0) return { weights, items: [] };

  const projectIds = projects.map((row) => row.id);
  const issues = await loadIssues(projectIds, filters.typeId);
  const links = await loadLinks(projectIds);
  const linkByIssue = new Map(links.map((link) => [link.issueId, link]));
  const graph = await loadBlocks(issues.map((row) => row.id));
  mergeBeadEdges(graph, links);
  const agentIssues = await lastAgentIssues(issues.map((row) => row.id));
  const cycles = await loadCycles(
    projectIds,
    [...new Set(projects.map((row) => row.teamId))],
  );
  const cycleById = new Map(cycles.map((row) => [row.id, row]));
  const initiatives = await loadInitiatives(
    [...new Set(issues.flatMap((row) => (row.initiativeId != null ? [row.initiativeId] : [])))],
  );
  const initiativeById = new Map(initiatives.map((row) => [row.id, row]));
  const issueById = new Map(issues.map((row) => [row.id, row]));
  const projectById = new Map(projects.map((row) => [row.id, row]));
  const metaByProject = await getWorkspaceProjectMeta(workspaceId);
  const today = todayUtc();
  const now = new Date();

  const openPredecessor = (issueId: number): boolean => {
    for (const [blocker, blocked] of graph) {
      if (!blocked.includes(issueId)) continue;
      const pred = issueById.get(blocker);
      if (!pred || pred.archivedAt) continue;
      if (!CLOSED_STATES.has(pred.stateType)) return true;
    }
    return false;
  };

  const items = [];
  for (const row of issues) {
    if (row.archivedAt) continue;
    if (!matchesExecutor(row, filters.executor, agentIssues)) continue;
    const link = linkByIssue.get(row.id);
    if (link?.excluded) continue;
    const ready = link
      ? link.isReady
      : OPEN_STATES.has(row.stateType) && !openPredecessor(row.id);
    if (!ready) continue;
    const projectRow = projectById.get(row.projectId)!;
    const meta = metaByProject.get(row.projectId);
    const projectPriority = meta?.priority ?? 2;
    const projectDeadlineAt = meta?.deadlineAt ?? null;
    const cycleRow = row.cycleId != null ? cycleById.get(row.cycleId) : undefined;
    const initiativeRow = row.initiativeId != null ? initiativeById.get(row.initiativeId) : undefined;
    const priority = link ? beadPriority(link.priority) : nativePriority(row.priority);
    const unblocks = downstreamCount(row.id, graph);
    const urgency = urgencyFromDays(
      soonestDays([cycleRow?.endDate, initiativeRow?.targetDate, row.dueDate], today),
    );
    const staleness = stalenessFromAge(
      cycleRow != null && cycleActive(cycleRow, today),
      row.updatedAt,
      now,
    );
    const parts = leverageScore(
      {
        priority,
        unblocks,
        urgency,
        staleness,
        projectPriority,
        projectDeadlineAt,
        now,
      },
      weights,
    );
    const rankReasons = explainLeverage({
      priority,
      unblocks,
      urgency,
      staleness,
      projectPriority,
      projectDeadlineAt,
      now,
    });
    items.push({
      issueId: row.id,
      identifier: identifierOf(projectRow.key, row.sequenceNumber),
      title: row.title,
      sequenceNumber: row.sequenceNumber,
      projectId: row.projectId,
      projectRef: projectRow.ref,
      projectName: projectRow.name,
      teamId: projectRow.teamId,
      beadId: link?.beadId ?? null,
      claimCommand: link ? `bd update ${link.beadId} --claim` : null,
      projectPriority,
      projectDeadlineAt,
      rankReasons,
      parts,
    });
  }
  items.sort((a, b) => b.parts.score - a.parts.score || a.issueId - b.issueId);
  return { weights, items };
}

async function currentStatus(issueIds: number[]) {
  if (issueIds.length === 0) return [];
  return db
    .select()
    .from(issueStatus)
    .where(and(inArray(issueStatus.issueId, issueIds), isNull(issueStatus.leftAt)));
}

async function recentActivity(projectIds: number[], since: Date) {
  if (projectIds.length === 0) {
    return { commits: new Set<number>(), prs: new Set<number>(), runs: new Set<number>() };
  }
  const [commits, prs, runs] = await Promise.all([
    db
      .select({ issueId: repoTelemetryEvents.issueId, projectId: repoTelemetryEvents.projectId })
      .from(repoTelemetryEvents)
      .where(
        and(
          inArray(repoTelemetryEvents.projectId, projectIds),
          eq(repoTelemetryEvents.eventType, 'commit'),
          gte(repoTelemetryEvents.occurredAt, since),
        ),
      ),
    db
      .select({ issueId: issueDevelopmentLink.issueId })
      .from(issueDevelopmentLink)
      .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
      .where(
        and(inArray(issue.projectId, projectIds), gte(issueDevelopmentLink.updatedAt, since)),
      ),
    db
      .select({ issueId: agentRun.issueId })
      .from(agentRun)
      .where(and(inArray(agentRun.projectId, projectIds), gte(agentRun.createdAt, since))),
  ]);
  return {
    commits: new Set(commits.flatMap((row) => (row.issueId != null ? [row.issueId] : []))),
    commitProjects: new Set(commits.map((row) => row.projectId)),
    prs: new Set(prs.map((row) => row.issueId)),
    runs: new Set(runs.flatMap((row) => (row.issueId != null ? [row.issueId] : []))),
  };
}

function stalledIssue(
  row: IssueInfo,
  link: LinkInfo | undefined,
  enteredAt: Date | undefined,
  activity: Awaited<ReturnType<typeof recentActivity>>,
  now: Date,
): boolean {
  if (row.archivedAt) return false;
  if (link?.excluded) return false;
  const inProgress = link
    ? link.status === 'in_progress' || link.status === 'hooked'
    : row.stateType === 'started';
  if (!inProgress || !enteredAt) return false;
  if (now.getTime() - enteredAt.getTime() <= STALL_MS) return false;
  if (activity.commits.has(row.id) || activity.prs.has(row.id) || activity.runs.has(row.id)) {
    return false;
  }
  return true;
}

export async function momentum(
  workspaceId: number,
  userId: string,
  filters: MetricsFilters,
): Promise<{
  projects: {
    projectId: number;
    projectRef: string;
    name: string;
    branch: string | null;
    sparkline: number[];
    wip: number;
    burnup: number;
    health: MomentumHealth;
    projectPriority: number;
    projectDeadlineAt: string | null;
    groupName: string | null;
    tags: string[];
    isPinned: boolean;
  }[];
}> {
  const projects = await workspaceProjects(workspaceId, userId, 'work_items', filters.projectIds);
  if (projects.length === 0) return { projects: [] };
  const projectIds = projects.map((row) => row.id);
  const metaByProject = await getWorkspaceProjectMeta(workspaceId);
  const issues = (await loadIssues(projectIds, filters.typeId)).filter((row) => !row.archivedAt);
  const links = await loadLinks(projectIds);
  const linkByIssue = new Map(links.map((link) => [link.issueId, link]));
  const graph = await loadBlocks(issues.map((row) => row.id));
  mergeBeadEdges(graph, links);
  const agentIssues = await lastAgentIssues(issues.map((row) => row.id));
  const visible = issues.filter((row) => matchesExecutor(row, filters.executor, agentIssues));
  const statuses = await currentStatus(visible.map((row) => row.id));
  const entered = new Map(statuses.map((row) => [row.issueId, row.enteredAt]));
  const now = new Date();
  const activity = await recentActivity(projectIds, new Date(now.getTime() - STALL_MS));
  const today = todayUtc(now);
  const cycles = await loadCycles(
    projectIds,
    [...new Set(projects.map((row) => row.teamId))],
  );
  const initiatives = await loadInitiatives(
    [...new Set(visible.flatMap((row) => (row.initiativeId != null ? [row.initiativeId] : [])))],
  );

  const since = windowStart(14, now);
  const closed = await db
    .select({
      projectId: issue.projectId,
      enteredAt: issueStatus.enteredAt,
    })
    .from(issueStatus)
    .innerJoin(issue, eq(issue.id, issueStatus.issueId))
    .where(
      and(
        inArray(issue.projectId, projectIds),
        eq(issueStatus.stateType, 'completed'),
        isNull(issueStatus.leftAt),
        gte(issueStatus.enteredAt, since),
      ),
    );
  const commits = await db
    .select({
      projectId: repoTelemetryEvents.projectId,
      occurredAt: repoTelemetryEvents.occurredAt,
      branch: repoTelemetryEvents.branch,
    })
    .from(repoTelemetryEvents)
    .where(
      and(
        inArray(repoTelemetryEvents.projectId, projectIds),
        eq(repoTelemetryEvents.eventType, 'commit'),
        gte(repoTelemetryEvents.occurredAt, since),
      ),
    );
  const prs = await db
    .select({
      projectId: issue.projectId,
      updatedAt: issueDevelopmentLink.updatedAt,
      sourceBranch: issueDevelopmentLink.sourceBranch,
      state: issueDevelopmentLink.state,
      kind: issueDevelopmentLink.kind,
    })
    .from(issueDevelopmentLink)
    .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
    .where(inArray(issue.projectId, projectIds));

  const dayKey = (value: Date) => value.toISOString().slice(0, 10);
  const days = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(now.getTime() - (13 - i) * 86_400_000);
    return dayKey(date);
  });

  return {
    projects: projects.map((projectRow) => {
      const projectIssues = visible.filter((row) => row.projectId === projectRow.id);
      const sparkline = days.map((day) => {
        const closedCount = closed.filter(
          (row) => row.projectId === projectRow.id && dayKey(row.enteredAt) === day,
        ).length;
        const commitCount = commits.filter(
          (row) => row.projectId === projectRow.id && dayKey(row.occurredAt) === day,
        ).length;
        const prCount = prs.filter(
          (row) =>
            row.projectId === projectRow.id &&
            row.kind === 'pull_request' &&
            row.state === 'merged' &&
            dayKey(row.updatedAt) === day,
        ).length;
        return closedCount + commitCount + prCount;
      });
      const latestPr = prs
        .filter((row) => row.projectId === projectRow.id && row.sourceBranch)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
      const latestCommit = commits
        .filter((row) => row.projectId === projectRow.id && row.branch)
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];
      const wip = projectIssues.filter((row) => row.stateType === 'started').length;
      const activeCycle = cycles.find(
        (row) =>
          cycleActive(row, today) &&
          (row.projectId === projectRow.id || row.teamId === projectRow.teamId),
      );
      const cycleIssues = activeCycle
        ? projectIssues.filter((row) => row.cycleId === activeCycle.id)
        : [];
      const activeInitiative = initiatives.find((row) =>
        projectIssues.some((issueRow) => issueRow.initiativeId === row.id && row.status === 'active'),
      );
      const initiativeIssues = activeInitiative
        ? projectIssues.filter((row) => row.initiativeId === activeInitiative.id)
        : [];
      const burnupSource = cycleIssues.length > 0 ? cycleIssues : initiativeIssues;
      const burnup =
        burnupSource.length === 0
          ? 0
          : Math.round(
              (burnupSource.filter((row) => row.stateType === 'completed').length /
                burnupSource.length) *
                100,
            );
      const stalled = projectIssues.some((row) =>
        stalledIssue(row, linkByIssue.get(row.id), entered.get(row.id), activity, now),
      );
      const blocked = projectIssues.some((row) => {
        if (CLOSED_STATES.has(row.stateType)) return false;
        const link = linkByIssue.get(row.id);
        if (link && link.blockerCount > 0) return true;
        for (const [blocker, blockedIds] of graph) {
          if (!blockedIds.includes(row.id)) continue;
          const pred = issues.find((item) => item.id === blocker);
          if (pred && !pred.archivedAt && !CLOSED_STATES.has(pred.stateType)) return true;
        }
        return false;
      });
      const meta = metaByProject.get(projectRow.id);
      return {
        projectId: projectRow.id,
        projectRef: projectRow.ref,
        name: projectRow.name,
        branch: latestPr?.sourceBranch ?? latestCommit?.branch ?? null,
        sparkline,
        wip,
        burnup,
        health: stalled ? 'Stalled' : blocked ? 'Blocked' : 'Active',
        projectPriority: meta?.priority ?? 2,
        projectDeadlineAt: meta?.deadlineAt ?? null,
        groupName: meta?.groupName ?? null,
        tags: meta?.tags ?? [],
        isPinned: meta?.isPinned ?? false,
      };
    }),
  };
}

async function statusHistory(issueIds: number[]) {
  if (issueIds.length === 0) return [];
  return db
    .select()
    .from(issueStatus)
    .where(inArray(issueStatus.issueId, issueIds))
    .orderBy(issueStatus.enteredAt, issueStatus.id);
}

function firstEntered(
  rows: { stateType: string | null; enteredAt: Date }[],
  state: string,
): Date | null {
  return rows.find((row) => row.stateType === state)?.enteredAt ?? null;
}

function weekStart(date: Date): string {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = copy.getUTCDay() || 7;
  copy.setUTCDate(copy.getUTCDate() - day + 1);
  return copy.toISOString().slice(0, 10);
}

export async function flow(workspaceId: number, userId: string, filters: MetricsFilters) {
  const days = filters.days ?? 30;
  const projects = await workspaceProjects(workspaceId, userId, 'work_items', filters.projectIds);
  const empty = {
    leadTime: { median: 0, p90: 0 },
    cycleTime: { median: 0, p90: 0 },
    blockers: [],
    weeks: [],
  };
  if (projects.length === 0) return empty;

  const projectIds = projects.map((row) => row.id);
  const issues = (await loadIssues(projectIds, filters.typeId)).filter((row) => !row.archivedAt);
  const links = await loadLinks(projectIds);
  const linkByIssue = new Map(links.map((link) => [link.issueId, link]));
  const graph = await loadBlocks(issues.map((row) => row.id));
  mergeBeadEdges(graph, links);
  const agentIssues = await lastAgentIssues(issues.map((row) => row.id));
  const visible = issues.filter((row) => matchesExecutor(row, filters.executor, agentIssues));
  const history = await statusHistory(visible.map((row) => row.id));
  const byIssue = new Map<number, typeof history>();
  for (const row of history) {
    const list = byIssue.get(row.issueId) ?? [];
    list.push(row);
    byIssue.set(row.issueId, list);
  }
  const since = windowStart(days);
  const lead: number[] = [];
  const cycleTimes: number[] = [];
  for (const row of visible) {
    const link = linkByIssue.get(row.id);
    if (link?.status === 'pinned') continue;
    const stretches = byIssue.get(row.id) ?? [];
    const started = firstEntered(stretches, 'started');
    const completed = firstEntered(stretches, 'completed');
    if (started && started >= since) lead.push(hoursBetween(row.createdAt, started));
    if (started && completed && completed >= started && completed >= since) {
      cycleTimes.push(hoursBetween(started, completed));
    }
  }

  const projectById = new Map(projects.map((row) => [row.id, row]));
  const blockers = visible
    .filter((row) => !CLOSED_STATES.has(row.stateType))
    .map((row) => ({
      issueId: row.id,
      identifier: identifierOf(projectById.get(row.projectId)!.key, row.sequenceNumber),
      title: row.title,
      projectRef: projectById.get(row.projectId)!.ref,
      sequenceNumber: row.sequenceNumber,
      downstream: downstreamCount(row.id, graph),
    }))
    .filter((row) => row.downstream > 0)
    .sort((a, b) => b.downstream - a.downstream || a.issueId - b.issueId)
    .slice(0, 5);

  const weekCount = Math.max(1, Math.ceil(days / 7));
  const now = new Date();
  const weeks = Array.from({ length: weekCount }, (_, i) => {
    const date = new Date(now.getTime() - (weekCount - 1 - i) * 7 * 86_400_000);
    return weekStart(date);
  });
  const uniqueWeeks = [...new Set(weeks)];
  const closed = visible.filter((row) => row.stateType === 'completed');
  const closedAt = new Map<number, Date>();
  for (const row of closed) {
    const completed = firstEntered(byIssue.get(row.id) ?? [], 'completed');
    if (completed) closedAt.set(row.id, completed);
  }
  const commits = await db
    .select({
      projectId: repoTelemetryEvents.projectId,
      occurredAt: repoTelemetryEvents.occurredAt,
    })
    .from(repoTelemetryEvents)
    .where(
      and(
        inArray(repoTelemetryEvents.projectId, projectIds),
        eq(repoTelemetryEvents.eventType, 'commit'),
        gte(repoTelemetryEvents.occurredAt, since),
      ),
    );

  return {
    leadTime: { median: percentile(lead, 50), p90: percentile(lead, 90) },
    cycleTime: { median: percentile(cycleTimes, 50), p90: percentile(cycleTimes, 90) },
    blockers,
    weeks: uniqueWeeks.map((week) => ({
      week,
      projects: projects.map((projectRow) => ({
        projectId: projectRow.id,
        name: projectRow.name,
        completed: closed.filter((row) => {
          const at = closedAt.get(row.id);
          return row.projectId === projectRow.id && at != null && weekStart(at) === week;
        }).length,
        commits: commits.filter(
          (row) => row.projectId === projectRow.id && weekStart(row.occurredAt) === week,
        ).length,
      })),
    })),
  };
}

function usageOf(input: number | null, output: number | null, cacheRead = 0, cacheWrite = 0): CallUsage {
  return {
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  };
}

export async function agents(workspaceId: number, userId: string, filters: MetricsFilters) {
  const days = filters.days ?? 30;
  const projects = await workspaceProjects(workspaceId, userId, 'agent_usage', filters.projectIds);
  const empty = {
    live: [],
    byModel: [],
    byProject: [],
    success: 0,
    failed: 0,
    closedIssues: 0,
    costPerClosedIssue: 0,
    depthClamped: 0,
  };
  if (projects.length === 0) return empty;

  const projectIds = projects.map((row) => row.id);
  const projectById = new Map(projects.map((row) => [row.id, row]));
  const since = windowStart(days);
  const prices = await ownPrices({ teamIds: [...new Set(projects.map((row) => row.teamId))] });

  const liveRows = await db
    .select({
      runId: agentRun.id,
      agentId: agentRun.agentId,
      agentName: user.name,
      projectId: agentRun.projectId,
      issueId: agentRun.issueId,
      lastSeenAt: aiAgent.lastSeenAt,
    })
    .from(agentRun)
    .innerJoin(aiAgent, eq(aiAgent.id, agentRun.agentId))
    .innerJoin(user, eq(user.id, aiAgent.userId))
    .where(and(inArray(agentRun.projectId, projectIds), eq(agentRun.status, 'pending')));

  const runs = await db
    .select({
      id: agentRun.id,
      projectId: agentRun.projectId,
      status: agentRun.status,
      model: agentRun.model,
      inputTokens: agentRun.inputTokens,
      outputTokens: agentRun.outputTokens,
      createdAt: agentRun.createdAt,
      agentModel: aiAgent.model,
      credentialId: aiAgent.modelCredentialId,
    })
    .from(agentRun)
    .innerJoin(aiAgent, eq(aiAgent.id, agentRun.agentId))
    .where(and(inArray(agentRun.projectId, projectIds), gte(agentRun.createdAt, since)));

  const credentialIds = [
    ...new Set(runs.flatMap((row) => (row.credentialId != null ? [row.credentialId] : []))),
  ];
  const credentials =
    credentialIds.length === 0
      ? []
      : await db
          .select({
            id: integrationCredential.id,
            provider: integrationCredential.integrationKey,
          })
          .from(integrationCredential)
          .where(inArray(integrationCredential.id, credentialIds));
  const providerByCredential = new Map(credentials.map((row) => [row.id, row.provider]));

  const spans = await db
    .select({
      runId: agentTrace.runId,
      projectId: agentTrace.projectId,
      provider: agentTraceSpan.provider,
      model: agentTraceSpan.model,
      inputTokens: agentTraceSpan.inputTokens,
      outputTokens: agentTraceSpan.outputTokens,
      cacheReadTokens: agentTraceSpan.cacheReadTokens,
      cacheWriteTokens: agentTraceSpan.cacheWriteTokens,
    })
    .from(agentTraceSpan)
    .innerJoin(agentTrace, eq(agentTrace.id, agentTraceSpan.traceId))
    .where(
      and(
        eq(agentTraceSpan.type, 'model_inference'),
        gte(agentTrace.startedAt, since),
        sql`${agentTrace.projectId} IS NOT NULL AND ${inArray(agentTrace.projectId, projectIds)}`,
      ),
    );

  const runsWithSpans = new Set(spans.flatMap((row) => (row.runId != null ? [row.runId] : [])));
  const modelTotals = new Map<string, { tokensIn: number; tokensOut: number; cost: number }>();
  const projectTotals = new Map<number, { tokensIn: number; tokensOut: number; cost: number }>();
  const add = (
    model: string,
    projectId: number | null,
    tokensIn: number,
    tokensOut: number,
    cost: number,
  ) => {
    const modelRow = modelTotals.get(model) ?? { tokensIn: 0, tokensOut: 0, cost: 0 };
    modelRow.tokensIn += tokensIn;
    modelRow.tokensOut += tokensOut;
    modelRow.cost += cost;
    modelTotals.set(model, modelRow);
    if (projectId != null) {
      const projectRow = projectTotals.get(projectId) ?? { tokensIn: 0, tokensOut: 0, cost: 0 };
      projectRow.tokensIn += tokensIn;
      projectRow.tokensOut += tokensOut;
      projectRow.cost += cost;
      projectTotals.set(projectId, projectRow);
    }
  };

  for (const span of spans) {
    const model = span.model ?? 'unknown';
    const usage = usageOf(
      span.inputTokens,
      span.outputTokens,
      span.cacheReadTokens ?? 0,
      span.cacheWriteTokens ?? 0,
    );
    const cost =
      span.provider && span.model
        ? (estimateCost(span.provider, span.model, usage, 1, prices) ?? 0)
        : 0;
    add(model, span.projectId, usage.inputTokens, usage.outputTokens, cost);
  }
  for (const run of runs) {
    if (runsWithSpans.has(run.id)) continue;
    const model = run.model ?? run.agentModel ?? 'unknown';
    const provider = run.credentialId != null ? providerByCredential.get(run.credentialId) : undefined;
    const usage = usageOf(run.inputTokens, run.outputTokens);
    const cost = provider ? (estimateCost(provider, model, usage, 1, prices) ?? 0) : 0;
    add(model, run.projectId, usage.inputTokens, usage.outputTokens, cost);
  }

  const closed = await db
    .select({ id: issue.id })
    .from(issueStatus)
    .innerJoin(issue, eq(issue.id, issueStatus.issueId))
    .where(
      and(
        inArray(issue.projectId, projectIds),
        eq(issueStatus.stateType, 'completed'),
        isNull(issueStatus.leftAt),
        gte(issueStatus.enteredAt, since),
      ),
    );
  const totalCost = [...projectTotals.values()].reduce((sum, row) => sum + row.cost, 0);
  const clamped = await db
    .select({ id: beadsIssueLinks.id })
    .from(beadsIssueLinks)
    .where(and(inArray(beadsIssueLinks.projectId, projectIds), eq(beadsIssueLinks.depthClamped, true)));

  return {
    live: liveRows.map((row) => ({
      runId: row.runId,
      agentId: row.agentId,
      agentName: row.agentName,
      projectId: row.projectId,
      projectRef: projectById.get(row.projectId)?.ref ?? String(row.projectId),
      issueId: row.issueId,
      lastSeenAt: row.lastSeenAt ? iso(row.lastSeenAt) : null,
    })),
    byModel: [...modelTotals.entries()].map(([model, row]) => ({ model, ...row })),
    byProject: projects.map((projectRow) => ({
      projectId: projectRow.id,
      name: projectRow.name,
      ...(projectTotals.get(projectRow.id) ?? { tokensIn: 0, tokensOut: 0, cost: 0 }),
    })),
    success: runs.filter((row) => row.status === 'success').length,
    failed: runs.filter((row) => row.status === 'failed').length,
    closedIssues: closed.length,
    costPerClosedIssue: closed.length === 0 ? 0 : totalCost / closed.length,
    depthClamped: clamped.length,
  };
}

export async function lookupBead(issueId: number, userId: string) {
  const found = await getIssue(issueId);
  if (!found) throw new HttpError(404, 'Issue not found');
  await assertPermission(found.projectId, { id: userId }, 'work_items', 'read');
  const [link] = await db
    .select()
    .from(beadsIssueLinks)
    .where(eq(beadsIssueLinks.issueId, issueId))
    .limit(1);
  if (!link || link.syncState === 'orphaned') {
    return { beadId: null, status: null, isReady: false };
  }
  return { beadId: link.beadId, status: link.rawBeadStatus, isReady: link.isReady };
}

export function parseProjectIds(value: string | undefined): number[] | undefined {
  if (value === undefined) return undefined;
  return value ? value.split(',').map(Number) : [];
}
