import { db, issue, issueDevelopmentLink, project, projectColumn, team } from '@repo/db';
import {
  ciWorkflowRuns,
  multigitSnapshots,
  projectPortfolioMeta,
  repoBindings,
} from '@repo/db/dev-intel';
import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { readableProjectIds } from '#shared/access';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { projectRef } from '#modules/teams/ref';
import { requireBindingAccess } from './shared';

const STATUS_SUMMARY_CAP = 100;

export type MultigitStatusEntry = {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
};

export type MultigitBranch = {
  name: string;
  sha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  isCurrent: boolean;
};

export type MultigitRemote = {
  name: string;
  fetchUrl: string;
  pushUrl: string;
};

export type MultigitWorktree = {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
};

export type MultigitSnapshotInput = {
  machineId: string;
  repoPath: string;
  currentBranch: string | null;
  headSha: string | null;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  inMergeOrRebase: boolean;
  aheadCount: number;
  behindCount: number;
  upstreamDrift: number;
  snapshotHash?: string | null;
  statusSummary: MultigitStatusEntry[];
  branches: MultigitBranch[];
  remotes: MultigitRemote[];
  worktrees: MultigitWorktree[];
  scannedAt?: string;
};

export type AttentionSignals = {
  inMergeOrRebase: boolean;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  aheadCount: number;
  behindCount: number;
  upstreamDrift: number;
  openPrCount: number;
  failingCiCount: number;
  criticalIssueCount: number;
};

export type AttentionResult = {
  attentionScore: number;
  attentionReasons: string[];
};

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return count === 1 ? singular : pluralWord;
}

export function computeAttentionScore(signals: AttentionSignals): AttentionResult {
  let score = 0;
  const reasons: string[] = [];

  if (signals.inMergeOrRebase) {
    score += 100;
    reasons.push('Merge or rebase in progress');
  }

  if (signals.failingCiCount > 0) {
    score += 50 + Math.min(signals.failingCiCount, 5) * 10;
    reasons.push(`${signals.failingCiCount} failing CI ${plural(signals.failingCiCount, 'run')}`);
  }

  if (signals.criticalIssueCount > 0) {
    score += 25 + Math.min(signals.criticalIssueCount, 5) * 5;
    reasons.push(
      `${signals.criticalIssueCount} critical open ${plural(signals.criticalIssueCount, 'issue')}`,
    );
  }

  const dirtyCount = signals.stagedCount + signals.unstagedCount + signals.untrackedCount;
  if (dirtyCount > 0) {
    score += 20 + Math.min(dirtyCount, 20);
    reasons.push(`${dirtyCount} dirty ${plural(dirtyCount, 'file')}`);
  }

  if (signals.aheadCount > 0) {
    score += 18 + Math.min(signals.aheadCount, 10) * 2;
    reasons.push(`${signals.aheadCount} ${plural(signals.aheadCount, 'commit')} ahead (push pending)`);
  }

  if (signals.openPrCount > 0) {
    score += 15 + Math.min(signals.openPrCount, 5) * 5;
    reasons.push(`${signals.openPrCount} open ${plural(signals.openPrCount, 'PR')}`);
  }

  if (signals.behindCount > 0) {
    score += 12 + Math.min(signals.behindCount, 10);
    reasons.push(`${signals.behindCount} ${plural(signals.behindCount, 'commit')} behind remote`);
  }

  if (signals.upstreamDrift > 0) {
    score += 8 + Math.min(signals.upstreamDrift, 10);
    reasons.push(`${signals.upstreamDrift} ${plural(signals.upstreamDrift, 'commit')} behind upstream`);
  }

  return { attentionScore: score, attentionReasons: reasons };
}

export function sortMultigitRepos<T extends { attentionScore: number; displayName: string }>(
  repos: T[],
): T[] {
  return [...repos].sort((a, b) => {
    if (b.attentionScore !== a.attentionScore) return b.attentionScore - a.attentionScore;
    return a.displayName.localeCompare(b.displayName);
  });
}

function parseScannedAt(value: string | undefined): Date {
  if (!value) return new Date();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, 'scannedAt must be an ISO timestamp');
  }
  return parsed;
}

