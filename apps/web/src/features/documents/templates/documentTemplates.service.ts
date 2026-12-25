import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export const TEMPLATE_CATEGORIES = [
  'engineering',
  'rfc',
  'postmortem',
  'runbook',
  'meeting',
  'general',
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface DocumentTemplate {
  id: number;
  workspaceId: number;
  projectId: number | null;
  title: string;
  description: string;
  icon: string | null;
  category: TemplateCategory;
  content: string;
  createdBy: string | null;
  isBuiltIn: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentTemplateInput {
  projectId?: number | null;
  title: string;
  description?: string;
  icon?: string | null;
  category: TemplateCategory;
  content: string;
}

export interface CreatedDocumentRef {
  id: number;
  title: string;
}

export const documentTemplatesKey = (workspaceId: number, projectId?: number | null) =>
  ['document-templates', workspaceId, projectId ?? 'all'] as const;

export function listDocumentTemplates(workspaceId: number, projectId?: number | null) {
  const qs = projectId != null ? `?projectId=${projectId}` : '';
  return request<DocumentTemplate[]>(`/workspaces/${workspaceId}/document-templates${qs}`);
}

export function createDocumentTemplate(workspaceId: number, input: DocumentTemplateInput) {
  return request<DocumentTemplate>(`/workspaces/${workspaceId}/document-templates`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateDocumentTemplate(
  workspaceId: number,
  templateId: number,
  patch: Partial<DocumentTemplateInput>,
) {
  return request<DocumentTemplate>(`/workspaces/${workspaceId}/document-templates/${templateId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteDocumentTemplate(workspaceId: number, templateId: number) {
  return request<void>(`/workspaces/${workspaceId}/document-templates/${templateId}`, {
    method: 'DELETE',
  });
}

export function createDocumentFromTemplate(params: {
  workspaceId: number;
  projectKey?: string | null;
  title: string;
  content: string;
}) {
  const path = params.projectKey
    ? `/projects/${encodeURIComponent(params.projectKey)}/documents`
    : `/workspaces/${params.workspaceId}/documents`;
  return request<CreatedDocumentRef>(path, {
    method: 'POST',
    body: JSON.stringify({
      title: params.title,
      content: params.content,
    }),
  });
}

export function useDocumentTemplatesQuery(workspaceId: number | undefined, projectId?: number | null) {
  return useQuery({
    queryKey: documentTemplatesKey(workspaceId ?? 0, projectId),
    queryFn: () => listDocumentTemplates(workspaceId!, projectId),
    enabled: Boolean(workspaceId),
  });
}

export function useCreateDocumentTemplateMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DocumentTemplateInput) => createDocumentTemplate(workspaceId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['document-templates', workspaceId] }),
  });
}

export function useUpdateDocumentTemplateMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      templateId,
      patch,
    }: {
      templateId: number;
      patch: Partial<DocumentTemplateInput>;
    }) => updateDocumentTemplate(workspaceId, templateId, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['document-templates', workspaceId] }),
  });
}

export function useDeleteDocumentTemplateMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (templateId: number) => deleteDocumentTemplate(workspaceId, templateId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['document-templates', workspaceId] }),
  });
}

export function useCreateDocumentFromTemplateMutation() {
  return useMutation({
    mutationFn: createDocumentFromTemplate,
  });
}
