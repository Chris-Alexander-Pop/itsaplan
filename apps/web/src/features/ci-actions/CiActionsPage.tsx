'use client';

import { Fragment, useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  BanIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  Loader2Icon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  XCircleIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { issuePath } from '@/utils/paths';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { AutoIssueRulesPanel } from './AutoIssueRulesPanel';
import {
  useCancelWorkflowMutation,
  useCiActionsQuery,
  useRerunWorkflowMutation,
  useSyncCiActionsMutation,
  type CiActionRepoError,
  type CiWorkflowRun,
} from './ciActions.service';

type StatusFilter = 'all' | 'failed' | 'running' | 'success';

const FILTER_CHIPS: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'failed', label: 'Failed' },
  { key: 'running', label: 'Running' },
  { key: 'success', label: 'Success' },
];

function statusMeta(status: string): {
  label: string;
  className: string;
  icon: React.ReactNode;
} {
  switch (status) {
    case 'success':
      return {
        label: 'Success',
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
        icon: <CheckCircle2Icon className="size-3" />,
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'bg-destructive/15 text-destructive border-destructive/30',
        icon: <XCircleIcon className="size-3" />,
      };
    case 'running':
      return {
        label: 'Running',
        className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
        icon: <Loader2Icon className="size-3 animate-spin" />,
      };
    case 'pending':
      return {
        label: 'Pending',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
        icon: <CircleDashedIcon className="size-3" />,
      };
    case 'canceled':
      return {
        label: 'Canceled',
        className: 'bg-muted text-muted-foreground border-border',
        icon: <BanIcon className="size-3" />,
      };
    default:
      return {
        label: status || 'Skipped',
        className: 'bg-muted text-muted-foreground border-border',
        icon: <CircleDashedIcon className="size-3" />,
      };
  }
}

