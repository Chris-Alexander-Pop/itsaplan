import { useQuery } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type MultigitStatusEntry = {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
};

export type MultigitBranch = {
  name: string;
  sha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  isCurrent: boolean;
};

export type MultigitRemote = {
  name: string;
  fetchUrl: string;
  pushUrl: string;
};

export type MultigitWorktree = {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
};

export type MultigitPortfolioMeta = {
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  latestSummary: Record<string, unknown>;
  updatedAt: string;
};

export type MultigitSnapshot = {
  id: number;
  machineId: string;
  repoPath: string;
  currentBranch: string | null;
  headSha: string | null;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  inMergeOrRebase: boolean;
  aheadCount: number;
  behindCount: number;
  upstreamDrift: number;
  snapshotHash: string | null;
  statusSummary: MultigitStatusEntry[];
  branches: MultigitBranch[];
  remotes: MultigitRemote[];
  worktrees: MultigitWorktree[];
  scannedAt: string;
  updatedAt: string;
};

export type MultigitRepoItem = {
  bindingId: number;
  projectId: number;
  projectRef: string;
  projectKey: string;
  projectName: string;
  repoKey: string;
  displayName: string;
  syncEnabled: boolean;
  lastSyncStatus: string;
  lastSyncError: string | null;
  lastBeadsSyncAt: string | null;
  openPrCount: number;
  failingCiCount: number;
  criticalIssueCount: number;
  attentionScore: number;
  attentionReasons: string[];
  portfolioMeta: MultigitPortfolioMeta | null;
  snapshot: MultigitSnapshot | null;
};

export type MultigitWorkspaceResponse = {
  repos: MultigitRepoItem[];
};

export const multigitQueryKey = (workspaceId: number) =>
  ['devIntel', workspaceId, 'multigit'] as const;

export const fetchWorkspaceMultigit = (workspaceId: number) =>
  request<MultigitWorkspaceResponse>(`/dev-intel/workspaces/${workspaceId}/multigit`);

export function useWorkspaceMultigitQuery(workspaceId: number | undefined) {
  return useQuery<MultigitWorkspaceResponse>({
    queryKey: multigitQueryKey(workspaceId ?? 0),
    queryFn: () => fetchWorkspaceMultigit(workspaceId!),
    enabled: workspaceId != null,
  });
}

export function formatCdCommand(repoPath: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(repoPath)) {
    return `cd ${repoPath}`;
  }
  return `cd '${repoPath.replaceAll("'", "'\\''")}'`;
}

export function getDirtyTotal(repo: MultigitRepoItem): number {
  const snap = repo.snapshot;
  if (!snap) return 0;
  return snap.stagedCount + snap.unstagedCount + snap.untrackedCount;
}
