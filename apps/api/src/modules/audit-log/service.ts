import { db } from '@repo/db';
import { auditLogs } from '@repo/db/dev-intel';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';

export const ACTOR_KINDS = ['human', 'agent', 'system'] as const;
export type AuditActorKind = (typeof ACTOR_KINDS)[number];

export interface AuditLogEntryDto {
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
  items: AuditLogEntryDto[];
  total: number;
  limit: number;
  offset: number;
  facets: {
    actions: string[];
    resourceTypes: string[];
  };
}

export interface RawAuditFilters {
  action?: string;
  resourceType?: string;
  actorKind?: string;
  q?: string;
  limit?: number | string;
  offset?: number | string;
}

export interface NormalizedAuditFilters {
  action: string | null;
  resourceType: string | null;
  actorKind: AuditActorKind | null;
  q: string | null;
  limit: number;
  offset: number;
}

export interface RecordAuditEventInput {
  workspaceId: number;
  actorUserId?: string | null;
  actorName?: string | null;
  actorKind?: AuditActorKind;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  summary?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
}

const VALID_ACTOR_KINDS = new Set<string>(ACTOR_KINDS);
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Normalizes query parameters for listing workspace audit logs. */
export function normalizeAuditFilters(raw: RawAuditFilters = {}): NormalizedAuditFilters {
  const clean = (v: string | undefined): string | null => {
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const rawActor = clean(raw.actorKind);
  const actorKind: AuditActorKind | null =
    rawActor && VALID_ACTOR_KINDS.has(rawActor) ? (rawActor as AuditActorKind) : null;

  const parsedLimit = raw.limit !== undefined ? Number(raw.limit) : DEFAULT_LIMIT;
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(MAX_LIMIT, Math.trunc(parsedLimit)))
    : DEFAULT_LIMIT;

  const parsedOffset = raw.offset !== undefined ? Number(raw.offset) : 0;
  const offset = Number.isFinite(parsedOffset) ? Math.max(0, Math.trunc(parsedOffset)) : 0;

  return {
    action: clean(raw.action),
    resourceType: clean(raw.resourceType),
    actorKind,
    q: clean(raw.q),
    limit,
    offset,
  };
}

/** Escapes a single CSV cell per RFC 4180, quoting when needed. */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADERS = [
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
] as const;

/** Serializes audit log entries into RFC 4180 CSV text. */
export function formatAuditCsv(entries: AuditLogEntryDto[]): string {
  const lines = [CSV_HEADERS.join(',')];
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

function mapAuditRow(row: typeof auditLogs.$inferSelect): AuditLogEntryDto {
  const actorKind: AuditActorKind = VALID_ACTOR_KINDS.has(row.actorKind)
    ? (row.actorKind as AuditActorKind)
    : 'human';
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    actorUserId: row.actorUserId,
    actorName: row.actorName,
    actorKind,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    summary: row.summary,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    occurredAt: iso(row.occurredAt),
  };
}

async function assertWorkspaceMember(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You do not have access to this workspace');
  }
}

/**
 * Best-effort helper for other modules to record workspace audit log events
 * without failing the primary operation if logging encounters an error.
 */
export async function recordAuditEvent(entry: RecordAuditEventInput): Promise<AuditLogEntryDto | null> {
  try {
    const actorKind: AuditActorKind =
      entry.actorKind && VALID_ACTOR_KINDS.has(entry.actorKind) ? entry.actorKind : 'human';
    const [row] = await db
      .insert(auditLogs)
      .values({
        workspaceId: entry.workspaceId,
        actorUserId: entry.actorUserId ?? null,
        actorName: entry.actorName ?? null,
        actorKind,
        action: entry.action.trim(),
        resourceType: entry.resourceType.trim(),
        resourceId: entry.resourceId ?? null,
        summary: entry.summary ?? null,
        metadata: entry.metadata ?? {},
        occurredAt: entry.occurredAt ?? new Date(),
      })
      .returning();
    return row ? mapAuditRow(row) : null;
  } catch (err) {
    console.warn('[audit-log] failed to record audit event:', err);
    return null;
  }
}

export async function listAuditLogs(
  workspaceId: number,
  userId: string,
  rawFilters: RawAuditFilters = {},
): Promise<AuditLogListResponse> {
  await assertWorkspaceMember(workspaceId, userId);
  const filters = normalizeAuditFilters(rawFilters);

  const conditions: SQL[] = [eq(auditLogs.workspaceId, workspaceId)];
  if (filters.action) {
    conditions.push(eq(auditLogs.action, filters.action));
  }
  if (filters.resourceType) {
    conditions.push(eq(auditLogs.resourceType, filters.resourceType));
  }
  if (filters.actorKind) {
    conditions.push(eq(auditLogs.actorKind, filters.actorKind));
  }
  if (filters.q) {
    const pattern = `%${filters.q.replace(/[%_\\]/g, '\\$&')}%`;
    const searchClause = or(
      ilike(auditLogs.action, pattern),
      ilike(auditLogs.resourceType, pattern),
      ilike(auditLogs.resourceId, pattern),
      ilike(auditLogs.actorName, pattern),
      ilike(auditLogs.summary, pattern),
    );
    if (searchClause) conditions.push(searchClause);
  }

  const whereClause = and(...conditions);

  const [rows, countRows, actionRows, resourceTypeRows] = await Promise.all([
    db
      .select()
      .from(auditLogs)
      .where(whereClause)
      .orderBy(desc(auditLogs.occurredAt), desc(auditLogs.id))
      .limit(filters.limit)
      .offset(filters.offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(whereClause),
    db
      .selectDistinct({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId))
      .orderBy(auditLogs.action),
    db
      .selectDistinct({ resourceType: auditLogs.resourceType })
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId))
      .orderBy(auditLogs.resourceType),
  ]);

  return {
    items: rows.map(mapAuditRow),
    total: Number(countRows[0]?.count ?? 0),
    limit: filters.limit,
    offset: filters.offset,
    facets: {
      actions: actionRows.map((r) => r.action),
      resourceTypes: resourceTypeRows.map((r) => r.resourceType),
    },
  };
}

export async function createAuditLogEntry(
  workspaceId: number,
  user: { id: string; name?: string | null; email?: string | null },
  input: {
    action: string;
    resourceType: string;
    resourceId?: string | null;
    summary?: string | null;
    actorKind?: AuditActorKind;
    actorName?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<AuditLogEntryDto> {
  await assertWorkspaceMember(workspaceId, user.id);

  const action = input.action.trim();
  const resourceType = input.resourceType.trim();
  if (!action || !resourceType) {
    throw new HttpError(400, 'Both action and resourceType are required');
  }

  const actorKind: AuditActorKind =
    input.actorKind && VALID_ACTOR_KINDS.has(input.actorKind) ? input.actorKind : 'human';
  const [row] = await db
    .insert(auditLogs)
    .values({
      workspaceId,
      actorUserId: actorKind === 'human' ? user.id : null,
      actorName: input.actorName?.trim() || user.name || user.email || null,
      actorKind,
      action,
      resourceType,
      resourceId: input.resourceId?.trim() || null,
      summary: input.summary?.trim() || null,
      metadata: input.metadata ?? {},
    })
    .returning();

  return mapAuditRow(row);
}