function formatDuration(startedAt: string | null, completedAt: string | null): string {
  if (!startedAt) return '—';
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return '—';
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (Number.isNaN(end) || end < start) return '—';
  const totalSec = Math.round((end - start) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${sec}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function shortSha(sha: string | null): string | null {
  return sha ? sha.slice(0, 7) : null;
}

export default function CiActionsPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [repoFilter, setRepoFilter] = useState<string>('all');
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [syncErrors, setSyncErrors] = useState<CiActionRepoError[]>([]);

  const query = useCiActionsQuery(workspaceId, {
    status: statusFilter,
    repository: repoFilter,
  });
  const syncMutation = useSyncCiActionsMutation(workspaceId);
  const rerunMutation = useRerunWorkflowMutation(workspaceId);
  const cancelMutation = useCancelWorkflowMutation(workspaceId);

  const runs = query.data?.runs ?? [];
  const repositories = query.data?.repositories ?? [];

  const counts = useMemo(() => {
    // Only accurate for 'all' view; otherwise show current result count on the active chip.
    if (statusFilter !== 'all') {
      return {
        all: null,
        failed: statusFilter === 'failed' ? runs.length : null,
        running: statusFilter === 'running' ? runs.length : null,
        success: statusFilter === 'success' ? runs.length : null,
      };
    }
    return {
      all: runs.length,
      failed: runs.filter((r) => r.status === 'failed').length,
      running: runs.filter((r) => r.status === 'running' || r.status === 'pending').length,
      success: runs.filter((r) => r.status === 'success').length,
    };
  }, [runs, statusFilter]);

  const handleSync = async () => {
    try {
      const result = await syncMutation.mutateAsync();
      setSyncErrors(result.errors);
      const summary = [
        `Synced ${result.syncedRuns} run${result.syncedRuns === 1 ? '' : 's'}`,
        result.createdIssues > 0 ? `${result.createdIssues} issue(s) created` : null,
        result.commentedIssues > 0 ? `${result.commentedIssues} issue(s) updated` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      toast.success(summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync CI/Actions runs');
    }
  };

  const handleRerun = async (run: CiWorkflowRun) => {
    try {
      await rerunMutation.mutateAsync(run.id);
      toast.success(`Re-run triggered for ${run.workflowName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to re-run workflow');
    }
  };

  const handleCancel = async (run: CiWorkflowRun) => {
    try {
      await cancelMutation.mutateAsync(run.id);
      toast.success(`Canceled ${run.workflowName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to cancel workflow');
    }
  };

  if (workspaceId == null || !workspace) return null;

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <PlayIcon className="size-5 text-foreground" />
          <h1 className="text-lg font-semibold tracking-tight">CI / Actions</h1>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
            {runs.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={showRules ? 'secondary' : 'outline'}
            onClick={() => setShowRules((prev) => !prev)}
          >
            <SlidersHorizontalIcon className="size-3.5" />
            Auto-Issue Rules
          </Button>
          <Button
            size="sm"
            variant="default"
            onClick={() => void handleSync()}
            disabled={syncMutation.isPending}
          >
            <RefreshCwIcon className={cn('size-3.5', syncMutation.isPending && 'animate-spin')} />
            {syncMutation.isPending ? 'Syncing…' : 'Sync Now'}
          </Button>
        </div>
      </div>

      {/* Sync errors banner */}
      {syncErrors.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangleIcon className="size-4 shrink-0" />
            Some repositories could not be synced ({syncErrors.length})
          </div>
          <ul className="list-disc space-y-0.5 pl-5">
            {syncErrors.map((err) => (
              <li key={err.repositoryId}>
                <span className="font-mono font-medium">{err.repositoryFullName}</span>: {err.error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Auto-issue rules panel */}
      {showRules && <AutoIssueRulesPanel />}

      {/* Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1">
          {FILTER_CHIPS.map((chip) => {
            const count = counts[chip.key];
            return (
              <button
                key={chip.key}
                type="button"
                onClick={() => setStatusFilter(chip.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  statusFilter === chip.key
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{chip.label}</span>
                {count != null && <span className="tabular-nums opacity-70">{count}</span>}
              </button>
            );
          })}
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

      {/* Runs table */}
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        {query.isLoading ? (
          <div className="flex flex-col divide-y divide-border">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-3">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-16" />
              </div>
            ))}
          </div>
        ) : query.isError ? (
          <div className="px-4 py-8 text-center text-sm text-destructive">
            {query.error instanceof Error
              ? query.error.message
              : 'Failed to load CI/Actions workflow runs.'}
          </div>
        ) : runs.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 py-12 text-center">
            <PlayIcon className="size-8 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">No workflow runs found</p>
            <p className="text-xs text-muted-foreground">
              Click Sync Now to pull recent runs from connected GitHub, Gitea, or Forgejo
              repositories.
            </p>
          </div>
        ) : (
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                <th className="w-8 px-2 py-2.5" />
                <th className="px-3 py-2.5">Workflow</th>
                <th className="px-3 py-2.5">Repository</th>
                <th className="px-3 py-2.5">Branch / SHA</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Duration</th>
                <th className="px-3 py-2.5">Linked Issue</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {runs.map((run) => {
                const meta = statusMeta(run.status);
                const sha = shortSha(run.commitSha);
                const isExpanded = expandedRunId === run.id;
                const canExpand = Boolean(run.errorExcerpt);
                const isActive = run.status === 'running' || run.status === 'pending';

                return (
                  <Fragment key={run.id}>
                    <tr className="transition-colors hover:bg-muted/30">
                      <td className="px-2 py-2.5 align-middle">
                        {canExpand && (
                          <button
                            type="button"
                            onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                            aria-label={isExpanded ? 'Collapse error excerpt' : 'Expand error excerpt'}
                            className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            {isExpanded ? (
                              <ChevronDownIcon className="size-3.5" />
                            ) : (
                              <ChevronRightIcon className="size-3.5" />
                            )}
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-foreground">
                        <div className="flex items-center gap-1.5">
                          <span>{run.workflowName}</span>
                          {run.htmlUrl && (
                            <a
                              href={run.htmlUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-muted-foreground hover:text-foreground"
                              title="Open on provider"
                            >
                              <ExternalLinkIcon className="size-3" />
                            </a>
                          )}
                        </div>
                        <div className="text-[11px] font-normal text-muted-foreground">
                          #{run.externalRunId}
                          {run.prNumber != null && ` · PR #${run.prNumber}`}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="font-mono text-foreground">{run.repository}</span>
                        <div className="text-[11px] text-muted-foreground">{run.projectKey}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1 font-mono text-foreground">
                          <GitBranchIcon className="size-3 text-muted-foreground" />
                          <span>{run.branch ?? '—'}</span>
                        </div>
                        {sha && (
                          <div className="font-mono text-[11px] text-muted-foreground">{sha}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                            meta.className,
                          )}
                        >
                          {meta.icon}
                          {meta.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                        {formatDuration(run.startedAt, run.completedAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        {run.linkedIssueIdentifier &&
                        run.linkedIssueProjectRef &&
                        run.linkedIssueSequenceNumber != null ? (
                          <a
                            href={issuePath(
                              workspace.slug,
                              run.linkedIssueProjectRef,
                              run.linkedIssueSequenceNumber,
                            )}
                            className="inline-flex items-center rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground hover:bg-muted"
                            title={run.linkedIssueTitle ?? undefined}
                          >
                            {run.linkedIssueIdentifier}
                          </a>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {isActive ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => void handleCancel(run)}
                              disabled={cancelMutation.isPending}
                            >
                              <BanIcon className="size-3" />
                              Cancel
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => void handleRerun(run)}
                              disabled={rerunMutation.isPending}
                            >
                              <RotateCcwIcon className="size-3" />
                              Re-run
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isExpanded && run.errorExcerpt && (
                      <tr className="bg-muted/20">
                        <td colSpan={8} className="px-6 py-3">
                          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            Failure excerpt
                          </div>
                          <pre className="max-h-64 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap">
                            {run.errorExcerpt}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
