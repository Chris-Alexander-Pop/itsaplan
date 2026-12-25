import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';
import type { Project } from '@/lib/api/endpoints/projects';
import { useProjectsQuery } from '@/services/projects.service';
import {
  useWorkspaceSummariesQuery,
  type RepoSummaryWithMeta,
} from '@/features/dev-intel/commandCenter.service';

export const BOARD_LAYOUTS = ['kanban', 'list', 'table', 'calendar', 'timeline'] as const;
export type BoardLayout = (typeof BOARD_LAYOUTS)[number];

export const DIALOG_BOARD_LAYOUTS = ['kanban', 'list', 'table', 'calendar'] as const;

export const BOARD_GROUP_FIELDS = [
  'state',
  'status',
  'statusType',
  'priority',
  'assignee',
  'delegate',
  'type',
  'labels',
  'initiative',
  'cycle',
  'project',
  'source',
  'none',
] as const;
export type BoardGroupBy = (typeof BOARD_GROUP_FIELDS)[number] | `cf:${number}`;

export const BOARD_SORT_FIELDS = [
  'manual',
  'priority',
  'dueDate',
  'startDate',
  'status',
  'assignee',
  'type',
  'title',
  'identifier',
  'created',
  'updated',
] as const;
export type BoardSortBy = (typeof BOARD_SORT_FIELDS)[number];

export const BOARD_VISIBLE_FIELDS = [
  'priority',
  'assignee',
  'labels',
  'dueDate',
  'status',
  'type',
  'id',
  'project',
  'delegate',
  'initiative',
  'cycle',
  'estimatePoints',
  'estimateTime',
  'loggedTime',
  'startDate',
  'created',
  'updated',
  'statusAge',
  'source',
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

export interface WorkspaceBoardDefaults {
  workspaceId: number;
  workspaceDefault: BoardViewPatch | null;
  userDefault: BoardViewPatch | null;
  effective: BoardViewConfig;
  updatedAt: {
    workspace: string | null;
    user: string | null;
  };
}

export interface ProjectBoardDefaults {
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
}

export const SYSTEM_DEFAULT_BOARD_VIEW: BoardViewConfig = {
  layout: 'kanban',
  groupBy: 'state',
  sortBy: 'manual',
  showEmptyColumns: true,
  hiddenColumns: [],
  visibleFields: ['priority', 'assignee', 'labels', 'dueDate'],
  defaultFilter: {},
};

export const boardDefaultsKeys = {
  workspace: (workspaceId: number) => ['devIntel', workspaceId, 'boardDefaults'] as const,
  project: (projectId: number) => ['devIntel', 'project', projectId, 'boardDefaults'] as const,
};

export const getWorkspaceBoardDefaults = (workspaceId: number) =>
  request<WorkspaceBoardDefaults>(`/dev-intel/workspaces/${workspaceId}/board-defaults`);

export const saveWorkspaceBoardDefaults = (
  workspaceId: number,
  scope: 'workspace' | 'user',
  config: BoardViewPatch | null,
) =>
  request<WorkspaceBoardDefaults>(`/dev-intel/workspaces/${workspaceId}/board-defaults`, {
    method: 'PUT',
    body: JSON.stringify({ scope, config }),
  });

export const getProjectBoardDefaults = (projectId: number) =>
  request<ProjectBoardDefaults>(`/dev-intel/projects/${projectId}/board-defaults`);

export const saveProjectBoardDefaults = (projectId: number, config: BoardViewPatch | null) =>
  request<ProjectBoardDefaults>(`/dev-intel/projects/${projectId}/board-defaults`, {
    method: 'PUT',
    body: JSON.stringify({ config }),
  });

export function useWorkspaceBoardDefaultsQuery(workspaceId: number | undefined, enabled = true) {
  return useQuery({
    queryKey: boardDefaultsKeys.workspace(workspaceId ?? 0),
    queryFn: () => getWorkspaceBoardDefaults(workspaceId!),
    enabled: workspaceId != null && enabled,
  });
}

export function useSaveWorkspaceBoardDefaultsMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      scope,
      config,
    }: {
      scope: 'workspace' | 'user';
      config: BoardViewPatch | null;
    }) => saveWorkspaceBoardDefaults(workspaceId!, scope, config),
    onSuccess: (data) => {
      if (workspaceId != null) {
        qc.setQueryData(boardDefaultsKeys.workspace(workspaceId), data);
        qc.invalidateQueries({ queryKey: ['devIntel', 'project'] });
      }
    },
  });
}

