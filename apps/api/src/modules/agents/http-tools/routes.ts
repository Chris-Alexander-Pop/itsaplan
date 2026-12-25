import { Elysia, t } from 'elysia';
import { requireUser } from '#shared/access';
import { authContext } from '#shared/auth-context';
import { guards } from '#shared/guards';
import { noContent } from '#shared/http';
import { HttpError } from '#shared/lib';
import { commonErrors, errors } from '#shared/responses';
import { workspaceParams } from '#modules/workspaces/model';
import {
  HTTP_TOOL_METHODS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  createHttpTool,
  deleteHttpTool,
  listHttpTools,
  testHttpTool,
  updateHttpTool,
} from './service';

const toolParams = t.Object({
  workspaceId: t.Numeric(),
  toolId: t.Numeric(),
});

const listQuery = t.Object({
  teamId: t.Optional(t.Numeric()),
});

const methodSchema = t.UnionEnum([...HTTP_TOOL_METHODS], { default: undefined });

const HttpToolResponse = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  teamId: t.Nullable(t.Number()),
  name: t.String(),
  slug: t.String(),
  description: t.String(),
  method: t.UnionEnum([...HTTP_TOOL_METHODS]),
  urlTemplate: t.String(),
  templateParams: t.Array(t.String()),
  headerKeys: t.Array(t.String()),
  hasHeaders: t.Boolean(),
  inputSchema: t.Record(t.String(), t.Any()),
  timeoutMs: t.Number(),
  enabled: t.Boolean(),
  createdBy: t.Nullable(t.String()),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const createHttpToolBody = t.Object({
  teamId: t.Optional(t.Nullable(t.Number())),
  name: t.String({ minLength: 1, maxLength: 120 }),
  slug: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
  description: t.Optional(t.String({ maxLength: 1000 })),
  method: t.Optional(methodSchema),
  urlTemplate: t.String({ minLength: 1, maxLength: 2048 }),
  headers: t.Optional(t.Nullable(t.Record(t.String(), t.String()))),
  inputSchema: t.Optional(t.Record(t.String(), t.Any())),
  timeoutMs: t.Optional(t.Integer({ minimum: MIN_TIMEOUT_MS, maximum: MAX_TIMEOUT_MS })),
  enabled: t.Optional(t.Boolean()),
});

const updateHttpToolBody = t.Partial(createHttpToolBody);

const testHttpToolBody = t.Object({
  params: t.Optional(t.Record(t.String(), t.Any())),
  body: t.Optional(t.Any()),
  overrideHeaders: t.Optional(t.Record(t.String(), t.String())),
});

const TestHttpToolResponse = t.Object({
  ok: t.Boolean(),
  status: t.Nullable(t.Number()),
  statusText: t.String(),
  latencyMs: t.Number(),
  url: t.String(),
  method: t.UnionEnum([...HTTP_TOOL_METHODS]),
  headers: t.Record(t.String(), t.String()),
  body: t.String(),
  truncated: t.Boolean(),
  error: t.Optional(t.String()),
});

export const httpToolRoutes = new Elysia({
  name: 'http-tools',
  detail: { tags: ['HTTP Tools'] },
})
  .use(authContext)
  .use(guards)

  .get(
    '/workspaces/:workspaceId/http-tools',
    ({ standing, query }) => listHttpTools(standing.workspaceId, query.teamId),
    {
      workspaceManager: true,
      params: workspaceParams,
      query: listQuery,
      response: { 200: t.Array(HttpToolResponse), ...commonErrors },
      detail: {
        summary: 'List custom HTTP tools',
        description: 'List custom HTTP tools configured for a workspace, optionally filtered by team.',
      },
    },
  )

  .post(
    '/workspaces/:workspaceId/http-tools',
    async ({ standing, user, body, set }) => {
      set.status = 201;
      return createHttpTool(standing.workspaceId, requireUser(user).id, body);
    },
    {
      workspaceManager: true,
      params: workspaceParams,
      body: createHttpToolBody,
      response: { 201: HttpToolResponse, ...commonErrors, ...errors(409) },
      detail: {
        summary: 'Create a custom HTTP tool',
        description: 'Create a custom HTTP tool with URL template interpolation and encrypted headers.',
      },
    },
  )

  .patch(
    '/workspaces/:workspaceId/http-tools/:toolId',
    async ({ standing, params, body }) => {
      const updated = await updateHttpTool(standing.workspaceId, params.toolId, body);
      if (!updated) throw new HttpError(404, 'HTTP tool not found');
      return updated;
    },
    {
      workspaceManager: true,
      params: toolParams,
      body: updateHttpToolBody,
      response: { 200: HttpToolResponse, ...commonErrors, ...errors(409) },
      detail: {
        summary: 'Update a custom HTTP tool',
        description: 'Update a custom HTTP tool. Passing headers replaces encrypted headers; null clears them.',
      },
    },
  )

  .delete(
    '/workspaces/:workspaceId/http-tools/:toolId',
    async ({ standing, params }) => {
      const ok = await deleteHttpTool(standing.workspaceId, params.toolId);
      if (!ok) throw new HttpError(404, 'HTTP tool not found');
      return noContent();
    },
    {
      workspaceManager: true,
      params: toolParams,
      response: { 204: t.Void(), ...commonErrors },
      detail: {
        summary: 'Delete a custom HTTP tool',
        description: 'Delete a custom HTTP tool.',
      },
    },
  )

  .post(
    '/workspaces/:workspaceId/http-tools/:toolId/test',
    ({ standing, params, body }) => testHttpTool(standing.workspaceId, params.toolId, body),
    {
      workspaceManager: true,
      params: toolParams,
      body: testHttpToolBody,
      response: { 200: TestHttpToolResponse, ...commonErrors },
      detail: {
        summary: 'Test an HTTP tool invocation',
        description:
          'Execute an SSRF-safe test request against the tool URL template with parameter interpolation and decrypted headers.',
      },
    },
  );
