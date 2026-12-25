import { Elysia, t } from 'elysia';
import { authContext } from '#shared/auth-context';
import { requireUser } from '#shared/access';
import { noContent } from '#shared/http';
import { commonErrors, errors } from '#shared/responses';
import {
  createForm,
  deleteForm,
  listForms,
  listFormSubmissions,
  submitForm,
  updateForm,
} from './service';

const workspaceParams = t.Object({ workspaceId: t.Numeric() });
const formParams = t.Object({ workspaceId: t.Numeric(), formId: t.Numeric() });
const submitParams = t.Object({ workspaceId: t.Numeric(), slug: t.String({ minLength: 1 }) });

const IntakeFormFieldSchema = t.Object({
  name: t.String(),
  label: t.String(),
  type: t.String(),
  required: t.Optional(t.Boolean()),
  placeholder: t.Optional(t.String()),
  description: t.Optional(t.String()),
  options: t.Optional(t.Array(t.String())),
  mapTo: t.Optional(t.Nullable(t.String())),
});

const IntakeFormSchema = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Number(),
  projectKey: t.Nullable(t.String()),
  projectName: t.Nullable(t.String()),
  slug: t.String(),
  title: t.String(),
  description: t.String(),
  fields: t.Array(IntakeFormFieldSchema),
  defaultColumnId: t.Nullable(t.Number()),
  defaultPriority: t.Nullable(t.String()),
  defaultLabels: t.Array(t.String()),
  isPublic: t.Boolean(),
  enabled: t.Boolean(),
  createdBy: t.Nullable(t.String()),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const createFormBody = t.Object({
  projectId: t.Integer(),
  slug: t.Optional(t.String({ maxLength: 80 })),
  title: t.String({ minLength: 1, maxLength: 160 }),
  description: t.Optional(t.String({ maxLength: 2000 })),
  fields: t.Optional(t.Array(t.Record(t.String(), t.Unknown()))),
  defaultColumnId: t.Optional(t.Nullable(t.Integer())),
  defaultPriority: t.Optional(t.Nullable(t.String())),
  defaultLabels: t.Optional(t.Array(t.String())),
  isPublic: t.Optional(t.Boolean()),
  enabled: t.Optional(t.Boolean()),
});

const updateFormBody = t.Partial(createFormBody);

const submitFormBody = t.Object({
  values: t.Record(t.String(), t.Unknown()),
});

const SubmissionItemSchema = t.Object({
  issueId: t.Number(),
  key: t.String(),
  projectId: t.Number(),
  projectKey: t.String(),
  projectName: t.String(),
  title: t.String(),
  priority: t.Nullable(t.String()),
  columnName: t.String(),
  stateType: t.String(),
  formSlug: t.Nullable(t.String()),
  createdByUserId: t.Nullable(t.String()),
  isMine: t.Boolean(),
  createdAt: t.String(),
});

export const intakeFormRoutes = new Elysia({ name: 'intake-forms', detail: { tags: ['Forms'] } })
  .use(authContext)
  .get(
    '/workspaces/:workspaceId/forms',
    async ({ params, user }) => listForms(params.workspaceId, requireUser(user).id),
    {
      params: workspaceParams,
      response: { 200: t.Array(IntakeFormSchema), ...errors(400, 401, 403) },
      detail: { summary: 'List intake forms in a workspace' },
    },
  )
  .get(
    '/workspaces/:workspaceId/forms/submissions',
    async ({ params, query, user }) =>
      listFormSubmissions(
        params.workspaceId,
        requireUser(user).id,
        query.limit ? Number(query.limit) : undefined,
      ),
    {
      params: workspaceParams,
      query: t.Object({ limit: t.Optional(t.Numeric()) }),
      response: { 200: t.Array(SubmissionItemSchema), ...errors(400, 401, 403) },
      detail: { summary: 'List issues submitted through intake forms in a workspace' },
    },
  )
  .post(
    '/workspaces/:workspaceId/forms',
    async ({ params, body, user, set }) => {
      set.status = 201;
      return createForm(params.workspaceId, requireUser(user).id, body);
    },
    {
      params: workspaceParams,
      body: createFormBody,
      response: { 201: IntakeFormSchema, ...commonErrors },
      detail: { summary: 'Create an intake form' },
    },
  )
  .patch(
    '/workspaces/:workspaceId/forms/:formId',
    async ({ params, body, user }) =>
      updateForm(params.workspaceId, params.formId, requireUser(user).id, body),
    {
      params: formParams,
      body: updateFormBody,
      response: { 200: IntakeFormSchema, ...commonErrors },
      detail: { summary: 'Update an intake form' },
    },
  )
  .delete(
    '/workspaces/:workspaceId/forms/:formId',
    async ({ params, user }) => {
      await deleteForm(params.workspaceId, params.formId, requireUser(user).id);
      return noContent();
    },
    {
      params: formParams,
      response: { 204: t.Void(), ...commonErrors },
      detail: { summary: 'Delete an intake form' },
    },
  )
  .post(
    '/workspaces/:workspaceId/forms/:slug/submit',
    async ({ params, body, user, set }) => {
      set.status = 201;
      const current = user ? requireUser(user) : null;
      return submitForm(
        params.workspaceId,
        params.slug,
        body.values,
        current ? { id: current.id, email: current.email, name: (current as { name?: string | null }).name ?? null } : null,
      );
    },
    {
      params: submitParams,
      body: submitFormBody,
      response: {
        201: t.Object({
          formId: t.Number(),
          formSlug: t.String(),
          issue: t.Object({
            id: t.Number(),
            sequenceNumber: t.Number(),
            key: t.String(),
            projectId: t.Number(),
            projectKey: t.String(),
            columnId: t.Number(),
            title: t.String(),
            priority: t.Nullable(t.String()),
            createdAt: t.String(),
          }),
        }),
        ...commonErrors,
      },
      detail: { summary: 'Submit an intake form and create a project issue' },
    },
  );
