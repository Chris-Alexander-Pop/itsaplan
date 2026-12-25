import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  getProjectBoardDefaults,
  getWorkspaceBoardDefaults,
  upsertProjectBoardDefaults,
  upsertWorkspaceBoardDefaults,
} from './board-defaults';

const workspaceParams = t.Object({
  workspaceId: t.Numeric(),
});

const projectParams = t.Object({
  projectId: t.Numeric(),
});

const BoardViewPatchSchema = t.Object({
  layout: t.Optional(t.String()),
  groupBy: t.Optional(t.String()),
  sortBy: t.Optional(t.String()),
  showEmptyColumns: t.Optional(t.Boolean()),
  hiddenColumns: t.Optional(t.Array(t.String())),
  visibleFields: t.Optional(t.Array(t.String())),
  defaultFilter: t.Optional(t.Record(t.String(), t.Unknown())),
});

const BoardViewEffectiveSchema = t.Object({
  layout: t.String(),
  groupBy: t.String(),
  sortBy: t.String(),
  showEmptyColumns: t.Boolean(),
  hiddenColumns: t.Array(t.String()),
  visibleFields: t.Array(t.String()),
  defaultFilter: t.Record(t.String(), t.Unknown()),
});

const WorkspaceBoardDefaultsResponse = t.Object({
  workspaceId: t.Number(),
  workspaceDefault: t.Union([BoardViewPatchSchema, t.Null()]),
  userDefault: t.Union([BoardViewPatchSchema, t.Null()]),
  effective: BoardViewEffectiveSchema,
  updatedAt: t.Object({
    workspace: t.Union([t.String(), t.Null()]),
    user: t.Union([t.String(), t.Null()]),
  }),
});

const ProjectBoardDefaultsResponse = t.Object({
  projectId: t.Number(),
  workspaceId: t.Number(),
  workspaceDefault: t.Union([BoardViewPatchSchema, t.Null()]),
  userDefault: t.Union([BoardViewPatchSchema, t.Null()]),
  projectOverride: t.Union([BoardViewPatchSchema, t.Null()]),
  effective: BoardViewEffectiveSchema,
  updatedAt: t.Object({
    workspace: t.Union([t.String(), t.Null()]),
    user: t.Union([t.String(), t.Null()]),
    project: t.Union([t.String(), t.Null()]),
  }),
});

const putWorkspaceBoardDefaultsBody = t.Object({
  scope: t.Union([t.Literal('workspace'), t.Literal('user')]),
  config: t.Union([BoardViewPatchSchema, t.Null()]),
});

const putProjectBoardDefaultsBody = t.Object({
  config: t.Union([BoardViewPatchSchema, t.Null()]),
});

export const boardDefaultsRoutes = new Elysia({
  name: 'dev-intel-board-defaults',
  detail: { tags: ['Dev intel'] },
})
  .use(authContext)
  .get(
    '/dev-intel/workspaces/:workspaceId/board-defaults',
    async ({ params, user }) =>
      getWorkspaceBoardDefaults(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: WorkspaceBoardDefaultsResponse, ...errors(400, 401, 403, 404) },
      detail: {
        summary: 'Get workspace, personal, and effective default board view settings',
        description:
          'Returns the workspace default, current user default, and merged effective board view configuration.',
      },
    },
  )
  .put(
    '/dev-intel/workspaces/:workspaceId/board-defaults',
    async ({ params, body, user }) =>
      upsertWorkspaceBoardDefaults(
        params.workspaceId,
        requireUser(user).id,
        body.scope,
        body.config,
      ),
    {
      params: workspaceParams,
      body: putWorkspaceBoardDefaultsBody,
      response: { 200: WorkspaceBoardDefaultsResponse, ...errors(400, 401, 403, 404) },
      detail: {
        summary: 'Set or clear workspace or personal default board view settings',
        description:
          'Upserts board view defaults for the workspace (owner/admin only, user_id = "") or for the current user. Pass config: null to clear.',
      },
    },
  )
  .get(
    '/dev-intel/projects/:projectId/board-defaults',
    async ({ params, user }) => getProjectBoardDefaults(params.projectId, requireUser(user).id),
    {
      params: projectParams,
      response: { 200: ProjectBoardDefaultsResponse, ...commonErrors },
      detail: {
        summary: 'Get effective default board view settings for a project',
        description:
          'Resolves board view defaults with precedence: project override > user default > workspace default > system default.',
      },
    },
  )
  .put(
    '/dev-intel/projects/:projectId/board-defaults',
    async ({ params, body, user }) =>
      upsertProjectBoardDefaults(params.projectId, requireUser(user).id, body.config),
    {
      params: projectParams,
      body: putProjectBoardDefaultsBody,
      response: { 200: ProjectBoardDefaultsResponse, ...commonErrors },
      detail: {
        summary: 'Set or clear a project default board view override',
        description:
          'Stores or clears projectPortfolioMeta.defaultBoardView. Pass config: null to inherit user/workspace defaults.',
      },
    },
  );
