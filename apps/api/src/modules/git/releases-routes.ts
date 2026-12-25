import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  draftRepositoryReleaseNotes,
  getRepositoryReleaseDetail,
  listWorkspaceReleasesOverview,
  publishRepositoryRelease,
} from './releases';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const repoParams = t.Object({
  workspaceId: t.Numeric(),
  repositoryId: t.Numeric(),
});

const ReleaseAuthorSchema = t.Object({
  login: t.String(),
  avatarUrl: t.Nullable(t.String()),
});

const ProviderReleaseSchema = t.Object({
  id: t.String(),
  tagName: t.String(),
  name: t.String(),
  body: t.String(),
  draft: t.Boolean(),
  prerelease: t.Boolean(),
  targetCommitish: t.Nullable(t.String()),
  htmlUrl: t.String(),
  createdAt: t.String(),
  publishedAt: t.Nullable(t.String()),
  author: t.Nullable(ReleaseAuthorSchema),
});

const ReleaseCommitSchema = t.Object({
  sha: t.String(),
  message: t.String(),
  author: t.String(),
  date: t.String(),
});

const ReleaseIssueSchema = t.Object({
  id: t.Optional(t.Number()),
  identifier: t.String(),
  title: t.String(),
  type: t.Optional(t.Nullable(t.String())),
  beadId: t.Optional(t.Nullable(t.String())),
  projectRef: t.Optional(t.String()),
  sequenceNumber: t.Optional(t.Number()),
  updatedAt: t.Optional(t.String()),
});

const ReleasePrSchema = t.Object({
  number: t.Number(),
  title: t.String(),
  url: t.Optional(t.Nullable(t.String())),
});

const WorkspaceReleaseOverviewItemSchema = t.Object({
  repositoryId: t.Number(),
  repositoryFullName: t.String(),
  webUrl: t.String(),
  provider: t.String(),
  projectId: t.Number(),
  projectKey: t.String(),
  projectRef: t.String(),
  projectName: t.String(),
  defaultBranch: t.String(),
  latestRelease: t.Nullable(ProviderReleaseSchema),
  unreleasedCommitCount: t.Number(),
  unreleasedClosedIssueCount: t.Number(),
  suggestedNextTag: t.String(),
  suggestedBump: t.Union([t.Literal('patch'), t.Literal('minor'), t.Literal('major')]),
  readyToRelease: t.Boolean(),
  error: t.Nullable(t.String()),
});

const WorkspaceReleasesOverviewResponse = t.Object({
  repositories: t.Array(WorkspaceReleaseOverviewItemSchema),
  fetchedAt: t.String(),
});

const RepositoryReleaseDetailResponse = t.Object({
  repository: t.Object({
    repositoryId: t.Number(),
    repositoryFullName: t.String(),
    webUrl: t.String(),
    provider: t.String(),
    projectId: t.Number(),
    projectKey: t.String(),
    projectRef: t.String(),
    projectName: t.String(),
    defaultBranch: t.String(),
  }),
  releases: t.Array(ProviderReleaseSchema),
  latestRelease: t.Nullable(ProviderReleaseSchema),
  unreleasedCommits: t.Array(ReleaseCommitSchema),
  aheadBy: t.Number(),
  closedIssues: t.Array(ReleaseIssueSchema),
  mergedPrs: t.Array(ReleasePrSchema),
  suggestedNextTag: t.String(),
  suggestedBump: t.Union([t.Literal('patch'), t.Literal('minor'), t.Literal('major')]),
  draftNotes: t.String(),
  fetchedAt: t.String(),
});

const DraftNotesBody = t.Object({
  tagName: t.Optional(t.String()),
  targetBranch: t.Optional(t.String()),
});

const DraftNotesResponse = t.Object({
  tagName: t.String(),
  previousTag: t.Nullable(t.String()),
  markdown: t.String(),
});

const PublishReleaseBody = t.Object({
  tagName: t.String({ minLength: 1 }),
  name: t.String({ minLength: 1 }),
  body: t.String(),
  targetCommitish: t.Optional(t.String()),
  draft: t.Optional(t.Boolean()),
  prerelease: t.Optional(t.Boolean()),
});

export const releaseRoutes = new Elysia({
  name: 'releases',
  detail: { tags: ['Releases'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/releases',
    ({ params, user }) => listWorkspaceReleasesOverview(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: WorkspaceReleasesOverviewResponse, ...errors(400, 401, 403) },
      detail: {
        summary: 'List release overview across connected repositories in a workspace',
      },
    },
  )
  .get(
    '/workspaces/:workspaceId/releases/:repositoryId',
    ({ params, user }) =>
      getRepositoryReleaseDetail(params.workspaceId, params.repositoryId, requireUser(user)),
    {
      params: repoParams,
      response: { 200: RepositoryReleaseDetailResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Get release history, unreleased commits, closed issues, and draft notes for a repository',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/releases/:repositoryId/draft-notes',
    ({ params, body, user }) =>
      draftRepositoryReleaseNotes(params.workspaceId, params.repositoryId, requireUser(user), body),
    {
      params: repoParams,
      body: DraftNotesBody,
      response: { 200: DraftNotesResponse, ...commonErrors, ...errors(502) },
      detail: {
        summary: 'Auto-generate Markdown release notes for a repository release',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/releases/:repositoryId',
    ({ params, body, user }) =>
      publishRepositoryRelease(params.workspaceId, params.repositoryId, requireUser(user), body),
    {
      params: repoParams,
      body: PublishReleaseBody,
      response: { 200: ProviderReleaseSchema, ...commonErrors, ...errors(409, 502) },
      detail: {
        summary: 'Publish a release and tag on the remote Git provider',
      },
    },
  );
