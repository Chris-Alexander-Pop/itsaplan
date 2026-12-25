import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  getWorkspacePullRequestDetail,
  listWorkspacePullRequests,
  mergeWorkspacePullRequest,
  reviewWorkspacePullRequest,
} from './pulls-service';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const pullRequestParams = t.Object({
  workspaceId: t.Numeric(),
  repositoryId: t.Numeric(),
  prNumber: t.Numeric(),
});

const AuthorSchema = t.Object({
  login: t.String(),
  avatarUrl: t.Nullable(t.String()),
});

const LabelSchema = t.Object({
  name: t.String(),
  color: t.Nullable(t.String()),
});

const LinkedIssueSchema = t.Object({
  issueId: t.Number(),
  identifier: t.String(),
  title: t.String(),
  projectId: t.Number(),
  projectRef: t.String(),
  sequenceNumber: t.Number(),
  beadId: t.Nullable(t.String()),
  beadStatus: t.Nullable(t.String()),
});

const CiStatusSchema = t.Union([
  t.Literal('success'),
  t.Literal('failure'),
  t.Literal('pending'),
  t.Literal('running'),
  t.Literal('unknown'),
]);

const ReviewDecisionSchema = t.Union([
  t.Literal('approved'),
  t.Literal('changes_requested'),
  t.Literal('review_required'),
  t.Literal('commented'),
  t.Literal('none'),
]);

const PullRequestSchema = t.Object({
  repositoryId: t.Number(),
  repositoryFullName: t.String(),
  provider: t.String(),
  projectId: t.Number(),
  projectRef: t.String(),
  projectName: t.String(),
  number: t.Number(),
  title: t.String(),
  body: t.String(),
  state: t.Union([t.Literal('open'), t.Literal('closed'), t.Literal('merged')]),
  draft: t.Boolean(),
  author: AuthorSchema,
  headBranch: t.String(),
  baseBranch: t.String(),
  headSha: t.Nullable(t.String()),
  htmlUrl: t.String(),
  additions: t.Number(),
  deletions: t.Number(),
  changedFiles: t.Number(),
  mergeable: t.Nullable(t.Boolean()),
  reviewDecision: ReviewDecisionSchema,
  ciStatus: CiStatusSchema,
  labels: t.Array(LabelSchema),
  createdAt: t.String(),
  updatedAt: t.String(),
  linkedIssues: t.Array(LinkedIssueSchema),
});

const PullRequestListResponse = t.Object({
  pullRequests: t.Array(PullRequestSchema),
  errors: t.Array(
    t.Object({
      repositoryId: t.Number(),
      repositoryFullName: t.String(),
      provider: t.String(),
      error: t.String(),
    }),
  ),
  fetchedAt: t.String(),
});

const PullRequestFileSchema = t.Object({
  filename: t.String(),
  previousFilename: t.Nullable(t.String()),
  status: t.Union([
    t.Literal('added'),
    t.Literal('removed'),
    t.Literal('modified'),
    t.Literal('renamed'),
  ]),
  additions: t.Number(),
  deletions: t.Number(),
  patch: t.Nullable(t.String()),
});

const PullRequestReviewSchema = t.Object({
  id: t.String(),
  author: AuthorSchema,
  state: t.Union([
    t.Literal('APPROVED'),
    t.Literal('CHANGES_REQUESTED'),
    t.Literal('COMMENTED'),
    t.Literal('DISMISSED'),
    t.Literal('PENDING'),
  ]),
  body: t.String(),
  submittedAt: t.String(),
  htmlUrl: t.Nullable(t.String()),
});

const PullRequestCommentSchema = t.Object({
  id: t.String(),
  author: AuthorSchema,
  body: t.String(),
  path: t.Nullable(t.String()),
  line: t.Nullable(t.Number()),
  createdAt: t.String(),
  updatedAt: t.String(),
  htmlUrl: t.Nullable(t.String()),
  kind: t.Union([t.Literal('issue_comment'), t.Literal('review_comment')]),
});

