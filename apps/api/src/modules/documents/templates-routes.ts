import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { noContent } from '#shared/http';
import { commonErrors, errors } from '#shared/responses';
import {
  createDocumentTemplate,
  deleteDocumentTemplate,
  listDocumentTemplates,
  updateDocumentTemplate,
} from './templates-service';

const workspaceParams = t.Object({ workspaceId: t.Numeric() });
const templateParams = t.Object({ workspaceId: t.Numeric(), templateId: t.Numeric() });

const TemplateCategorySchema = t.Union([
  t.Literal('engineering'),
  t.Literal('rfc'),
  t.Literal('postmortem'),
  t.Literal('runbook'),
  t.Literal('meeting'),
  t.Literal('general'),
]);

const DocumentTemplateSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Nullable(t.Number()),
  title: t.String(),
  description: t.String(),
  icon: t.Nullable(t.String()),
  category: TemplateCategorySchema,
  content: t.String(),
  createdBy: t.Nullable(t.String()),
  isBuiltIn: t.Boolean(),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const createTemplateBody = t.Object({
  projectId: t.Optional(t.Nullable(t.Integer())),
  title: t.String({ minLength: 1, maxLength: 160 }),
  description: t.Optional(t.String({ maxLength: 1000 })),
  icon: t.Optional(t.Nullable(t.String({ maxLength: 64 }))),
  category: t.Optional(TemplateCategorySchema),
  content: t.Optional(t.String()),
});

const updateTemplateBody = t.Partial(createTemplateBody);

export const documentTemplateRoutes = new Elysia({
  name: 'document-templates',
  detail: { tags: ['Documents'] },
})
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/document-templates',
    async ({ params, query, user }) =>
      listDocumentTemplates(
        params.workspaceId,
        requireUser(user).id,
        query.projectId != null ? Number(query.projectId) : undefined,
      ),
    {
      params: workspaceParams,
      query: t.Object({ projectId: t.Optional(t.Numeric()) }),
      response: { 200: t.Array(DocumentTemplateSchema), ...errors(400, 401, 403) },
      detail: {
        summary: 'List workspace document templates (includes built-in starters when empty)',
      },
    },
  )
  .post(
    '/workspaces/:workspaceId/document-templates',
    async ({ params, body, user, set }) => {
      set.status = 201;
      return createDocumentTemplate(params.workspaceId, requireUser(user).id, body);
    },
    {
      params: workspaceParams,
      body: createTemplateBody,
      response: { 201: DocumentTemplateSchema, ...commonErrors },
      detail: { summary: 'Create a workspace document template' },
    },
  )
  .patch(
    '/workspaces/:workspaceId/document-templates/:templateId',
    async ({ params, body, user }) =>
      updateDocumentTemplate(params.workspaceId, params.templateId, requireUser(user).id, body),
    {
      params: templateParams,
      body: updateTemplateBody,
      response: { 200: DocumentTemplateSchema, ...commonErrors },
      detail: { summary: 'Update a workspace document template' },
    },
  )
  .delete(
    '/workspaces/:workspaceId/document-templates/:templateId',
    async ({ params, user }) => {
      await deleteDocumentTemplate(params.workspaceId, params.templateId, requireUser(user).id);
      return noContent();
    },
    {
      params: templateParams,
      response: { 204: t.Void(), ...commonErrors },
      detail: { summary: 'Delete a workspace document template' },
    },
  );
