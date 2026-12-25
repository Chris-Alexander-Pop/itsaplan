'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  ListChecksIcon,
  Loader2Icon,
  PlayIcon,
  RefreshCwIcon,
  SendIcon,
  XCircleIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { runnerQueuePath } from '@/utils/paths';
import {
  getDirtyTotal,
  useWorkspaceMultigitQuery,
  type MultigitRepoItem,
} from '@/features/dev-intel/multigit.service';
import {
  useAgentRoiQuery,
  useReadyQueueQuery,
  type EnrichedReadyQueueItem,
} from '@/features/dev-intel/commandCenter.service';
import { usePullRequestsQuery } from '@/features/pull-requests/pullRequests.service';
import {
  CiStatusPill,
  ReviewStatusBadge,
  formatRelativeAge,
} from '@/features/pull-requests/components/StatusBadges';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  useQuickApprovePrMutation,
  useWorkspaceRunsQuery,
} from './mobile.service';
import { MobilePushBanner } from './MobilePushBanner';
import {
  MobileQuickDispatchForm,
  MobileQuickDispatchSheet,
  type QuickDispatchPrefill,
} from './MobileQuickDispatchSheet';

export type MobileTabId = 'alerts' | 'next-up' | 'prs' | 'dispatch';

export interface MobileCommandCenterPageProps {
  onOpenRemoteGit?: (repo: MultigitRepoItem) => void;
}

const RUN_STATE_STYLES: Record<string, string> = {
  running: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  queued: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  success: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  failed: 'bg-destructive/15 text-destructive-text',
  canceled: 'bg-muted text-muted-foreground',
};

