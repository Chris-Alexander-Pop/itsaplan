import { db, project, team } from '@repo/db';
import { projectPortfolioMeta, workspaceBoardDefaults } from '@repo/db/dev-intel';
import { and, eq } from 'drizzle-orm';
import { assertPermission } from '#shared/access';
import { HttpError, iso } from '#shared/lib';
import { getWorkspaceRole, seesWorkspace } from '#modules/workspaces/service';
import { getProjectMeta, upsertProjectMeta } from './project-meta';

export const BOARD_LAYOUTS = ['kanban', 'list', 'table', 'calendar', 'timeline'] as const;
export type BoardLayout = (typeof BOARD_LAYOUTS)[number];

export const BOARD_GROUP_FIELDS = [
  'none',
  'state',
  'status',
  'statusType',
  'assignee',
  'delegate',
  'source',
  'priority',
  'type',
  'labels',
  'initiative',
  'cycle',
  'project',
] as const;
export type BoardGroupBy = (typeof BOARD_GROUP_FIELDS)[number] | `cf:${number}`;

export const BOARD_SORT_FIELDS = [
  'manual',
  'title',
  'identifier',
  'status',
  'priority',
  'assignee',
  'type',
  'startDate',
  'dueDate',
  'created',
  'updated',
] as const;
export type BoardSortBy = (typeof BOARD_SORT_FIELDS)[number];

export const BOARD_VISIBLE_FIELDS = [
  'source',
  'id',
  'project',
  'status',
  'priority',
  'type',
  'assignee',
  'delegate',
  'initiative',
  'cycle',
  'labels',
  'estimatePoints',
  'estimateTime',
  'loggedTime',
  'startDate',
  'dueDate',
  'created',
  'updated',
  'statusAge',
] as const;
export type BoardVisibleField = (typeof BOARD_VISIBLE_FIELDS)[number] | `cf:${number}`;

export type BoardFilterPreset = Record<string, unknown>;

export interface BoardViewConfig {
  layout: BoardLayout;
  groupBy: BoardGroupBy;
  sortBy: BoardSortBy;
  showEmptyColumns: boolean;
  hiddenColumns: string[];
  visibleFields: BoardVisibleField[];
  defaultFilter: BoardFilterPreset;
}

export type BoardViewPatch = Partial<BoardViewConfig>;

export type WorkspaceBoardDefaultsDTO = {
  workspaceId: number;
  workspaceDefault: BoardViewPatch | null;
  userDefault: BoardViewPatch | null;
  effective: BoardViewConfig;
  updatedAt: {
    workspace: string | null;
    user: string | null;
  };
};

export type ProjectBoardDefaultsDTO = {
  projectId: number;
  workspaceId: number;
  workspaceDefault: BoardViewPatch | null;
  userDefault: BoardViewPatch | null;
  projectOverride: BoardViewPatch | null;
  effective: BoardViewConfig;
  updatedAt: {
    workspace: string | null;
    user: string | null;
    project: string | null;
  };
};

export const SYSTEM_DEFAULT_BOARD_VIEW: BoardViewConfig = {
  layout: 'kanban',
  groupBy: 'state',
  sortBy: 'manual',
  showEmptyColumns: true,
  hiddenColumns: [],
  visibleFields: ['priority', 'assignee', 'labels', 'dueDate'],
  defaultFilter: {},
};

const LAYOUT_SET = new Set<string>(BOARD_LAYOUTS);
const GROUP_SET = new Set<string>(BOARD_GROUP_FIELDS);
const SORT_SET = new Set<string>(BOARD_SORT_FIELDS);
const FIELD_SET = new Set<string>(BOARD_VISIBLE_FIELDS);

const CUSTOM_FIELD_KEY_RE = /^cf:\d+$/;
const MAX_HIDDEN_COLUMNS = 100;
const MAX_VISIBLE_FIELDS = 32;
const MAX_COLUMN_KEY_LENGTH = 128;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCustomFieldKey(value: string): value is `cf:${number}` {
  return CUSTOM_FIELD_KEY_RE.test(value);
}

function isValidGroupBy(value: string): value is BoardGroupBy {
  return GROUP_SET.has(value) || isCustomFieldKey(value);
}

function isValidVisibleField(value: string): value is BoardVisibleField {
  return FIELD_SET.has(value) || isCustomFieldKey(value);
}

