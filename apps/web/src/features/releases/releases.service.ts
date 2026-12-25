import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type SemverBump = 'patch' | 'minor' | 'major';

export interface ReleaseAuthor {
  login: string;
  avatarUrl: string | null;
}

export interface ProviderRelease {
  id: string;
  tagName: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  targetCommitish: string | null;
  htmlUrl: string;
  createdAt: string;
  publishedAt: string | null;
  author: ReleaseAuthor | null;
}

export interface ReleaseCommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface ReleaseIssueSummary {
  id?: number;
  identifier: string;
  title: string;
  type?: string | null;
  beadId?: string | null;
  projectRef?: string;
  sequenceNumber?: number;
  updatedAt?: string;
}

export interface ReleasePrSummary {
  number: number;
  title: string;
  url?: string | null;
}

export interface WorkspaceReleaseOverviewItem {
  repositoryId: number;
  repositoryFullName: string;
  webUrl: string;
  provider: string;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  defaultBranch: string;
  latestRelease: ProviderRelease | null;
  unreleasedCommitCount: number;
  unreleasedClosedIssueCount: number;
  suggestedNextTag: string;
  suggestedBump: SemverBump;
  readyToRelease: boolean;
  error: string | null;
}

export interface WorkspaceReleasesOverviewResponse {
  repositories: WorkspaceReleaseOverviewItem[];
  fetchedAt: string;
}

export interface RepositoryReleaseDetailResponse {
  repository: {
    repositoryId: number;
    repositoryFullName: string;
    webUrl: string;
    provider: string;
    projectId: number;
    projectKey: string;
    projectRef: string;
    projectName: string;
    defaultBranch: string;
  };
  releases: ProviderRelease[];
  latestRelease: ProviderRelease | null;
  unreleasedCommits: ReleaseCommitSummary[];
  aheadBy: number;
  closedIssues: ReleaseIssueSummary[];
  mergedPrs: ReleasePrSummary[];
  suggestedNextTag: string;
  suggestedBump: SemverBump;
  draftNotes: string;
  fetchedAt: string;
}

export interface DraftReleaseNotesInput {
  tagName?: string;
  targetBranch?: string;
}

export interface DraftReleaseNotesResponse {
  tagName: string;
  previousTag: string | null;
  markdown: string;
}

export interface PublishReleaseInput {
  tagName: string;
  name: string;
  body: string;
  targetCommitish?: string;
  draft?: boolean;
  prerelease?: boolean;
}

export const releasesQueryKeys = {
  overview: (workspaceId: number) => ['releases', workspaceId, 'overview'] as const,
  detail: (workspaceId: number, repositoryId: number) =>
    ['releases', workspaceId, 'detail', repositoryId] as const,
};

export function fetchWorkspaceReleasesOverview(workspaceId: number) {
  return request<WorkspaceReleasesOverviewResponse>(`/workspaces/${workspaceId}/releases`);
}

export function fetchRepositoryReleaseDetail(workspaceId: number, repositoryId: number) {
  return request<RepositoryReleaseDetailResponse>(
    `/workspaces/${workspaceId}/releases/${repositoryId}`,
  );
}

export function draftRepositoryReleaseNotes(
  workspaceId: number,
  repositoryId: number,
  input: DraftReleaseNotesInput,
) {
  return request<DraftReleaseNotesResponse>(
    `/workspaces/${workspaceId}/releases/${repositoryId}/draft-notes`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function publishRepositoryRelease(
  workspaceId: number,
  repositoryId: number,
  input: PublishReleaseInput,
) {
  return request<ProviderRelease>(`/workspaces/${workspaceId}/releases/${repositoryId}`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function useReleasesOverviewQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: releasesQueryKeys.overview(workspaceId ?? 0),
    queryFn: () => fetchWorkspaceReleasesOverview(workspaceId!),
    enabled: workspaceId != null,
    staleTime: 30_000,
  });
}

export function useRepositoryReleaseDetailQuery(
  workspaceId: number | undefined,
  repositoryId: number | null,
) {
  return useQuery({
    queryKey: releasesQueryKeys.detail(workspaceId ?? 0, repositoryId ?? 0),
    queryFn: () => fetchRepositoryReleaseDetail(workspaceId!, repositoryId!),
    enabled: workspaceId != null && repositoryId != null,
    staleTime: 20_000,
  });
}

export function useDraftReleaseNotesMutation(
  workspaceId: number | undefined,
  repositoryId: number | null,
) {
  return useMutation({
    mutationFn: (input: DraftReleaseNotesInput) => {
      if (workspaceId == null || repositoryId == null) {
        throw new Error('Select a repository first');
      }
      return draftRepositoryReleaseNotes(workspaceId, repositoryId, input);
    },
  });
}

export function usePublishReleaseMutation(
  workspaceId: number | undefined,
  repositoryId: number | null,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PublishReleaseInput) => {
      if (workspaceId == null || repositoryId == null) {
        throw new Error('Select a repository first');
      }
      return publishRepositoryRelease(workspaceId, repositoryId, input);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({ queryKey: releasesQueryKeys.overview(workspaceId) });
      if (repositoryId != null) {
        void queryClient.invalidateQueries({
          queryKey: releasesQueryKeys.detail(workspaceId, repositoryId),
        });
      }
    },
  });
}

const SEMVER_RE = /^(v?)(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function bumpTagVersion(baseTag: string | null | undefined, bump: SemverBump): string {
  const match = baseTag ? SEMVER_RE.exec(baseTag.trim()) : null;
  if (!match) return 'v0.1.0';
  const prefix = match[1] ?? 'v';
  const major = Number(match[2]);
  const minor = Number(match[3]);
  const patch = Number(match[4]);
  if (bump === 'major') return `${prefix}${major + 1}.0.0`;
  if (bump === 'minor') return `${prefix}${major}.${minor + 1}.0`;
  return `${prefix}${major}.${minor}.${patch + 1}`;
}
