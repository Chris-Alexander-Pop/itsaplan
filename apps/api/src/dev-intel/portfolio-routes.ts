import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import { bulkUpsertProjectMeta, upsertProjectMeta } from './project-meta';
import { getWorkspaceRepoSummaries, refreshRepoSummary } from './summaries';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const projectParams = t.Object({
  projectId: t.Numeric(),
});

const refreshSummaryBody = t.Optional(
  t.Object({
    useLlm: t.Optional(t.Boolean()),
  }),
);

const projectMetaPatchFields = {
  priority: t.Optional(t.Integer({ minimum: 0, maximum: 4 })),
  deadlineAt: t.Optional(t.Union([t.String(), t.Null()])),
  groupName: t.Optional(t.Union([t.String(), t.Null()])),
  tags: t.Optional(t.Array(t.String())),
  isPinned: t.Optional(t.Boolean()),
};

const updateMetaBody = t.Object(projectMetaPatchFields);

const bulkUpdateMetaBody = t.Object({
  projectIds: t.Optional(t.Array(t.Integer({ minimum: 1 }))),
  ...projectMetaPatchFields,
});

const RepoSummaryNextTaskSchema = t.Object({
  issueId: t.Number(),
  identifier: t.String(),
  title: t.String(),
  projectRef: t.String(),
  sequenceNumber: t.Number(),
  beadId: t.Union([t.String(), t.Null()]),
  claimCommand: t.Union([t.String(), t.Null()]),
  score: t.Number(),
  rankReasons: t.Array(t.String()),
});

const RepoSummarySchema = t.Object({
  projectId: t.Number(),
  projectName: t.String(),
  projectRef: t.String(),
  sourceKey: t.String(),
  generatedAt: t.String(),
  generationMode: t.Union([t.Literal('deterministic'), t.Literal('llm')]),
  latestWorkText: t.String(),
  whatsNextText: t.String(),
  commits7d: t.Object({
    count: t.Number(),
    insertions: t.Number(),
    deletions: t.Number(),
    topSubjects: t.Array(t.String()),
  }),
  recentlyClosed: t.Object({
    count: t.Number(),
    items: t.Array(
      t.Object({
        issueId: t.Number(),
        identifier: t.String(),
        title: t.String(),
        beadId: t.Union([t.String(), t.Null()]),
        closedAt: t.String(),
      }),
    ),
  }),
  prs: t.Object({
    openCount: t.Number(),
    mergedCount7d: t.Number(),
    items: t.Array(
      t.Object({
        number: t.Union([t.Number(), t.Null()]),
        title: t.String(),
        state: t.String(),
        url: t.Union([t.String(), t.Null()]),
        sourceBranch: t.Union([t.String(), t.Null()]),
        updatedAt: t.String(),
      }),
    ),
  }),
  lastAgentRun: t.Union([
    t.Object({
      id: t.Number(),
      status: t.String(),
      error: t.Union([t.String(), t.Null()]),
      createdAt: t.String(),
      finishedAt: t.Union([t.String(), t.Null()]),
    }),
    t.Null(),
  ]),
  nextTasks: t.Array(RepoSummaryNextTaskSchema),
});

const RepoSummaryWithMetaSchema = t.Object({
  projectId: t.Number(),
  projectRef: t.String(),
  projectName: t.String(),
  teamId: t.Number(),
  priority: t.Number(),
  deadlineAt: t.Union([t.String(), t.Null()]),
  groupName: t.Union([t.String(), t.Null()]),
  tags: t.Array(t.String()),
  isPinned: t.Boolean(),
  summary: RepoSummarySchema,
});

const ProjectMetaResponse = t.Object({
  projectId: t.Number(),
  workspaceId: t.Number(),
  priority: t.Number(),
  deadlineAt: t.Union([t.String(), t.Null()]),
  groupName: t.Union([t.String(), t.Null()]),
  tags: t.Array(t.String()),
  isPinned: t.Boolean(),
  defaultBoardView: t.Union([t.Record(t.String(), t.Unknown()), t.Null()]),
  latestSummary: t.Record(t.String(), t.Unknown()),
  updatedAt: t.String(),
});

export const portfolioRoutes = new Elysia({
  name: 'dev-intel-portfolio',
  detail: { tags: ['Dev intel'] },
})
  .use(authContext)
  .get(
    '/dev-intel/workspaces/:workspaceId/summaries',
    async ({ params, user }) => getWorkspaceRepoSummaries(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: {
        200: t.Object({ summaries: t.Array(RepoSummaryWithMetaSchema) }),
        ...errors(400, 401, 403),
      },
      detail: {
        summary: 'List per-repo Latest Work & What\'s Next summaries',
        description:
          'Returns cached or freshly computed deterministic 7-day digests and top unblocked next tasks for each readable project in the workspace.',
      },
    },
  )
  .post(
    '/dev-intel/projects/:projectId/summary/refresh',
    async ({ params, body, user }) =>
      refreshRepoSummary(params.projectId, requireUser(user).id, { useLlm: body?.useLlm }),
    {
      params: projectParams,
      body: refreshSummaryBody,
      response: { 200: RepoSummaryWithMetaSchema, ...commonErrors },
      detail: {
        summary: 'Refresh a project\'s Latest Work & What\'s Next summary',
        description:
          'Recomputes the deterministic summary and caches it. When useLlm is true and the team has an AI provider configured, synthesizes a short narrative with graceful fallback.',
      },
    },
  )
  .patch(
    '/dev-intel/projects/:projectId/meta',
    async ({ params, body, user }) =>
      upsertProjectMeta(params.projectId, requireUser(user).id, body),
    {
      params: projectParams,
      body: updateMetaBody,
      response: { 200: ProjectMetaResponse, ...commonErrors },
      detail: {
        summary: 'Update project portfolio metadata',
        description:
          'Inline update for project priority (0..4), deadline, group, tags, and pin status.',
      },
    },
  )
  .post(
    '/dev-intel/projects/:projectId/meta/bulk',
    async ({ params, body, user }) => {
      const { projectIds, ...patch } = body;
      const targets = projectIds && projectIds.length > 0 ? projectIds : [params.projectId];
      const updated = await bulkUpsertProjectMeta(targets, requireUser(user).id, patch);
      return { updated };
    },
    {
      params: projectParams,
      body: bulkUpdateMetaBody,
      response: {
        200: t.Object({ updated: t.Array(ProjectMetaResponse) }),
        ...commonErrors,
      },
      detail: {
        summary: 'Bulk update portfolio metadata across multiple projects',
        description:
          'Apply priority, deadline, group, tags, or pin updates to one or more projects in a single call.',
      },
    },
  );