export default function MobileCommandCenterPage({
  onOpenRemoteGit,
}: MobileCommandCenterPageProps = {}) {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const ws = useWorkspaceSlug();

  const [activeTab, setActiveTab] = useState<MobileTabId>('alerts');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [prefill, setPrefill] = useState<QuickDispatchPrefill | null>(null);
  const [approvingPrKey, setApprovingPrKey] = useState<string | null>(null);

  const multigitQuery = useWorkspaceMultigitQuery(workspaceId);
  const readyQueueQuery = useReadyQueueQuery(workspaceId, {});
  const agentRoiQuery = useAgentRoiQuery(workspaceId, {});
  const prsQuery = usePullRequestsQuery(workspaceId);
  const activeRunsQuery = useWorkspaceRunsQuery(workspaceId, 'active', 12);
  const recentRunsQuery = useWorkspaceRunsQuery(workspaceId, undefined, 10);
  const approvePrMutation = useQuickApprovePrMutation(workspaceId);

  const repos = useMemo(() => multigitQuery.data?.repos ?? [], [multigitQuery.data]);
  const readyTasks = useMemo(() => readyQueueQuery.data?.items ?? [], [readyQueueQuery.data]);
  const pullRequests = useMemo(() => prsQuery.data?.pullRequests ?? [], [prsQuery.data]);
  const activeRuns = useMemo(() => activeRunsQuery.data?.items ?? [], [activeRunsQuery.data]);
  const recentRuns = useMemo(() => recentRunsQuery.data?.items ?? [], [recentRunsQuery.data]);
  const liveAgents = useMemo(() => agentRoiQuery.data?.live ?? [], [agentRoiQuery.data]);

  const dirtyRepos = useMemo(
    () =>
      repos
        .filter((repo) => {
          const snap = repo.snapshot;
          return (
            getDirtyTotal(repo) > 0 ||
            (snap?.aheadCount ?? 0) > 0 ||
            (snap?.behindCount ?? 0) > 0 ||
            repo.failingCiCount > 0 ||
            repo.criticalIssueCount > 0
          );
        })
        .sort((a, b) => b.attentionScore - a.attentionScore),
    [repos],
  );

  const failingCiPrs = useMemo(
    () => pullRequests.filter((pr) => pr.state === 'open' && pr.ciStatus === 'failure'),
    [pullRequests],
  );

  const openPrs = useMemo(
    () => pullRequests.filter((pr) => pr.state === 'open'),
    [pullRequests],
  );

  const alertsCount = dirtyRepos.length + failingCiPrs.length + Math.max(activeRuns.length, liveAgents.length);

  const handleDispatchTask = (task: EnrichedReadyQueueItem) => {
    const claimHint = task.claimCommand ? `\n\nClaim command: \`${task.claimCommand}\`` : '';
    setPrefill({
      projectRef: task.projectRef,
      prompt: `Work on ${task.identifier}: ${task.title}${claimHint}`,
      label: task.identifier,
    });
    setSheetOpen(true);
  };

  const handleApprovePr = (repositoryId: number, prNumber: number, title: string) => {
    const key = `${repositoryId}-${prNumber}`;
    setApprovingPrKey(key);
    approvePrMutation.mutate(
      { repositoryId, prNumber },
      {
        onSuccess: () => {
          toast.success(`Approved PR #${prNumber}: ${title}`);
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : `Failed to approve PR #${prNumber}`);
        },
        onSettled: () => {
          setApprovingPrKey(null);
        },
      },
    );
  };

  const handleRefreshAll = () => {
    void Promise.allSettled([
      multigitQuery.refetch(),
      readyQueueQuery.refetch(),
      agentRoiQuery.refetch(),
      prsQuery.refetch(),
      activeRunsQuery.refetch(),
      recentRunsQuery.refetch(),
    ]);
  };

  const isRefreshing =
    multigitQuery.isFetching ||
    readyQueueQuery.isFetching ||
    prsQuery.isFetching ||
    activeRunsQuery.isFetching;

  const tabs: { id: MobileTabId; label: string; Icon: typeof BellIcon; badge?: number }[] = [
    { id: 'alerts', label: 'Alerts', Icon: BellIcon, badge: alertsCount || undefined },
    { id: 'next-up', label: 'Next Up', Icon: ListChecksIcon, badge: readyTasks.length || undefined },
    { id: 'prs', label: 'PRs', Icon: GitPullRequestIcon, badge: openPrs.length || undefined },
    { id: 'dispatch', label: 'Dispatch', Icon: SendIcon },
  ];

  if (workspaceId == null) {
    return (
      <div className="mx-auto flex w-full max-w-lg flex-col gap-3 p-4">
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col bg-background pb-24">
      {/* Compact sticky header */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 bg-background/95 px-4 py-3 backdrop-blur-sm">
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-foreground">
            Flightdeck Mobile
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            {workspace?.name ?? 'Workspace'} · Quick triage & dispatch
          </p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Refresh mobile command center"
          onClick={handleRefreshAll}
          className="size-9 shrink-0 rounded-lg"
        >
          <RefreshCwIcon className={cn('size-4', isRefreshing && 'animate-spin')} />
        </Button>
      </header>

      <main className="flex flex-1 flex-col gap-4 px-4 pt-1">
        <MobilePushBanner />

        {activeTab === 'alerts' && (
          <div className="flex flex-col gap-5" role="tabpanel" aria-label="Alerts">
            {/* Live running agents */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                  <ActivityIcon className="size-3.5" />
                  Live Agents
                </h2>
                <span className="text-xs text-muted-foreground">
                  {activeRuns.length || liveAgents.length} active
                </span>
              </div>

              {activeRunsQuery.isLoading && agentRoiQuery.isLoading ? (
                <Skeleton className="h-16 w-full rounded-xl" />
              ) : activeRuns.length === 0 && liveAgents.length === 0 ? (
                <div className="rounded-xl bg-muted/40 px-3.5 py-4 text-center text-xs text-muted-foreground">
                  No agents currently running.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {activeRuns.map((run) => (
                    <Link
                      key={run.id}
                      href={`${runnerQueuePath(ws, run.projectRef)}/${run.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 shadow-xs transition-colors hover:bg-accent"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400">
                            <PlayIcon className="size-2.5" />
                            {run.executionState}
                          </span>
                          <span className="truncate text-xs font-medium text-foreground">
                            {run.agentName}
                          </span>
                          <span className="truncate font-mono text-[11px] text-subtle-foreground">
                            {run.projectRef}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-muted-foreground">
                          {run.issueTitle ?? run.prompt ?? `Run #${run.id}`}
                        </p>
                      </div>
                      <ChevronRightIcon className="size-4 shrink-0 text-subtle-foreground" />
                    </Link>
                  ))}

                  {activeRuns.length === 0 &&
                    liveAgents.map((agent) => (
                      <Link
                        key={agent.runId}
                        href={`${runnerQueuePath(ws, agent.projectRef)}/${agent.runId}`}
                        className="flex items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 shadow-xs transition-colors hover:bg-accent"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400">
                              live
                            </span>
                            <span className="truncate text-xs font-medium text-foreground">
                              {agent.agentName}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-subtle-foreground">
                            {agent.projectRef} · run #{agent.runId}
                          </p>
                        </div>
                        <ChevronRightIcon className="size-4 shrink-0 text-subtle-foreground" />
                      </Link>
                    ))}
                </div>
              )}
            </section>

            {/* Failing CI alerts */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                  <XCircleIcon className="size-3.5" />
                  Failing CI
                </h2>
                <span className="text-xs text-muted-foreground">{failingCiPrs.length}</span>
              </div>

              {failingCiPrs.length === 0 ? (
                <div className="rounded-xl bg-muted/40 px-3.5 py-3.5 text-center text-xs text-muted-foreground">
                  All open PR checks look green.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {failingCiPrs.map((pr) => (
                    <a
                      key={`${pr.repositoryId}-${pr.number}`}
                      href={pr.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 shadow-xs transition-colors hover:bg-accent"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <CiStatusPill status="failure" />
                          <span className="truncate font-mono text-[11px] text-subtle-foreground">
                            {pr.repositoryFullName}#{pr.number}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-sm font-medium text-foreground">
                          {pr.title}
                        </p>
                      </div>
                      <ExternalLinkIcon className="size-4 shrink-0 text-subtle-foreground" />
                    </a>
                  ))}
                </div>
              )}
            </section>

            {/* Multigit dirty / unpushed repos */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                  <AlertTriangleIcon className="size-3.5" />
                  Repos Needing Attention
                </h2>
                <span className="text-xs text-muted-foreground">{dirtyRepos.length}</span>
              </div>

              {multigitQuery.isLoading ? (
                <Skeleton className="h-20 w-full rounded-xl" />
              ) : dirtyRepos.length === 0 ? (
                <div className="rounded-xl bg-muted/40 px-3.5 py-4 text-center text-xs text-muted-foreground">
                  All tracked repos are clean and pushed.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {dirtyRepos.map((repo) => {
                    const dirty = getDirtyTotal(repo);
                    const ahead = repo.snapshot?.aheadCount ?? 0;
                    const behind = repo.snapshot?.behindCount ?? 0;
                    const content = (
                      <>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {repo.displayName}
                            </span>
                            {repo.snapshot?.currentBranch && (
                              <span className="inline-flex max-w-[140px] items-center gap-1 truncate font-mono text-[11px] text-subtle-foreground">
                                <GitBranchIcon className="size-3 shrink-0" />
                                {repo.snapshot.currentBranch}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {dirty > 0 && (
                              <span className="text-warning">{dirty} dirty</span>
                            )}
                            {ahead > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                <ArrowUpIcon className="size-3" />
                                {ahead}
                              </span>
                            )}
                            {behind > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                <ArrowDownIcon className="size-3" />
                                {behind}
                              </span>
                            )}
                            {repo.failingCiCount > 0 && (
                              <span className="text-destructive-text">
                                {repo.failingCiCount} failing CI
                              </span>
                            )}
                          </div>
                        </div>
                        {onOpenRemoteGit && (
                          <ChevronRightIcon className="size-4 shrink-0 text-subtle-foreground" />
                        )}
                      </>
                    );

                    if (onOpenRemoteGit) {
                      return (
                        <button
                          key={repo.bindingId}
                          type="button"
                          onClick={() => onOpenRemoteGit(repo)}
                          className="flex w-full items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 text-left shadow-xs transition-colors hover:bg-accent"
                        >
                          {content}
                        </button>
                      );
                    }

                    return (
                      <div
                        key={repo.bindingId}
                        className="flex items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 shadow-xs"
                      >
                        {content}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {activeTab === 'next-up' && (
          <div className="flex flex-col gap-3" role="tabpanel" aria-label="Next Up">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                Recommended Next Tasks
              </h2>
              <span className="text-xs text-muted-foreground">{readyTasks.length} ready</span>
            </div>

            {readyQueueQuery.isLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-24 w-full rounded-xl" />
              </div>
            ) : readyTasks.length === 0 ? (
              <div className="rounded-xl bg-muted/40 px-4 py-8 text-center text-sm text-muted-foreground">
                No ready tasks right now.
              </div>
            ) : (
              readyTasks.map((task) => (
                <article
                  key={task.issueId}
                  className="flex flex-col gap-2.5 rounded-xl bg-card p-3.5 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-[11px] text-subtle-foreground">
                        <span className="font-mono font-medium">{task.identifier}</span>
                        <span>·</span>
                        <span className="truncate">{task.projectName}</span>
                      </div>
                      <h3 className="mt-0.5 text-sm font-medium leading-snug text-foreground">
                        {task.title}
                      </h3>
                    </div>
                    <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground">
                      {Math.round(task.parts.score)}
                    </span>
                  </div>

                  {task.rankReasons && task.rankReasons.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {task.rankReasons.map((reason) => (
                        <span
                          key={reason}
                          className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {reason}
                        </span>
                      ))}
                    </div>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    className="h-10 w-full gap-1.5 rounded-lg text-xs font-semibold"
                    onClick={() => handleDispatchTask(task)}
                  >
                    <SendIcon className="size-3.5" />
                    Dispatch
                  </Button>
                </article>
              ))
            )}
          </div>
        )}

        {activeTab === 'prs' && (
          <div className="flex flex-col gap-3" role="tabpanel" aria-label="PRs">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                Pending Pull Requests
              </h2>
              <span className="text-xs text-muted-foreground">{openPrs.length} open</span>
            </div>

            {prsQuery.isLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-24 w-full rounded-xl" />
                <Skeleton className="h-24 w-full rounded-xl" />
              </div>
            ) : openPrs.length === 0 ? (
              <div className="rounded-xl bg-muted/40 px-4 py-8 text-center text-sm text-muted-foreground">
                Inbox zero — no open pull requests.
              </div>
            ) : (
              openPrs.map((pr) => {
                const prKey = `${pr.repositoryId}-${pr.number}`;
                const approving = approvingPrKey === prKey;
                const alreadyApproved = pr.reviewDecision === 'approved';
                return (
                  <article
                    key={prKey}
                    className="flex flex-col gap-2.5 rounded-xl bg-card p-3.5 shadow-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-subtle-foreground">
                        <span className="font-mono">
                          {pr.repositoryFullName}#{pr.number}
                        </span>
                        <span>·</span>
                        <span>{pr.author.login}</span>
                        <span>·</span>
                        <span>{formatRelativeAge(pr.updatedAt)}</span>
                      </div>
                      <h3 className="mt-1 text-sm font-medium leading-snug text-foreground">
                        {pr.title}
                      </h3>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <CiStatusPill status={pr.ciStatus} />
                      <ReviewStatusBadge decision={pr.reviewDecision} />
                      <span className="font-mono text-[11px] text-subtle-foreground">
                        +{pr.additions} -{pr.deletions}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={alreadyApproved ? 'secondary' : 'default'}
                        disabled={alreadyApproved || approving}
                        onClick={() => handleApprovePr(pr.repositoryId, pr.number, pr.title)}
                        className="h-10 gap-1.5 rounded-lg text-xs font-semibold"
                      >
                        {approving ? (
                          <Loader2Icon className="size-3.5 animate-spin" />
                        ) : (
                          <CheckIcon className="size-3.5" />
                        )}
                        {alreadyApproved ? 'Approved' : 'Approve'}
                      </Button>

                      <Button
                        asChild
                        size="sm"
                        variant="outline"
                        className="h-10 gap-1.5 rounded-lg text-xs font-medium"
                      >
                        <a href={pr.htmlUrl} target="_blank" rel="noreferrer">
                          <ExternalLinkIcon className="size-3.5" />
                          Open Diff
                        </a>
                      </Button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'dispatch' && (
          <div className="flex flex-col gap-5" role="tabpanel" aria-label="Dispatch">
            <section className="rounded-xl bg-card p-3.5 shadow-xs">
              <h2 className="mb-3 text-sm font-semibold text-foreground">Quick Dispatch</h2>
              <MobileQuickDispatchForm
                workspaceId={workspaceId}
                repos={repos}
                readyTasks={readyTasks}
                prefill={prefill}
              />
            </section>

            <section className="flex flex-col gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">
                Recent Runs
              </h2>

              {recentRunsQuery.isLoading ? (
                <Skeleton className="h-20 w-full rounded-xl" />
              ) : recentRuns.length === 0 ? (
                <div className="rounded-xl bg-muted/40 px-3.5 py-4 text-center text-xs text-muted-foreground">
                  No agent runs yet.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {recentRuns.map((run) => (
                    <Link
                      key={run.id}
                      href={`${runnerQueuePath(ws, run.projectRef)}/${run.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl bg-card px-3.5 py-3 shadow-xs transition-colors hover:bg-accent"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-[11px] font-medium',
                              RUN_STATE_STYLES[run.executionState] ??
                                'bg-muted text-muted-foreground',
                            )}
                          >
                            {run.executionState}
                          </span>
                          <span className="truncate text-xs font-medium text-foreground">
                            {run.agentName}
                          </span>
                          <span className="truncate font-mono text-[11px] text-subtle-foreground">
                            #{run.id}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-muted-foreground">
                          {run.issueTitle ?? run.prompt ?? run.projectRef}
                        </p>
                      </div>
                      <ChevronRightIcon className="size-4 shrink-0 text-subtle-foreground" />
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Bottom sheet used when prefilling from Next Up */}
      <MobileQuickDispatchSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        workspaceId={workspaceId}
        repos={repos}
        readyTasks={readyTasks}
        prefill={prefill}
        onDispatched={() => setActiveTab('dispatch')}
      />

      {/* Sticky 4-tab bottom navigation bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed right-0 bottom-0 left-0 z-30 border-t border-divider bg-background/95 backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-lg grid-cols-4 px-2 py-1.5">
          {tabs.map(({ id, label, Icon, badge }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(id)}
                className={cn(
                  'relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="relative">
                  <Icon className="size-4" />
                  {badge != null && badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-primary px-1 text-center text-[9px] leading-4 font-semibold text-primary-foreground">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
