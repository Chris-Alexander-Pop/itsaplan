'use client';

import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  GitPullRequestIcon,
  RefreshCwIcon,
  SearchIcon,
} from 'lucide-react';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { usePullRequestsQuery } from './pullRequests.service';
import type { EnrichedPullRequest, PullRequestFilterTab } from './types';
import { PullRequestRow } from './components/PullRequestRow';
import { PrDispatchBar } from './components/PrDispatchBar';
import { PullRequestDetailView } from './PullRequestDetailView';

export interface PullRequestsPageProps {
  /** Extension slot for Wave 3 (bd-ys8.3) actions in the PR detail drawer header. */
  detailHeaderActions?: ReactNode | ((pr: EnrichedPullRequest) => ReactNode);
  /** Optional extension slot in the inbox page header. */
  headerActions?: ReactNode;
}

const FILTER_TABS: { key: PullRequestFilterTab; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'ready', label: 'Ready for Review' },
  { key: 'draft', label: 'Draft' },
  { key: 'failing_ci', label: 'Failing CI' },
  { key: 'mergeable', label: 'Mergeable' },
];

export default function PullRequestsPage({
  detailHeaderActions,
  headerActions,
}: PullRequestsPageProps = {}) {
  const workspaceId = useCurrentWorkspace()?.id;
  const query = usePullRequestsQuery(workspaceId);

  const [tab, setTab] = useState<PullRequestFilterTab>('all');
  const [repoFilter, setRepoFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<EnrichedPullRequest | null>(null);

  const pullRequests = query.data?.pullRequests ?? [];
  const repoErrors = query.data?.errors ?? [];

  const repositories = useMemo(() => {
    const names = new Set<string>();
    for (const pr of pullRequests) names.add(pr.repositoryFullName);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [pullRequests]);

  const counts = useMemo(() => {
    return {
      all: pullRequests.length,
      ready: pullRequests.filter((pr) => !pr.draft).length,
      draft: pullRequests.filter((pr) => pr.draft).length,
      failing_ci: pullRequests.filter((pr) => pr.ciStatus === 'failure').length,
      mergeable: pullRequests.filter((pr) => !pr.draft && pr.mergeable === true).length,
    };
  }, [pullRequests]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return pullRequests.filter((pr) => {
      if (repoFilter !== 'all' && pr.repositoryFullName !== repoFilter) return false;
      if (tab === 'ready' && pr.draft) return false;
      if (tab === 'draft' && !pr.draft) return false;
      if (tab === 'failing_ci' && pr.ciStatus !== 'failure') return false;
      if (tab === 'mergeable' && (pr.draft || pr.mergeable !== true)) return false;
      if (needle) {
        const haystack = [
          pr.title,
          `#${pr.number}`,
          pr.repositoryFullName,
          pr.author.login,
          pr.headBranch,
          pr.baseBranch,
          ...pr.linkedIssues.map((i) => `${i.identifier} ${i.beadId ?? ''}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [pullRequests, repoFilter, tab, search]);

  if (workspaceId == null) return null;

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      {/* Page header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <GitPullRequestIcon className="size-5 text-foreground" />
          <h1 className="text-lg font-semibold tracking-tight">Pull Requests</h1>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
            {pullRequests.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {headerActions}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCwIcon className={cn('size-3.5', query.isFetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Partial remote error banner */}
      {repoErrors.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangleIcon className="size-4 shrink-0" />
            Some repositories could not be refreshed ({repoErrors.length})
          </div>
          <ul className="space-y-0.5 pl-5 list-disc">
            {repoErrors.map((err) => (
              <li key={err.repositoryId}>
                <span className="font-mono font-medium">{err.repositoryFullName}</span>: {err.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1">
          {FILTER_TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                tab === item.key
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{item.label}</span>
              <span className="tabular-nums opacity-70">{counts[item.key]}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, #num, branch, issue…"
              className="h-8 w-60 pl-8 text-xs"
            />
          </div>
          <select
            value={repoFilter}
            onChange={(e) => setRepoFilter(e.target.value)}
            aria-label="Filter by repository"
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="all">All repositories</option>
            {repositories.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* PR List */}
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        {query.isLoading ? (
          <div className="flex flex-col divide-y divide-border">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex flex-col gap-2 px-4 py-3">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        ) : query.isError ? (
          <div className="px-4 py-8 text-center text-sm text-destructive">
            {query.error instanceof Error
              ? query.error.message
              : 'Failed to load workspace pull requests.'}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 py-12 text-center">
            <GitPullRequestIcon className="size-8 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">
              {pullRequests.length === 0
                ? 'No open pull requests'
                : 'No pull requests match your filters'}
            </p>
            <p className="text-xs text-muted-foreground">
              {pullRequests.length === 0
                ? 'Connect GitHub, Gitea, or Forgejo repositories in project settings to see open PRs here.'
                : 'Try adjusting the filter tab, repository dropdown, or search query.'}
            </p>
          </div>
        ) : (
          filtered.map((pr) => (
            <PullRequestRow
              key={`${pr.repositoryId}:${pr.number}`}
              pr={pr}
              selected={
                selected?.repositoryId === pr.repositoryId && selected?.number === pr.number
              }
              onSelect={setSelected}
            />
          ))
        )}
      </div>

      {/* Detail drawer */}
      <Sheet
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <SheetContent side="right" className="w-full p-0 sm:max-w-4xl">
          <SheetTitle className="sr-only">
            {selected ? `${selected.repositoryFullName} #${selected.number}: ${selected.title}` : 'Pull request details'}
          </SheetTitle>
          {selected && (
            <PullRequestDetailView
              workspaceId={workspaceId}
              repositoryId={selected.repositoryId}
              prNumber={selected.number}
              initialPr={selected}
              headerActions={
                detailHeaderActions ??
                ((pr) => <PrDispatchBar workspaceId={workspaceId} pr={pr} />)
              }
              onMerged={() => {
                setSelected(null);
              }}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
