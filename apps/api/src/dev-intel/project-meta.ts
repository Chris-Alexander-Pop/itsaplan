import { db, project, team } from '@repo/db';
import { projectPortfolioMeta } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { assertPermission } from '#shared/access';
import { HttpError, iso } from '#shared/lib';

export type ProjectMetaDTO = {
  projectId: number;
  workspaceId: number;
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  defaultBoardView: Record<string, unknown> | null;
  latestSummary: Record<string, unknown>;
  updatedAt: string;
};

export type ProjectMetaPatch = {
  priority?: number;
  deadlineAt?: string | null;
  groupName?: string | null;
  tags?: string[];
  isPinned?: boolean;
  defaultBoardView?: Record<string, unknown> | null;
};

function normalizePriority(priority: number): number {
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
    throw new HttpError(400, 'priority must be an integer between 0 and 4');
  }
  return priority;
}

function normalizeDeadlineAt(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, 'deadlineAt must be a valid ISO date or timestamp');
  }
  return parsed;
}

function normalizeGroupName(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 120) : null;
}

function normalizeTags(tags: string[] | undefined): string[] | undefined {
  if (tags === undefined) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim().slice(0, 48);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 20) break;
  }
  return out;
}

function toDto(row: typeof projectPortfolioMeta.$inferSelect): ProjectMetaDTO {
  return {
    projectId: row.projectId,
    workspaceId: row.workspaceId,
    priority: row.priority,
    deadlineAt: row.deadlineAt ? iso(row.deadlineAt) : null,
    groupName: row.groupName,
    tags: Array.isArray(row.tags) ? row.tags : [],
    isPinned: row.isPinned,
    defaultBoardView: row.defaultBoardView ?? null,
    latestSummary: row.latestSummary ?? {},
    updatedAt: iso(row.updatedAt),
  };
}

export async function getWorkspaceProjectMeta(
  workspaceId: number,
): Promise<Map<number, ProjectMetaDTO>> {
  const rows = await db
    .select()
    .from(projectPortfolioMeta)
    .where(eq(projectPortfolioMeta.workspaceId, workspaceId));
  return new Map(rows.map((row) => [row.projectId, toDto(row)]));
}

export async function getProjectMeta(projectId: number): Promise<ProjectMetaDTO | null> {
  const [row] = await db
    .select()
    .from(projectPortfolioMeta)
    .where(eq(projectPortfolioMeta.projectId, projectId))
    .limit(1);
  return row ? toDto(row) : null;
}

export async function upsertProjectMeta(
  projectId: number,
  userId: string,
  patch: ProjectMetaPatch,
): Promise<ProjectMetaDTO> {
  await assertPermission(projectId, { id: userId }, 'work_items', 'edit');

  const [projectRow] = await db
    .select({ id: project.id, workspaceId: team.workspaceId })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(project.id, projectId))
    .limit(1);

  if (!projectRow) {
    throw new HttpError(404, 'Project not found');
  }

  const [existing] = await db
    .select()
    .from(projectPortfolioMeta)
    .where(eq(projectPortfolioMeta.projectId, projectId))
    .limit(1);

  const priority =
    patch.priority !== undefined ? normalizePriority(patch.priority) : (existing?.priority ?? 2);
  const deadlineAtRaw = normalizeDeadlineAt(patch.deadlineAt);
  const deadlineAt = deadlineAtRaw !== undefined ? deadlineAtRaw : (existing?.deadlineAt ?? null);
  const groupNameRaw = normalizeGroupName(patch.groupName);
  const groupName = groupNameRaw !== undefined ? groupNameRaw : (existing?.groupName ?? null);
  const tagsRaw = normalizeTags(patch.tags);
  const tags = tagsRaw !== undefined ? tagsRaw : (existing?.tags ?? []);
  const isPinned = patch.isPinned !== undefined ? patch.isPinned : (existing?.isPinned ?? false);
  const defaultBoardView =
    patch.defaultBoardView !== undefined
      ? patch.defaultBoardView
      : (existing?.defaultBoardView ?? null);
  const now = new Date();

  const [row] = await db
    .insert(projectPortfolioMeta)
    .values({
      projectId: projectRow.id,
      workspaceId: projectRow.workspaceId,
      priority,
      deadlineAt,
      groupName,
      tags,
      isPinned,
      defaultBoardView,
      latestSummary: existing?.latestSummary ?? {},
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectPortfolioMeta.projectId,
      set: {
        workspaceId: projectRow.workspaceId,
        priority,
        deadlineAt,
        groupName,
        tags,
        isPinned,
        defaultBoardView,
        updatedAt: now,
      },
    })
    .returning();

  return toDto(row!);
}

export async function bulkUpsertProjectMeta(
  projectIds: number[],
  userId: string,
  patch: ProjectMetaPatch,
): Promise<ProjectMetaDTO[]> {
  const uniqueIds = [...new Set(projectIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) {
    throw new HttpError(400, 'projectIds must contain at least one project id');
  }
  const results: ProjectMetaDTO[] = [];
  for (const id of uniqueIds) {
    results.push(await upsertProjectMeta(id, userId, patch));
  }
  return results;
}

export async function saveProjectSummary(
  projectId: number,
  workspaceId: number,
  summary: Record<string, unknown>,
): Promise<void> {
  const now = new Date();
  await db
    .insert(projectPortfolioMeta)
    .values({
      projectId,
      workspaceId,
      latestSummary: summary,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectPortfolioMeta.projectId,
      set: {
        workspaceId,
        latestSummary: summary,
        updatedAt: now,
      },
    });
}