function normalizeStringList(raw: unknown[], maxLen: number, maxItemLen: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().slice(0, maxItemLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxLen) break;
  }
  return out;
}

function cloneFilterObject(raw: Record<string, unknown>): BoardFilterPreset {
  const out: BoardFilterPreset = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    if (!trimmedKey || value === undefined) continue;
    out[trimmedKey] = value;
  }
  return out;
}

/**
 * Strictly validates and normalizes an incoming board view patch from API writes.
 * Throws HttpError(400) for invalid values so callers receive actionable feedback.
 */
export function normalizeBoardViewPatch(input: unknown): BoardViewPatch {
  if (!isPlainObject(input)) {
    throw new HttpError(400, 'config must be a JSON object');
  }

  const patch: BoardViewPatch = {};

  if (input.layout !== undefined) {
    if (typeof input.layout !== 'string' || !LAYOUT_SET.has(input.layout)) {
      throw new HttpError(400, `layout must be one of: ${BOARD_LAYOUTS.join(', ')}`);
    }
    patch.layout = input.layout as BoardLayout;
  }

  if (input.groupBy !== undefined) {
    if (typeof input.groupBy !== 'string' || !isValidGroupBy(input.groupBy)) {
      throw new HttpError(
        400,
        `groupBy must be one of: ${BOARD_GROUP_FIELDS.join(', ')} or cf:<id>`,
      );
    }
    patch.groupBy = input.groupBy;
  }

  if (input.sortBy !== undefined) {
    if (typeof input.sortBy !== 'string' || !SORT_SET.has(input.sortBy)) {
      throw new HttpError(400, `sortBy must be one of: ${BOARD_SORT_FIELDS.join(', ')}`);
    }
    patch.sortBy = input.sortBy as BoardSortBy;
  }

  if (input.showEmptyColumns !== undefined) {
    if (typeof input.showEmptyColumns !== 'boolean') {
      throw new HttpError(400, 'showEmptyColumns must be a boolean');
    }
    patch.showEmptyColumns = input.showEmptyColumns;
  }

  if (input.hiddenColumns !== undefined) {
    if (!Array.isArray(input.hiddenColumns)) {
      throw new HttpError(400, 'hiddenColumns must be an array of strings');
    }
    for (const item of input.hiddenColumns) {
      if (typeof item !== 'string') {
        throw new HttpError(400, 'hiddenColumns entries must be strings');
      }
    }
    patch.hiddenColumns = normalizeStringList(
      input.hiddenColumns,
      MAX_HIDDEN_COLUMNS,
      MAX_COLUMN_KEY_LENGTH,
    );
  }

  if (input.visibleFields !== undefined) {
    if (!Array.isArray(input.visibleFields)) {
      throw new HttpError(400, 'visibleFields must be an array of field keys');
    }
    const valid: BoardVisibleField[] = [];
    const seen = new Set<string>();
    for (const item of input.visibleFields) {
      if (typeof item !== 'string' || !isValidVisibleField(item.trim())) {
        throw new HttpError(
          400,
          `visibleFields contains invalid field key: ${String(item)}`,
        );
      }
      const key = item.trim() as BoardVisibleField;
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push(key);
      if (valid.length >= MAX_VISIBLE_FIELDS) break;
    }
    patch.visibleFields = valid;
  }

  if (input.defaultFilter !== undefined) {
    if (!isPlainObject(input.defaultFilter)) {
      throw new HttpError(400, 'defaultFilter must be a plain object');
    }
    patch.defaultFilter = cloneFilterObject(input.defaultFilter);
  }

  return patch;
}

/**
 * Leniently extracts recognized fields from a stored DB JSONB blob so legacy or
 * partially corrupted rows never break reads.
 */