const PullRequestCheckSchema = t.Object({
  id: t.String(),
  name: t.String(),
  status: CiStatusSchema,
  conclusion: t.Nullable(t.String()),
  url: t.Nullable(t.String()),
  updatedAt: t.Nullable(t.String()),
});

const PullRequestDetailResponse = t.Object({
  pullRequest: PullRequestSchema,
  files: t.Array(PullRequestFileSchema),
  reviews: t.Array(PullRequestReviewSchema),
  comments: t.Array(PullRequestCommentSchema),
  checks: t.Array(PullRequestCheckSchema),
});

const reviewBodySchema = t.Object({
  event: t.Union([t.Literal('APPROVE'), t.Literal('REQUEST_CHANGES'), t.Literal('COMMENT')]),
  body: t.Optional(t.String()),
  commitId: t.Optional(t.String()),
  comments: t.Optional(
    t.Array(
      t.Object({
        path: t.String({ minLength: 1 }),
        line: t.Optional(t.Number({ minimum: 1 })),
        newLine: t.Optional(t.Number({ minimum: 1 })),
        oldLine: t.Optional(t.Number({ minimum: 1 })),
        side: t.Optional(t.Union([t.Literal('LEFT'), t.Literal('RIGHT')])),
        body: t.String({ minLength: 1 }),
      }),
    ),
  ),
});

const ReviewResultResponse = t.Object({
  id: t.Nullable(t.String()),
  state: t.Nullable(t.String()),
  htmlUrl: t.Nullable(t.String()),
});

const mergeBodySchema = t.Object({
  method: t.Union([t.Literal('merge'), t.Literal('squash'), t.Literal('rebase')]),
  commitTitle: t.Optional(t.String()),
  commitMessage: t.Optional(t.String()),
  sha: t.Optional(t.String()),
  deleteBranch: t.Optional(t.Boolean()),
});

const MergeResultResponse = t.Object({
  merged: t.Boolean(),
  sha: t.Nullable(t.String()),
  message: t.Nullable(t.String()),
});

export const pullRequestRoutes = new Elysia({
  name: 'pull-requests',
  detail: { tags: ['Pull Requests'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/pull-requests',
    ({ params, user }) => listWorkspacePullRequests(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: PullRequestListResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List open pull requests across all connected workspace repositories',
        description:
          'Fans out across connected GitHub, Gitea, and Forgejo repositories in the workspace, enriches PRs with linked Flightdeck issues and Beads IDs, and reports per-repository failures gracefully.',
      },
    },
  )
  .get(
    '/workspaces/:workspaceId/pull-requests/:repositoryId/:prNumber',
    ({ params, user }) =>
      getWorkspacePullRequestDetail(
        params.workspaceId,
        requireUser(user),
        params.repositoryId,
        params.prNumber,
      ),
    {
      params: pullRequestParams,
      response: { 200: PullRequestDetailResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Get pull request details, diff files, reviews, comments, and CI checks',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/pull-requests/:repositoryId/:prNumber/review',
    ({ params, body, user }) =>
      reviewWorkspacePullRequest(
        params.workspaceId,
        requireUser(user),
        params.repositoryId,
        params.prNumber,
        body,
      ),
    {
      params: pullRequestParams,
      body: reviewBodySchema,
      response: { 200: ReviewResultResponse, ...commonErrors, ...errors(409, 502) },
      detail: {
        summary: 'Submit a pull request review (approve, request changes, or comment)',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/pull-requests/:repositoryId/:prNumber/merge',
    ({ params, body, user }) =>
      mergeWorkspacePullRequest(
        params.workspaceId,
        requireUser(user),
        params.repositoryId,
        params.prNumber,
        body,
      ),
    {
      params: pullRequestParams,
      body: mergeBodySchema,
      response: { 200: MergeResultResponse, ...commonErrors, ...errors(409, 502) },
      detail: {
        summary: 'Merge a pull request using merge, squash, or rebase',
      },
    },
  );
