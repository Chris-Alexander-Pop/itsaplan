import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type HttpToolMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface HttpTool {
  id: number;
  workspaceId: number;
  teamId: number | null;
  name: string;
  slug: string;
  description: string;
  method: HttpToolMethod;
  urlTemplate: string;
  templateParams: string[];
  headerKeys: string[];
  hasHeaders: boolean;
  inputSchema: Record<string, unknown>;
  timeoutMs: number;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HttpToolInput {
  teamId?: number | null;
  name: string;
  slug?: string;
  description?: string;
  method: HttpToolMethod;
  urlTemplate: string;
  headers?: Record<string, string> | null;
  inputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface TestHttpToolInput {
  params?: Record<string, unknown>;
  body?: unknown;
  overrideHeaders?: Record<string, string>;
}

export interface TestHttpToolResult {
  ok: boolean;
  status: number | null;
  statusText: string;
  latencyMs: number;
  url: string;
  method: HttpToolMethod;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  error?: string;
}

export const httpToolsKey = (workspaceId: number, teamId?: number) =>
  teamId != null ? (['http-tools', workspaceId, teamId] as const) : (['http-tools', workspaceId] as const);

export const listHttpTools = (workspaceId: number, teamId?: number) => {
  const qs = teamId != null ? `?teamId=${teamId}` : '';
  return request<HttpTool[]>(`/workspaces/${workspaceId}/http-tools${qs}`);
};

export const createHttpTool = (workspaceId: number, input: HttpToolInput) =>
  request<HttpTool>(`/workspaces/${workspaceId}/http-tools`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const updateHttpTool = (
  workspaceId: number,
  toolId: number,
  patch: Partial<HttpToolInput>,
) =>
  request<HttpTool>(`/workspaces/${workspaceId}/http-tools/${toolId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });

export const deleteHttpTool = (workspaceId: number, toolId: number) =>
  request<void>(`/workspaces/${workspaceId}/http-tools/${toolId}`, {
    method: 'DELETE',
  });

export const testHttpTool = (workspaceId: number, toolId: number, input: TestHttpToolInput) =>
  request<TestHttpToolResult>(`/workspaces/${workspaceId}/http-tools/${toolId}/test`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export function useHttpToolsQuery(workspaceId: number, teamId?: number) {
  return useQuery({
    queryKey: httpToolsKey(workspaceId, teamId),
    queryFn: () => listHttpTools(workspaceId, teamId),
  });
}

export function useCreateHttpToolMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: HttpToolInput) => createHttpTool(workspaceId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['http-tools', workspaceId] }),
  });
}

export function useUpdateHttpToolMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ toolId, patch }: { toolId: number; patch: Partial<HttpToolInput> }) =>
      updateHttpTool(workspaceId, toolId, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['http-tools', workspaceId] }),
  });
}

export function useDeleteHttpToolMutation(workspaceId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (toolId: number) => deleteHttpTool(workspaceId, toolId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['http-tools', workspaceId] }),
  });
}

export function useTestHttpToolMutation(workspaceId: number) {
  return useMutation({
    mutationFn: ({ toolId, input }: { toolId: number; input: TestHttpToolInput }) =>
      testHttpTool(workspaceId, toolId, input),
  });
}