export function sanitizeStoredBoardViewLayer(raw: unknown): BoardViewPatch | null {
  if (!isPlainObject(raw)) return null;
  const patch: BoardViewPatch = {};

  if (typeof raw.layout === 'string' && LAYOUT_SET.has(raw.layout)) {
    patch.layout = raw.layout as BoardLayout;
  }
  if (typeof raw.groupBy === 'string' && isValidGroupBy(raw.groupBy)) {
    patch.groupBy = raw.groupBy;
  }
  if (typeof raw.sortBy === 'string' && SORT_SET.has(raw.sortBy)) {
    patch.sortBy = raw.sortBy as BoardSortBy;
  }
  if (typeof raw.showEmptyColumns === 'boolean') {
    patch.showEmptyColumns = raw.showEmptyColumns;
  }
  if (Array.isArray(raw.hiddenColumns)) {
    patch.hiddenColumns = normalizeStringList(
      raw.hiddenColumns,
      MAX_HIDDEN_COLUMNS,
      MAX_COLUMN_KEY_LENGTH,
    );
  }
  if (Array.isArray(raw.visibleFields)) {
    const valid: BoardVisibleField[] = [];
    const seen = new Set<string>();
    for (const item of raw.visibleFields) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!isValidVisibleField(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      valid.push(trimmed);
      if (valid.length >= MAX_VISIBLE_FIELDS) break;
    }
    patch.visibleFields = valid;
  }
  if (isPlainObject(raw.defaultFilter)) {
    patch.defaultFilter = cloneFilterObject(raw.defaultFilter);
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Merges board view default layers using strict precedence:
 *   projectOverride > userDefault > workspaceDefault > SYSTEM_DEFAULT_BOARD_VIEW
 *
 * Scalar values and arrays (`visibleFields`, `hiddenColumns`) are replaced by
 * higher-precedence layers. `defaultFilter` merges keys shallowly, deleting a
 * key if a higher layer explicitly sets its value to `null`.
 */
export function resolveEffectiveBoardDefaults(
  workspaceDefault?: Partial<BoardViewConfig> | Record<string, unknown> | null,
  userDefault?: Partial<BoardViewConfig> | Record<string, unknown> | null,
  projectOverride?: Partial<BoardViewConfig> | Record<string, unknown> | null,
): BoardViewConfig {
  const effective: BoardViewConfig = {
    layout: SYSTEM_DEFAULT_BOARD_VIEW.layout,
    groupBy: SYSTEM_DEFAULT_BOARD_VIEW.groupBy,
    sortBy: SYSTEM_DEFAULT_BOARD_VIEW.sortBy,
    showEmptyColumns: SYSTEM_DEFAULT_BOARD_VIEW.showEmptyColumns,
    hiddenColumns: [...SYSTEM_DEFAULT_BOARD_VIEW.hiddenColumns],
    visibleFields: [...SYSTEM_DEFAULT_BOARD_VIEW.visibleFields],
    defaultFilter: { ...SYSTEM_DEFAULT_BOARD_VIEW.defaultFilter },
  };

  const layers = [
    sanitizeStoredBoardViewLayer(workspaceDefault),
    sanitizeStoredBoardViewLayer(userDefault),
    sanitizeStoredBoardViewLayer(projectOverride),
  ];

  for (const layer of layers) {
    if (!layer) continue;
    if (layer.layout !== undefined) effective.layout = layer.layout;
    if (layer.groupBy !== undefined) effective.groupBy = layer.groupBy;
    if (layer.sortBy !== undefined) effective.sortBy = layer.sortBy;
    if (layer.showEmptyColumns !== undefined) effective.showEmptyColumns = layer.showEmptyColumns;
    if (layer.hiddenColumns !== undefined) effective.hiddenColumns = [...layer.hiddenColumns];
    if (layer.visibleFields !== undefined) effective.visibleFields = [...layer.visibleFields];
    if (layer.defaultFilter !== undefined) {
      for (const [key, value] of Object.entries(layer.defaultFilter)) {
        if (value === null) {
          delete effective.defaultFilter[key];
        } else {
          effective.defaultFilter[key] = value;
        }
      }
    }
  }

  return effective;
}

async function loadWorkspaceAndUserRows(workspaceId: number, userId: string) {
  const rows = await db
    .select()
    .from(workspaceBoardDefaults)
    .where(eq(workspaceBoardDefaults.workspaceId, workspaceId));

  const workspaceRow = rows.find((row) => row.userId === '') ?? null;
  const userRow = rows.find((row) => row.userId === userId) ?? null;
  return { workspaceRow, userRow };
}

export async function getWorkspaceBoardDefaults(
  workspaceId: number,
  userId: string,
): Promise<WorkspaceBoardDefaultsDTO> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(404, 'Workspace not found');
  }

  const { workspaceRow, userRow } = await loadWorkspaceAndUserRows(workspaceId, userId);
  const workspaceDefault = sanitizeStoredBoardViewLayer(workspaceRow?.config ?? null);
  const userDefault = sanitizeStoredBoardViewLayer(userRow?.config ?? null);

  return {
    workspaceId,
    workspaceDefault,
    userDefault,
    effective: resolveEffectiveBoardDefaults(workspaceDefault, userDefault, null),
    updatedAt: {
      workspace: workspaceRow ? iso(workspaceRow.updatedAt) : null,
      user: userRow ? iso(userRow.updatedAt) : null,
    },
  };
}