export function useProjectBoardDefaultsQuery(projectId: number | undefined, enabled = true) {
  return useQuery({
    queryKey: boardDefaultsKeys.project(projectId ?? 0),
    queryFn: () => getProjectBoardDefaults(projectId!),
    enabled: projectId != null && enabled,
  });
}

export function useSaveProjectBoardDefaultsMutation(
  projectId: number | undefined,
  workspaceId?: number,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (config: BoardViewPatch | null) => saveProjectBoardDefaults(projectId!, config),
    onSuccess: (data) => {
      if (projectId != null) {
        qc.setQueryData(boardDefaultsKeys.project(projectId), data);
      }
      if (workspaceId != null) {
        qc.invalidateQueries({ queryKey: boardDefaultsKeys.workspace(workspaceId) });
      }
    },
  });
}

export interface PortfolioProject {
  id: number;
  ref: string;
  key: string;
  name: string;
  teamId: number;
  teamName: string;
  workspaceSlug: string;
  archivedAt: string | null;
  lastActivityAt: string | null;
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  openPrCount: number;
  commits7dCount: number;
  latestWorkText: string | null;
  hasSummary: boolean;
}

export function mergePortfolioProjects(
  projects: Project[],
  summaries: RepoSummaryWithMeta[],
  workspaceSlug: string | undefined,
): PortfolioProject[] {
  const byId = new Map(summaries.map((item) => [item.projectId, item]));
  return projects
    .filter((proj) => !workspaceSlug || proj.workspaceSlug === workspaceSlug)
    .map((proj) => {
      const meta = byId.get(proj.id);
      return {
        id: proj.id,
        ref: proj.ref,
        key: proj.key,
        name: proj.name,
        teamId: proj.teamId,
        teamName: proj.teamName,
        workspaceSlug: proj.workspaceSlug,
        archivedAt: proj.archivedAt,
        lastActivityAt: proj.lastActivityAt ?? null,
        priority: meta?.priority ?? 2,
        deadlineAt: meta?.deadlineAt ?? null,
        groupName: meta?.groupName ?? null,
        tags: meta?.tags ?? [],
        isPinned: meta?.isPinned ?? Boolean(proj.isFavorite),
        openPrCount: meta?.summary.prs.openCount ?? 0,
        commits7dCount: meta?.summary.commits7d.count ?? 0,
        latestWorkText: meta?.summary.latestWorkText ?? null,
        hasSummary: Boolean(meta),
      };
    });
}

export function usePortfolioProjects(
  workspaceId: number | undefined,
  workspaceSlug: string | undefined,
) {
  const projectsQuery = useProjectsQuery(true);
  const summariesQuery = useWorkspaceSummariesQuery(workspaceId);

  const projects = useMemo(
    () =>
      mergePortfolioProjects(
        projectsQuery.data ?? [],
        summariesQuery.data?.summaries ?? [],
        workspaceSlug,
      ),
    [projectsQuery.data, summariesQuery.data?.summaries, workspaceSlug],
  );

  const groups = useMemo(() => {
    const names = new Set<string>();
    for (const proj of projects) {
      if (proj.groupName) names.add(proj.groupName);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const proj of projects) {
      for (const tag of proj.tags) tags.add(tag);
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [projects]);

  return {
    projects,
    groups,
    allTags,
    isLoading: projectsQuery.isLoading,
    isFetching: projectsQuery.isFetching || summariesQuery.isFetching,
    isError: projectsQuery.isError,
    summariesError: summariesQuery.isError,
    refetch: () => {
      void projectsQuery.refetch();
      void summariesQuery.refetch();
    },
  };
}
