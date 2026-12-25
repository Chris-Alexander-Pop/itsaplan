import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import { listWorkspaceMultigit, upsertMultigitSnapshot } from './multigit';

const multigitBindingParams = t.Object({
  bindingId: t.Numeric(),
});

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const StatusEntrySchema = t.Object({
  path: t.String(),
  indexStatus: t.String(),
  worktreeStatus: t.String(),
});

const BranchSchema = t.Object({
  name: t.String(),
  sha: t.String(),
  upstream: t.Union([t.String(), t.Null()]),
  ahead: t.Integer({ minimum: 0 }),
  behind: t.Integer({ minimum: 0 }),
  isCurrent: t.Boolean(),
});

const RemoteSchema = t.Object({
  name: t.String(),
  fetchUrl: t.String(),
  pushUrl: t.String(),
});

const WorktreeSchema = t.Object({
  path: t.String(),
  branch: t.Union([t.String(), t.Null()]),
  headSha: t.Union([t.String(), t.Null()]),
  isMain: t.Boolean(),
});

const multigitSnapshotBody = t.Object({
  machineId: t.String({ minLength: 1 }),
  repoPath: t.String({ minLength: 1 }),
  currentBranch: t.Union([t.String(), t.Null()]),
  headSha: t.Union([t.String(), t.Null()]),
  stagedCount: t.Integer({ minimum: 0 }),
  unstagedCount: t.Integer({ minimum: 0 }),
  untrackedCount: t.Integer({ minimum: 0 }),
  inMergeOrRebase: t.Boolean(),
  aheadCount: t.Integer({ minimum: 0 }),
  behindCount: t.Integer({ minimum: 0 }),
  upstreamDrift: t.Integer({ minimum: 0 }),
  snapshotHash: t.Optional(t.Union([t.String(), t.Null()])),
  statusSummary: t.Array(StatusEntrySchema),
  branches: t.Array(BranchSchema),
  remotes: t.Array(RemoteSchema),
  worktrees: t.Array(WorktreeSchema),
  scannedAt: t.Optional(t.String()),
});

const MultigitUpsertResponse = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  repoBindingId: t.Number(),
  projectId: t.Number(),
  machineId: t.String(),
  snapshotHash: t.Union([t.String(), t.Null()]),
  scannedAt: t.String(),
});

const MultigitSnapshotResponse = t.Object({
  id: t.Number(),
  machineId: t.String(),
  repoPath: t.String(),
  currentBranch: t.Union([t.String(), t.Null()]),
  headSha: t.Union([t.String(), t.Null()]),
  stagedCount: t.Number(),
  unstagedCount: t.Number(),
  untrackedCount: t.Number(),
  inMergeOrRebase: t.Boolean(),
  aheadCount: t.Number(),
  behindCount: t.Number(),
  upstreamDrift: t.Number(),
  snapshotHash: t.Union([t.String(), t.Null()]),
  statusSummary: t.Array(StatusEntrySchema),
  branches: t.Array(BranchSchema),
  remotes: t.Array(RemoteSchema),
  worktrees: t.Array(WorktreeSchema),
  scannedAt: t.String(),
  updatedAt: t.String(),
});

const PortfolioMetaResponse = t.Object({
  priority: t.Number(),
  deadlineAt: t.Union([t.String(), t.Null()]),
  groupName: t.Union([t.String(), t.Null()]),
  tags: t.Array(t.String()),
  isPinned: t.Boolean(),
  latestSummary: t.Record(t.String(), t.Unknown()),
  updatedAt: t.String(),
});

const MultigitWorkspaceResponse = t.Object({
  repos: t.Array(
    t.Object({
      bindingId: t.Number(),
      projectId: t.Number(),
      projectRef: t.String(),
      projectKey: t.String(),
      projectName: t.String(),
      repoKey: t.String(),
      displayName: t.String(),
      syncEnabled: t.Boolean(),
      lastSyncStatus: t.String(),
      lastSyncError: t.Union([t.String(), t.Null()]),
      lastBeadsSyncAt: t.Union([t.String(), t.Null()]),
      openPrCount: t.Number(),
      failingCiCount: t.Number(),
      criticalIssueCount: t.Number(),
      attentionScore: t.Number(),
      attentionReasons: t.Array(t.String()),
      portfolioMeta: t.Union([PortfolioMetaResponse, t.Null()]),
      snapshot: t.Union([MultigitSnapshotResponse, t.Null()]),
    }),
  ),
});

export const multigitRoutes = new Elysia({
  name: 'dev-intel-multigit',
  detail: { tags: ['Dev intel'] },
})
  .use(authContext)
  .post(
    '/beads/multigit/:bindingId',
    async ({ params, body, user }) =>
      upsertMultigitSnapshot(params.bindingId, requireUser(user).id, body),
    {
      params: multigitBindingParams,
      body: multigitSnapshotBody,
      response: { 200: MultigitUpsertResponse, ...commonErrors },
      detail: {
        summary: 'Upsert a live multigit snapshot for a repository binding',
        description:
          'Store the latest local Git working tree, branch, remote, worktree, and drift snapshot for a binding and machine.',
      },
    },
  )
  .get(
    '/dev-intel/workspaces/:workspaceId/multigit',
    async ({ params, user }) => listWorkspaceMultigit(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: MultigitWorkspaceResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List live multigit status across a workspace',
        description:
          'Return all readable bound repositories with their latest multigit snapshot, PR/CI/critical counts, portfolio metadata, and attention score.',
      },
    },
  );