export async function upsertMultigitSnapshot(
  bindingId: number,
  userId: string,
  input: MultigitSnapshotInput,
) {
  const { binding, project: proj } = await requireBindingAccess(bindingId, userId, 'edit');
  const scannedAt = parseScannedAt(input.scannedAt);
  const now = new Date();
  const statusSummary = input.statusSummary.slice(0, STATUS_SUMMARY_CAP);

  const [row] = await db
    .insert(multigitSnapshots)
    .values({
      workspaceId: binding.workspaceId,
      repoBindingId: binding.id,
      projectId: proj.id,
      machineId: input.machineId,
      repoPath: input.repoPath,
      currentBranch: input.currentBranch,
      headSha: input.headSha,
      stagedCount: input.stagedCount,
      unstagedCount: input.unstagedCount,
      untrackedCount: input.untrackedCount,
      inMergeOrRebase: input.inMergeOrRebase,
      aheadCount: input.aheadCount,
      behindCount: input.behindCount,
      upstreamDrift: input.upstreamDrift,
      snapshotHash: input.snapshotHash ?? null,
      statusSummary,
      branches: input.branches,
      remotes: input.remotes,
      worktrees: input.worktrees,
      scannedAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [multigitSnapshots.repoBindingId, multigitSnapshots.machineId],
      set: {
        repoPath: input.repoPath,
        currentBranch: input.currentBranch,
        headSha: input.headSha,
        stagedCount: input.stagedCount,
        unstagedCount: input.unstagedCount,
        untrackedCount: input.untrackedCount,
        inMergeOrRebase: input.inMergeOrRebase,
        aheadCount: input.aheadCount,
        behindCount: input.behindCount,
        upstreamDrift: input.upstreamDrift,
        snapshotHash: input.snapshotHash ?? null,
        statusSummary,
        branches: input.branches,
        remotes: input.remotes,
        worktrees: input.worktrees,
        scannedAt,
        updatedAt: now,
      },
    })
    .returning({
      id: multigitSnapshots.id,
      workspaceId: multigitSnapshots.workspaceId,
      repoBindingId: multigitSnapshots.repoBindingId,
      projectId: multigitSnapshots.projectId,
      machineId: multigitSnapshots.machineId,
      snapshotHash: multigitSnapshots.snapshotHash,
      scannedAt: multigitSnapshots.scannedAt,
    });

  return {
    id: row!.id,
    workspaceId: row!.workspaceId,
    repoBindingId: row!.repoBindingId,
    projectId: row!.projectId,
    machineId: row!.machineId,
    snapshotHash: row!.snapshotHash,
    scannedAt: iso(row!.scannedAt),
  };
}

