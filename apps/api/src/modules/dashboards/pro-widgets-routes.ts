import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { errors } from '#shared/responses';
import { getProReportWidget, type ProReportWidgetType } from './pro-widgets';

const WidgetTypeSchema = t.Union([
  t.Literal('report_figures'),
  t.Literal('report_compare'),
  t.Literal('report_flow'),
  t.Literal('report_cycle_time'),
  t.Literal('report_stuck'),
  t.Literal('report_time'),
  t.Literal('report_table'),
  t.Literal('report_forecast'),
  t.Literal('roadmap'),
]);

export const proWidgetRoutes = new Elysia({
  name: 'pro-report-widgets',
  detail: { tags: ['Dashboards'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/dashboards/report-widget',
    async ({ params, query, user }) =>
      getProReportWidget(
        params.workspaceId,
        requireUser(user).id,
        query.type as ProReportWidgetType,
        {
          projectId: query.projectId != null ? Number(query.projectId) : null,
          days: query.days != null ? Number(query.days) : 30,
        },
      ),
    {
      params: t.Object({ workspaceId: t.Numeric() }),
      query: t.Object({
        type: WidgetTypeSchema,
        projectId: t.Optional(t.Numeric()),
        days: t.Optional(t.Numeric()),
      }),
      response: {
        200: t.Object({
          type: WidgetTypeSchema,
          workspaceId: t.Number(),
          projectId: t.Nullable(t.Number()),
          days: t.Number(),
          generatedAt: t.String(),
          data: t.Record(t.String(), t.Unknown()),
        }),
        ...errors(400, 401, 403),
      },
      detail: {
        summary: 'Compute live analytics for any Pro report or roadmap widget',
      },
    },
  );
