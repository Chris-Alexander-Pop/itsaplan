import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type IntakeFieldType =
  | 'text'
  | 'textarea'
  | 'email'
  | 'number'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'url'
  | 'date';

export interface IntakeFormField {
  name: string;
  label: string;
  type: IntakeFieldType;
  required?: boolean;
  placeholder?: string;
  description?: string;
  options?: string[];
  mapTo?: 'title' | 'description' | 'priority' | null;
}

export interface IntakeForm {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string | null;
  projectName: string | null;
  slug: string;
  title: string;
  description: string;
  fields: IntakeFormField[];
  defaultColumnId: number | null;
  defaultPriority: string | null;
  defaultLabels: string[];
  isPublic: boolean;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FormSubmissionItem {
  issueId: number;
  key: string;
  projectId: number;
  projectKey: string;
  projectName: string;
  title: string;
  priority: string | null;
  columnName: string;
  stateType: string;
  formSlug: string | null;
  createdByUserId: string | null;
  isMine: boolean;
  createdAt: string;
}

export interface UpsertFormInput {
  projectId: number;
  slug?: string;
  title: string;
  description?: string;
  fields?: IntakeFormField[];
  defaultColumnId?: number | null;
  defaultPriority?: string | null;
  defaultLabels?: string[];
  isPublic?: boolean;
  enabled?: boolean;
}

export interface SubmitFormResponse {
  formId: number;
  formSlug: string;
  issue: {
    id: number;
    sequenceNumber: number;
    key: string;
    projectId: number;
    projectKey: string;
    columnId: number;
    title: string;
    priority: string | null;
    createdAt: string;
  };
}

export const formsQueryKeys = {
  all: (workspaceId: number) => ['intake-forms', workspaceId] as const,
  submissions: (workspaceId: number) => ['intake-forms', workspaceId, 'submissions'] as const,
};

export function listForms(workspaceId: number) {
  return request<IntakeForm[]>(`/workspaces/${workspaceId}/forms`);
}

export function listFormSubmissions(workspaceId: number, limit = 50) {
  return request<FormSubmissionItem[]>(
    `/workspaces/${workspaceId}/forms/submissions?limit=${limit}`,
  );
}

export function createForm(workspaceId: number, input: UpsertFormInput) {
  return request<IntakeForm>(`/workspaces/${workspaceId}/forms`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateForm(
  workspaceId: number,
  formId: number,
  patch: Partial<UpsertFormInput>,
) {
  return request<IntakeForm>(`/workspaces/${workspaceId}/forms/${formId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteForm(workspaceId: number, formId: number) {
  return request<void>(`/workspaces/${workspaceId}/forms/${formId}`, {
    method: 'DELETE',
  });
}

export function submitForm(
  workspaceId: number,
  slug: string,
  values: Record<string, unknown>,
) {
  return request<SubmitFormResponse>(
    `/workspaces/${workspaceId}/forms/${encodeURIComponent(slug)}/submit`,
    {
      method: 'POST',
      body: JSON.stringify({ values }),
    },
  );
}

export function useIntakeFormsQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: formsQueryKeys.all(workspaceId ?? 0),
    queryFn: () => listForms(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function useFormSubmissionsQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: formsQueryKeys.submissions(workspaceId ?? 0),
    queryFn: () => listFormSubmissions(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function useCreateFormMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertFormInput) => createForm(workspaceId!, input),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: formsQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useUpdateFormMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ formId, patch }: { formId: number; patch: Partial<UpsertFormInput> }) =>
      updateForm(workspaceId!, formId, patch),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: formsQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useDeleteFormMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (formId: number) => deleteForm(workspaceId!, formId),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: formsQueryKeys.all(workspaceId) });
      }
    },
  });
}

export function useSubmitFormMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, values }: { slug: string; values: Record<string, unknown> }) =>
      submitForm(workspaceId!, slug, values),
    onSuccess: () => {
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: formsQueryKeys.submissions(workspaceId) });
      }
    },
  });
}