export async function listWorkspaceMultigit(workspaceId: number, userId: string) {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }

  const readable = new Set(await readableProjectIds(userId, [['work_items', 'read']]));
  const bindings = await db
    .select({
      bindingId: repoBindings.id,
      projectId: repoBindings.projectId,
      repoKey: repoBindings.repoKey,
      displayName: repoBindings.displayName,
      syncEnabled: repoBindings.syncEnabled,
      lastSyncStatus: repoBindings.lastSyncStatus,
      lastSyncError: repoBindings.lastSyncError,
      lastBeadsSyncAt: repoBindings.lastBeadsSyncAt,
      projectKey: project.key,
      projectName: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
    })
    .from(repoBindings)
    .innerJoin(project, eq(project.id, repoBindings.projectId))
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(repoBindings.workspaceId, workspaceId));

  const visibleBindings = bindings.filter((row) => readable.has(row.projectId));
  if (visibleBindings.length === 0) {
    return { repos: [] };
  }

  const bindingIds = visibleBindings.map((row) => row.bindingId);
  const projectIds = [...new Set(visibleBindings.map((row) => row.projectId))];

  const [snapshotRows, openPrRows, failingCiRows, criticalIssueRows, metaRows] = await Promise.all([
    db
      .select()
      .from(multigitSnapshots)
      .where(inArray(multigitSnapshots.repoBindingId, bindingIds))
      .orderBy(desc(multigitSnapshots.scannedAt), desc(multigitSnapshots.id)),
    db
      .select({
        projectId: issue.projectId,
        count: sql<number>`count(*)::int`,
      })
      .from(issueDevelopmentLink)
      .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
      .where(
        and(
          inArray(issue.projectId, projectIds),
          isNull(issue.archivedAt),
          eq(issueDevelopmentLink.kind, 'pull_request'),
          eq(issueDevelopmentLink.state, 'open'),
        ),
      )
      .groupBy(issue.projectId),
    db
      .select({
        projectId: ciWorkflowRuns.projectId,
        count: sql<number>`count(*)::int`,
      })
      .from(ciWorkflowRuns)
      .where(and(inArray(ciWorkflowRuns.projectId, projectIds), eq(ciWorkflowRuns.status, 'failed')))
      .groupBy(ciWorkflowRuns.projectId),
    db
      .select({
        projectId: issue.projectId,
        count: sql<number>`count(*)::int`,
      })
      .from(issue)
      .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
      .where(
        and(
          inArray(issue.projectId, projectIds),
          isNull(issue.archivedAt),
          inArray(issue.priority, ['urgent', 'high']),
          notInArray(projectColumn.stateType, ['completed', 'canceled']),
        ),
      )
      .groupBy(issue.projectId),
    db
      .select()
      .from(projectPortfolioMeta)
      .where(inArray(projectPortfolioMeta.projectId, projectIds)),
  ]);

  const latestSnapshotByBinding = new Map<number, (typeof snapshotRows)[number]>();
  for (const row of snapshotRows) {
    if (!latestSnapshotByBinding.has(row.repoBindingId)) {
      latestSnapshotByBinding.set(row.repoBindingId, row);
    }
  }

  const openPrByProject = new Map(openPrRows.map((row) => [row.projectId, Number(row.count)]));
  const failingCiByProject = new Map(
    failingCiRows.map((row) => [row.projectId, Number(row.count)]),
  );
  const criticalByProject = new Map(
    criticalIssueRows.map((row) => [row.projectId, Number(row.count)]),
  );
  const metaByProject = new Map(metaRows.map((row) => [row.projectId, row]));

  const repos = visibleBindings.map((row) => {
    const snap = latestSnapshotByBinding.get(row.bindingId) ?? null;
    const openPrCount = openPrByProject.get(row.projectId) ?? 0;
    const failingCiCount = failingCiByProject.get(row.projectId) ?? 0;
    const criticalIssueCount = criticalByProject.get(row.projectId) ?? 0;
    const meta = metaByProject.get(row.projectId) ?? null;

    const { attentionScore, attentionReasons } = computeAttentionScore({
      inMergeOrRebase: snap?.inMergeOrRebase ?? false,
      stagedCount: snap?.stagedCount ?? 0,
      unstagedCount: snap?.unstagedCount ?? 0,
      untrackedCount: snap?.untrackedCount ?? 0,
      aheadCount: snap?.aheadCount ?? 0,
      behindCount: snap?.behindCount ?? 0,
      upstreamDrift: snap?.upstreamDrift ?? 0,
      openPrCount,
      failingCiCount,
      criticalIssueCount,
    });

    return {
      bindingId: row.bindingId,
      projectId: row.projectId,
      projectRef: projectRef({ id: row.teamId, slug: row.teamSlug }, row.projectKey),
      projectKey: row.projectKey,
      projectName: row.projectName,
      repoKey: row.repoKey,
      displayName: row.displayName,
      syncEnabled: row.syncEnabled,
      lastSyncStatus: row.lastSyncStatus,
      lastSyncError: row.lastSyncError,
      lastBeadsSyncAt: row.lastBeadsSyncAt ? iso(row.lastBeadsSyncAt) : null,
      openPrCount,
      failingCiCount,
      criticalIssueCount,
      attentionScore,
      attentionReasons,
      portfolioMeta: meta
        ? {
            priority: meta.priority,
            deadlineAt: meta.deadlineAt ? iso(meta.deadlineAt) : null,
            groupName: meta.groupName,
            tags: meta.tags,
            isPinned: meta.isPinned,
            latestSummary: meta.latestSummary,
            updatedAt: iso(meta.updatedAt),
          }
        : null,
      snapshot: snap
        ? {
            id: snap.id,
            machineId: snap.machineId,
            repoPath: snap.repoPath,
            currentBranch: snap.currentBranch,
            headSha: snap.headSha,
            stagedCount: snap.stagedCount,
            unstagedCount: snap.unstagedCount,
            untrackedCount: snap.untrackedCount,
            inMergeOrRebase: snap.inMergeOrRebase,
            aheadCount: snap.aheadCount,
            behindCount: snap.behindCount,
            upstreamDrift: snap.upstreamDrift,
            snapshotHash: snap.snapshotHash,
            statusSummary: snap.statusSummary,
            branches: snap.branches,
            remotes: snap.remotes,
            worktrees: snap.worktrees,
            scannedAt: iso(snap.scannedAt),
            updatedAt: iso(snap.updatedAt),
          }
        : null,
    };
  });

  return { repos: sortMultigitRepos(repos) };
}
