'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Laptop,
  Layers,
  PanelRightOpen,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import {
  formatCdCommand,
  getDirtyTotal,
  useWorkspaceMultigitQuery,
  type MultigitRepoItem,
} from '@/features/dev-intel/multigit.service';
import { copyText } from '@/utils/clipboard';
import { projectPath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import MultigitRepoDrawer from './MultigitRepoDrawer';

export type MultigitFilter =
  | 'needs-attention'
  | 'all'
  | 'dirty'
  | 'pending-push'
  | 'open-prs'
  | 'failing-ci'
  | 'critical'
  | 'upstream-drift'
  | 'clean';

export type MultigitPanelProps = {
  workspaceId: number;
  workspaceSlug?: string;
  onOpenRemoteGit?: (repo: MultigitRepoItem) => void;
};

const FILTER_OPTIONS: Array<{ id: MultigitFilter; label: string }> = [
  { id: 'needs-attention', label: 'Needs Attention' },
  { id: 'all', label: 'All' },
  { id: 'dirty', label: 'Dirty' },
  { id: 'pending-push', label: 'Pending Push' },
  { id: 'open-prs', label: 'Open PRs' },
  { id: 'failing-ci', label: 'Failing CI' },
  { id: 'critical', label: 'Critical' },
  { id: 'upstream-drift', label: 'Upstream Drift' },
  { id: 'clean', label: 'Clean' },
];

export function matchesMultigitFilter(repo: MultigitRepoItem, filter: MultigitFilter): boolean {
  switch (filter) {
    case 'needs-attention':
      return repo.attentionScore > 0;
    case 'all':
      return true;
    case 'dirty':
      return getDirtyTotal(repo) > 0;
    case 'pending-push':
      return (repo.snapshot?.aheadCount ?? 0) > 0;
    case 'open-prs':
      return repo.openPrCount > 0;
    case 'failing-ci':
      return repo.failingCiCount > 0;
    case 'critical':
      return repo.criticalIssueCount > 0;
    case 'upstream-drift':
      return (repo.snapshot?.upstreamDrift ?? 0) > 0;
    case 'clean':
      return repo.attentionScore === 0;
  }
}

function matchesSearch(repo: MultigitRepoItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystacks = [
    repo.displayName,
    repo.projectName,
    repo.projectKey,
    repo.repoKey,
    repo.snapshot?.currentBranch ?? '',
    repo.snapshot?.machineId ?? '',
    repo.snapshot?.repoPath ?? '',
    ...repo.attentionReasons,
  ];
  return haystacks.some((value) => value.toLowerCase().includes(q));
}

function sortByAttention(repos: MultigitRepoItem[]): MultigitRepoItem[] {
  return [...repos].sort((a, b) => {
    if (b.attentionScore !== a.attentionScore) return b.attentionScore - a.attentionScore;
    return a.displayName.localeCompare(b.displayName);
  });
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return count === 1 ? singular : pluralWord;
}

export function MultigitPanel({
  workspaceId,
  workspaceSlug,
  onOpenRemoteGit,
}: MultigitPanelProps) {
  const hookSlug = useWorkspaceSlug();
  const ws = workspaceSlug ?? hookSlug;
  const query = useWorkspaceMultigitQuery(workspaceId);

  const [filter, setFilter] = useState<MultigitFilter>('needs-attention');
  const [search, setSearch] = useState('');
  const [selectedBindingId, setSelectedBindingId] = useState<number | null>(null);
  const [copiedBindingId, setCopiedBindingId] = useState<number | null>(null);

  const sortedRepos = useMemo(
    () => sortByAttention(query.data?.repos ?? []),
    [query.data?.repos],
  );

  const kpis = useMemo(() => {
    let dirty = 0;
    let pendingPush = 0;
    let openPrs = 0;
    let failingCi = 0;
    let critical = 0;

    for (const repo of sortedRepos) {
      if (getDirtyTotal(repo) > 0) dirty += 1;
      if ((repo.snapshot?.aheadCount ?? 0) > 0) pendingPush += 1;
      openPrs += repo.openPrCount;
      failingCi += repo.failingCiCount;
      critical += repo.criticalIssueCount;
    }

    return {
      total: sortedRepos.length,
      dirty,
      pendingPush,
      openPrs,
      failingCi,
      critical,
    };
  }, [sortedRepos]);

  const filterCounts = useMemo(() => {
    const counts = {} as Record<MultigitFilter, number>;
    for (const option of FILTER_OPTIONS) {
      counts[option.id] = sortedRepos.filter((repo) =>
        matchesMultigitFilter(repo, option.id),
      ).length;
    }
    return counts;
  }, [sortedRepos]);

  const allCleanFallback =
    filter === 'needs-attention' && sortedRepos.length > 0 && filterCounts['needs-attention'] === 0;

  const visibleRepos = useMemo(() => {
    const effectiveFilter: MultigitFilter = allCleanFallback ? 'all' : filter;
    return sortedRepos.filter(
      (repo) => matchesMultigitFilter(repo, effectiveFilter) && matchesSearch(repo, search),
    );
  }, [allCleanFallback, filter, search, sortedRepos]);

  const selectedRepo = useMemo(
    () => sortedRepos.find((repo) => repo.bindingId === selectedBindingId) ?? null,
    [selectedBindingId, sortedRepos],
  );

  const handleCopyCd = async (repo: MultigitRepoItem) => {
    if (!repo.snapshot) return;
    await copyText(formatCdCommand(repo.snapshot.repoPath));
    setCopiedBindingId(repo.bindingId);
    setTimeout(
      () => setCopiedBindingId((prev) => (prev === repo.bindingId ? null : prev)),
      1500,
    );
  };

  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-3 text-sm text-muted-foreground" aria-busy="true">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-16 animate-pulse rounded-lg border border-border bg-muted/40" />
          ))}
        </div>
        <div className="h-12 animate-pulse rounded-lg border border-border bg-muted/40" />
        <div className="h-12 animate-pulse rounded-lg border border-border bg-muted/40" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
        <span>Failed to load multigit status.</span>
        <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Multigit summary">
        <KpiCard label="Total Repos" value={kpis.total} />
        <KpiCard
          label="Dirty"
          value={kpis.dirty}
          tone={kpis.dirty > 0 ? 'text-amber-700 dark:text-amber-300' : undefined}
        />
        <KpiCard
          label="Pending Push"
          value={kpis.pendingPush}
          tone={kpis.pendingPush > 0 ? 'text-sky-700 dark:text-sky-300' : undefined}
        />
        <KpiCard
          label="Open PRs"
          value={kpis.openPrs}
          tone={kpis.openPrs > 0 ? 'text-violet-700 dark:text-violet-300' : undefined}
        />
        <KpiCard
          label="Failing CI"
          value={kpis.failingCi}
          tone={kpis.failingCi > 0 ? 'text-red-700 dark:text-red-300' : undefined}
        />
        <KpiCard
          label="Critical Issues"
          value={kpis.critical}
          tone={kpis.critical > 0 ? 'text-red-700 dark:text-red-300' : undefined}
        />
      </div>

      {/* Filters + Search + Refresh */}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Repository filters">
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(option.id)}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <span>{option.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0 text-[10px] tabular-nums ${
                      active ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-foreground'
                    }`}
                  >
                    {filterCounts[option.id]}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search repos, branches, machines…"
                aria-label="Search repositories"
                className="h-8 w-56 pl-8 text-xs sm:w-64"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw className={`size-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>

        {allCleanFallback && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>All clean — no repositories currently need attention. Showing all repositories.</span>
          </div>
        )}
      </div>

      {/* Repo Rows */}
      {sortedRepos.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          No bound repositories found in this workspace.
        </div>
      ) : visibleRepos.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          <span>No repositories match the current filter.</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setFilter('all');
              setSearch('');
            }}
          >
            Show all
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Multigit repositories">
          {visibleRepos.map((repo) => {
            const snap = repo.snapshot;
            const dirty = getDirtyTotal(repo);
            const worktreeCount = snap?.worktrees.length ?? 0;
            const isCopied = copiedBindingId === repo.bindingId;

            return (
              <li
                key={repo.bindingId}
                data-binding-id={repo.bindingId}
                data-repo-name={repo.displayName}
                data-attention-score={repo.attentionScore}
                className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5 text-sm transition-colors hover:border-border/80 hover:bg-muted/20"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  {/* Identity */}
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedBindingId(repo.bindingId)}
                        className="truncate text-left font-semibold hover:underline"
                      >
                        {repo.displayName}
                      </button>
                      <Link
                        href={projectPath(ws, repo.projectRef)}
                        className="inline-flex h-5 items-center rounded border border-border bg-muted/40 px-1.5 font-mono text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        {repo.projectKey}
                      </Link>
                      {snap && (
                        <>
                          <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px] font-normal">
                            <Laptop className="size-2.5" />
                            {snap.machineId}
                          </Badge>
                          <Badge
                            variant="secondary"
                            className="gap-1 px-1.5 py-0 font-mono text-[10px]"
                          >
                            <GitBranch className="size-2.5" />
                            {snap.currentBranch ?? 'detached'}
                          </Badge>
                          {worktreeCount > 1 && (
                            <Badge variant="outline" className="gap-1 px-1.5 py-0 text-[10px]">
                              <Layers className="size-2.5" />
                              {worktreeCount} worktrees
                            </Badge>
                          )}
                        </>
                      )}
                      {repo.attentionScore > 0 && (
                        <span className="text-[10px] font-medium tabular-nums text-muted-foreground">
                          score {repo.attentionScore}
                        </span>
                      )}
                    </div>

                    {/* Status badges */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!snap && (
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-muted-foreground">
                          No snapshot
                        </Badge>
                      )}
                      {snap?.inMergeOrRebase && (
                        <Badge
                          variant="destructive"
                          className="gap-1 px-1.5 py-0 text-[10px]"
                        >
                          <AlertTriangle className="size-2.5" />
                          Merge/rebase in progress
                        </Badge>
                      )}
                      {snap && dirty > 0 && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 font-mono text-[10px] tabular-nums text-amber-700 dark:text-amber-300"
                        >
                          +{snap.stagedCount} ~{snap.unstagedCount} ?{snap.untrackedCount}
                        </Badge>
                      )}
                      {snap && (snap.aheadCount > 0 || snap.behindCount > 0) && (
                        <Badge
                          variant="outline"
                          className="border-sky-500/40 bg-sky-500/10 px-1.5 py-0 font-mono text-[10px] tabular-nums text-sky-700 dark:text-sky-300"
                        >
                          ↑{snap.aheadCount} ↓{snap.behindCount}
                        </Badge>
                      )}
                      {snap && snap.upstreamDrift > 0 && (
                        <Badge
                          variant="outline"
                          className="border-purple-500/40 bg-purple-500/10 px-1.5 py-0 font-mono text-[10px] tabular-nums text-purple-700 dark:text-purple-300"
                        >
                          upstream +{snap.upstreamDrift}
                        </Badge>
                      )}
                      {repo.openPrCount > 0 && (
                        <Badge
                          variant="outline"
                          className="gap-1 border-violet-500/40 bg-violet-500/10 px-1.5 py-0 text-[10px] tabular-nums text-violet-700 dark:text-violet-300"
                        >
                          <GitPullRequest className="size-2.5" />
                          {repo.openPrCount} {plural(repo.openPrCount, 'PR')}
                        </Badge>
                      )}
                      {repo.failingCiCount > 0 && (
                        <Badge
                          variant="outline"
                          className="gap-1 border-red-500/40 bg-red-500/10 px-1.5 py-0 text-[10px] tabular-nums text-red-700 dark:text-red-300"
                        >
                          <XCircle className="size-2.5" />
                          {repo.failingCiCount} failing CI
                        </Badge>
                      )}
                      {repo.criticalIssueCount > 0 && (
                        <Badge
                          variant="outline"
                          className="border-red-500/40 bg-red-500/10 px-1.5 py-0 text-[10px] tabular-nums text-red-700 dark:text-red-300"
                        >
                          {repo.criticalIssueCount} critical
                        </Badge>
                      )}
                      {snap && repo.attentionScore === 0 && (
                        <Badge
                          variant="outline"
                          className="border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0 text-[10px] text-emerald-700 dark:text-emerald-300"
                        >
                          Clean
                        </Badge>
                      )}
                      {repo.attentionReasons.map((reason) => (
                        <Badge
                          key={reason}
                          variant="outline"
                          className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
                        >
                          {reason}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  {/* Quick Actions */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      onClick={() => setSelectedBindingId(repo.bindingId)}
                    >
                      <PanelRightOpen className="size-3.5" />
                      Inspect
                    </Button>
                    {snap && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        title={formatCdCommand(snap.repoPath)}
                        onClick={() => void handleCopyCd(repo)}
                      >
                        {isCopied ? (
                          <>
                            <Check className="size-3 text-emerald-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" />
                            cd
                          </>
                        )}
                      </Button>
                    )}
                    {onOpenRemoteGit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="h-7 px-2 text-xs"
                        onClick={() => onOpenRemoteGit(repo)}
                      >
                        <FolderGit2 className="size-3.5" />
                        Remote Git
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <MultigitRepoDrawer
        repo={selectedRepo}
        open={selectedRepo != null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setSelectedBindingId(null);
        }}
        workspaceSlug={ws}
        onOpenRemoteGit={onOpenRemoteGit}
      />
    </div>
  );
}

function KpiCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-card px-3 py-2">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className={`text-lg font-semibold tabular-nums leading-tight ${tone ?? 'text-foreground'}`}>
        {value}
      </span>
    </div>
  );
}

export default MultigitPanel;