export async function upsertWorkspaceBoardDefaults(
  workspaceId: number,
  userId: string,
  scope: 'workspace' | 'user',
  rawConfig: unknown,
): Promise<WorkspaceBoardDefaultsDTO> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(404, 'Workspace not found');
  }

  if (scope === 'workspace') {
    const role = await getWorkspaceRole(workspaceId, userId);
    if (!role) {
      throw new HttpError(
        403,
        'Only workspace owners and admins can update workspace board defaults',
      );
    }
  }

  const targetUserId = scope === 'workspace' ? '' : userId;

  if (rawConfig === null) {
    await db
      .delete(workspaceBoardDefaults)
      .where(
        and(
          eq(workspaceBoardDefaults.workspaceId, workspaceId),
          eq(workspaceBoardDefaults.userId, targetUserId),
        ),
      );
  } else {
    const config = normalizeBoardViewPatch(rawConfig);
    const now = new Date();
    await db
      .insert(workspaceBoardDefaults)
      .values({
        workspaceId,
        userId: targetUserId,
        config,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [workspaceBoardDefaults.workspaceId, workspaceBoardDefaults.userId],
        set: {
          config,
          updatedAt: now,
        },
      });
  }

  return getWorkspaceBoardDefaults(workspaceId, userId);
}

export async function getProjectBoardDefaults(
  projectId: number,
  userId: string,
): Promise<ProjectBoardDefaultsDTO> {
  await assertPermission(projectId, { id: userId }, 'work_items', 'read');

  const [projectRow] = await db
    .select({ id: project.id, workspaceId: team.workspaceId })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(project.id, projectId))
    .limit(1);

  if (!projectRow) {
    throw new HttpError(404, 'Project not found');
  }

  const [{ workspaceRow, userRow }, meta] = await Promise.all([
    loadWorkspaceAndUserRows(projectRow.workspaceId, userId),
    getProjectMeta(projectId),
  ]);

  const workspaceDefault = sanitizeStoredBoardViewLayer(workspaceRow?.config ?? null);
  const userDefault = sanitizeStoredBoardViewLayer(userRow?.config ?? null);
  const projectOverride = sanitizeStoredBoardViewLayer(meta?.defaultBoardView ?? null);

  return {
    projectId: projectRow.id,
    workspaceId: projectRow.workspaceId,
    workspaceDefault,
    userDefault,
    projectOverride,
    effective: resolveEffectiveBoardDefaults(workspaceDefault, userDefault, projectOverride),
    updatedAt: {
      workspace: workspaceRow ? iso(workspaceRow.updatedAt) : null,
      user: userRow ? iso(userRow.updatedAt) : null,
      project: meta ? meta.updatedAt : null,
    },
  };
}

export async function upsertProjectBoardDefaults(
  projectId: number,
  userId: string,
  rawConfig: unknown,
): Promise<ProjectBoardDefaultsDTO> {
  const defaultBoardView = rawConfig === null ? null : normalizeBoardViewPatch(rawConfig);
  await upsertProjectMeta(projectId, userId, { defaultBoardView });
  return getProjectBoardDefaults(projectId, userId);
}

export async function clearProjectBoardDefaults(
  projectId: number,
  userId: string,
): Promise<ProjectBoardDefaultsDTO> {
  await assertPermission(projectId, { id: userId }, 'work_items', 'edit');
  await db
    .update(projectPortfolioMeta)
    .set({ defaultBoardView: null, updatedAt: new Date() })
    .where(eq(projectPortfolioMeta.projectId, projectId));
  return getProjectBoardDefaults(projectId, userId);
}
