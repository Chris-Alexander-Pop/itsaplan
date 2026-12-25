import { useQuery } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type AuditActorKind = 'human' | 'agent' | 'system';

export interface AuditLogEntry {
  id: number;
  workspaceId: number;
  actorUserId: string | null;
  actorName: string | null;
  actorKind: AuditActorKind;
  action: string;
  resourceType: string;
  resourceId: string | null;
  summary: string | null;
  metadata: Record<string, unknown>;
  occurredAt: string;
}

export interface AuditLogListResponse {
  items: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
  facets: {
    actions: string[];
    resourceTypes: string[];
  };
}

export interface AuditLogFilters {
  action?: string;
  resourceType?: string;
  actorKind?: AuditActorKind | 'all';
  q?: string;
  limit?: number;
  offset?: number;
}

export const auditLogsKey = (workspaceId: number, filters: AuditLogFilters) =>
  ['audit-log', workspaceId, filters] as const;

export function listAuditLogs(workspaceId: number, filters: AuditLogFilters = {}) {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.resourceType) params.set('resourceType', filters.resourceType);
  if (filters.actorKind && filters.actorKind !== 'all') params.set('actorKind', filters.actorKind);
  if (filters.q?.trim()) params.set('q', filters.q.trim());
  params.set('limit', String(filters.limit ?? 50));
  params.set('offset', String(filters.offset ?? 0));
  return request<AuditLogListResponse>(`/workspaces/${workspaceId}/audit-log?${params.toString()}`);
}

export function useAuditLogsQuery(workspaceId: number, filters: AuditLogFilters) {
  return useQuery({
    queryKey: auditLogsKey(workspaceId, filters),
    queryFn: () => listAuditLogs(workspaceId, filters),
    placeholderData: (prev) => prev,
  });
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str =
    typeof value === 'string'
      ? value
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function auditEntriesToCsv(entries: AuditLogEntry[]): string {
  const headers = [
    'id',
    'occurredAt',
    'actorKind',
    'actorName',
    'actorUserId',
    'action',
    'resourceType',
    'resourceId',
    'summary',
    'metadata',
  ];
  const lines = [headers.join(',')];
  for (const entry of entries) {
    lines.push(
      [
        entry.id,
        entry.occurredAt,
        entry.actorKind,
        entry.actorName ?? '',
        entry.actorUserId ?? '',
        entry.action,
        entry.resourceType,
        entry.resourceId ?? '',
        entry.summary ?? '',
        entry.metadata ?? {},
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\n');
}

export function downloadAuditExport(
  entries: AuditLogEntry[],
  format: 'csv' | 'json',
  workspaceId: number,
) {
  const content =
    format === 'csv' ? auditEntriesToCsv(entries) : JSON.stringify(entries, null, 2);
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  anchor.href = url;
  anchor.download = `workspace-${workspaceId}-audit-log-${stamp}.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
