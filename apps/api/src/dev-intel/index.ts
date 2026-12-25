import { Elysia } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { accessErrors, commonErrors } from '#shared/responses';
import {
  BindingResponse,
  PullResponse,
  PushResultResponse,
  TelemetryResponse,
  bindingParams,
  pullQuery,
  pushBody,
  telemetryBody,
  upsertBindingBody,
} from './model';
import { getBinding, ingestTelemetry, pullBeads, pushBeads, upsertBinding } from './service';

export { metricsRoutes } from './metrics-routes';
export { multigitRoutes } from './multigit-routes';
export { graphRoutes } from './graph-routes';
export { portfolioRoutes } from './portfolio-routes';
export { boardDefaultsRoutes } from './board-defaults-routes';
export { remoteGitRoutes } from './remote-git-routes';

export const beadsSyncRoutes = new Elysia({ name: 'beads-sync', detail: { tags: ['Beads'] } })
  .use(authContext)
  .post('/beads/bindings', async ({ body, user }) => upsertBinding(requireUser(user).id, body), {
    body: upsertBindingBody,
    response: { 200: BindingResponse, ...commonErrors },
    detail: {
      summary: 'Create or update a Beads repository binding',
      description:
        "Bind a Git repository to an Flightdeck project and store the sync maps used by beads-bridge.",
    },
  })
  .get(
    '/beads/bindings/:bindingId',
    async ({ params, user }) => getBinding(params.bindingId, requireUser(user).id),
    {
      params: bindingParams,
      response: { 200: BindingResponse, ...accessErrors },
      detail: {
        summary: 'Get a Beads repository binding',
        description: 'Read the binding, mappings, and last server-observable sync status.',
      },
    },
  )
  .post(
    '/beads/sync/:bindingId/push',
    async ({ params, body, user }) =>
      pushBeads(params.bindingId, requireUser(user).id, body.beads, body.memories),
    {
      params: bindingParams,
      body: pushBody,
      response: { 200: PushResultResponse, ...commonErrors },
      detail: {
        summary: "Push local Beads into Flightdeck",
        description:
          'Upsert beads with a server-side 3-way merge, project edges, recompute Ready Queue fields, and mirror Beads memories into the project Agent Memory doc.',
      },
    },
  )
  .post(
    '/beads/telemetry/:bindingId',
    async ({ params, body, user }) => ingestTelemetry(params.bindingId, requireUser(user).id, body),
    {
      params: bindingParams,
      body: telemetryBody,
      response: { 200: TelemetryResponse, ...commonErrors },
      detail: {
        summary: 'Ingest Beads repository telemetry',
        description:
          'Insert commit and related telemetry events for a binding. Duplicate keys are skipped.',
      },
    },
  )
  .get(
    '/beads/sync/:bindingId/pull',
    async ({ params, query, user }) =>
      pullBeads(params.bindingId, requireUser(user).id, query.sinceRev),
    {
      params: bindingParams,
      query: pullQuery,
      response: { 200: PullResponse, ...accessErrors },
      detail: {
        summary: "Pull Flightdeck changes for a Beads binding",
        description:
          'Return linked issues changed since the last sync, unlinked project issues when remote-create is on, and orphaned links.',
      },
    },
  );
