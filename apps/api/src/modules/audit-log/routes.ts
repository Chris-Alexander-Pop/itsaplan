import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { commonErrors, errors } from '#shared/responses';
import {
  createAuditLogEntry,
  listAuditLogs,
  type AuditActorKind,
} from './service';

const workspaceParams = t.Object({ workspaceId: t.Numeric() });

const ActorKindSchema = t.Union([t.Literal('human'), t.Literal('agent'), t.Literal('system')]);

const AuditLogEntrySchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  actorUserId: t.Nullable(t.String()),
  actorName: t.Nullable(t.String()),
  actorKind: ActorKindSchema,
  action: t.String(),
  resourceType: t.String(),
  resourceId: t.Nullable(t.String()),
  summary: t.Nullable(t.String()),
  metadata: t.Record(t.String(), t.Unknown()),
  occurredAt: t.String(),
});

const AuditLogListSchema = t.Object({
  items: t.Array(AuditLogEntrySchema),
  total: t.Number(),
  limit: t.Number(),
  offset: t.Number(),
  facets: t.Object({
    actions: t.Array(t.String()),
    resourceTypes: t.Array(t.String()),
  }),
});

const listAuditLogQuery = t.Object({
  action: t.Optional(t.String()),
  resourceType: t.Optional(t.String()),
  actorKind: t.Optional(t.String()),
  q: t.Optional(t.String()),
  limit: t.Optional(t.Numeric()),
  offset: t.Optional(t.Numeric()),
});

const createAuditLogBody = t.Object({
  action: t.String({ minLength: 1, maxLength: 120 }),
  resourceType: t.String({ minLength: 1, maxLength: 120 }),
  resourceId: t.Optional(t.Nullable(t.String({ maxLength: 200 }))),
  summary: t.Optional(t.Nullable(t.String({ maxLength: 1000 }))),
  actorKind: t.Optional(ActorKindSchema),
  actorName: t.Optional(t.Nullable(t.String({ maxLength: 160 }))),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
});

export const auditLogRoutes = new Elysia({
  name: 'audit-log',
  detail: { tags: ['Audit Log'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/audit-log',
    async ({ params, query, user }) =>
      listAuditLogs(params.workspaceId, requireUser(user).id, {
        action: query.action,
        resourceType: query.resourceType,
        actorKind: query.actorKind,
        q: query.q,
        limit: query.limit,
        offset: query.offset,
      }),
    {
      params: workspaceParams,
      query: listAuditLogQuery,
      response: { 200: AuditLogListSchema, ...errors(400, 401, 403) },
      detail: { summary: 'List paginated workspace audit log entries with filter facets' },
    },
  )
  .post(
    '/workspaces/:workspaceId/audit-log',
    async ({ params, body, user, set }) => {
      const current = requireUser(user);
      set.status = 201;
      return createAuditLogEntry(
        params.workspaceId,
        {
          id: current.id,
          name: (current as { name?: string | null }).name ?? null,
          email: current.email,
        },
        {
          ...body,
          actorKind: body.actorKind as AuditActorKind | undefined,
        },
      );
    },
    {
      params: workspaceParams,
      body: createAuditLogBody,
      response: { 201: AuditLogEntrySchema, ...commonErrors },
      detail: { summary: 'Record a custom or system audit log event in a workspace' },
    },
  );
