'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Laptop,
  Link2,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  formatCdCommand,
  type MultigitRepoItem,
  type MultigitStatusEntry,
} from '@/features/dev-intel/multigit.service';
import { copyText } from '@/utils/clipboard';
import { homeSectionPath, projectPath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

export type MultigitRepoDrawerProps = {
  repo: MultigitRepoItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceSlug?: string;
  onOpenRemoteGit?: (repo: MultigitRepoItem) => void;
};

type GroupedStatus = {
  staged: MultigitStatusEntry[];
  unstaged: MultigitStatusEntry[];
  untracked: MultigitStatusEntry[];
};

function groupStatusEntries(entries: MultigitStatusEntry[]): GroupedStatus {
  const staged: MultigitStatusEntry[] = [];
  const unstaged: MultigitStatusEntry[] = [];
  const untracked: MultigitStatusEntry[] = [];

  for (const entry of entries) {
    const idx = entry.indexStatus.trim();
    const wt = entry.worktreeStatus.trim();
    if (idx === '?' || wt === '?') {
      untracked.push(entry);
      continue;
    }
    if (idx !== '') {
      staged.push(entry);
    }
    if (wt !== '') {
      unstaged.push(entry);
    }
    if (idx === '' && wt === '') {
      unstaged.push(entry);
    }
  }

  return { staged, unstaged, untracked };
}

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 7) : '—';
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function MultigitRepoDrawer({
  repo,
  open,
  onOpenChange,
  workspaceSlug,
  onOpenRemoteGit,
}: MultigitRepoDrawerProps) {
  const hookSlug = useWorkspaceSlug();
  const ws = workspaceSlug ?? hookSlug;
  const [copiedCd, setCopiedCd] = useState(false);

  if (!repo) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-full sm:max-w-2xl" />
      </Sheet>
    );
  }

  const snap = repo.snapshot;
  const grouped = groupStatusEntries(snap?.statusSummary ?? []);
  const totalStatusEntries =
    grouped.staged.length + grouped.unstaged.length + grouped.untracked.length;

  const handleCopyCd = async () => {
    if (!snap) return;
    await copyText(formatCdCommand(snap.repoPath));
    setCopiedCd(true);
    setTimeout(() => setCopiedCd(false), 1500);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-2xl"
      >
        <SheetHeader className="border-b border-border px-5 py-4 pr-10">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="text-base">{repo.displayName}</SheetTitle>
            <Badge variant="outline" className="font-mono text-[11px]">
              {repo.projectKey}
            </Badge>
            {repo.attentionScore > 0 ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-[11px] tabular-nums text-amber-700 dark:text-amber-300"
              >
                Score {repo.attentionScore}
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-emerald-500/40 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300"
              >
                Clean
              </Badge>
            )}
          </div>
          <SheetDescription className="flex flex-wrap items-center gap-2 text-xs">
            <span className="truncate font-mono">{repo.repoKey}</span>
            {snap && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Laptop className="size-3" />
                  {snap.machineId}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-mono text-foreground">
                  <GitBranch className="size-3" />
                  {snap.currentBranch ?? 'detached'}
                </span>
                {snap.headSha && (
                  <span className="font-mono text-muted-foreground" title={snap.headSha}>
                    @{shortSha(snap.headSha)}
                  </span>
                )}
              </>
            )}
          </SheetDescription>
          {repo.attentionReasons.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {repo.attentionReasons.map((reason) => (
                <Badge key={reason} variant="secondary" className="px-1.5 py-0 text-[10px]">
                  {reason}
                </Badge>
              ))}
            </div>
          )}
        </SheetHeader>

        <div className="flex flex-col gap-5 p-5 text-sm">
          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {snap && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopyCd()}
                title={formatCdCommand(snap.repoPath)}
              >
                {copiedCd ? (
                  <>
                    <Check className="size-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    Copy cd
                  </>
                )}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" asChild>
              <Link href={projectPath(ws, repo.projectRef)}>
                <ExternalLink className="size-3.5" />
                Project Board
              </Link>
            </Button>
            <Button type="button" size="sm" variant="outline" asChild>
              <Link href={homeSectionPath(ws, 'pull-requests')}>
                <GitPullRequest className="size-3.5" />
                Pull Requests
                {repo.openPrCount > 0 && (
                  <span className="ml-0.5 tabular-nums text-muted-foreground">
                    ({repo.openPrCount})
                  </span>
                )}
              </Link>
            </Button>
            {onOpenRemoteGit && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => onOpenRemoteGit(repo)}
              >
                <FolderGit2 className="size-3.5" />
                Remote Git
              </Button>
            )}
          </div>

          {!snap ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              No local multigit snapshot has been reported for this repository yet.
            </div>
          ) : (
            <>
              {snap.inMergeOrRebase && (
                <div className="flex items-center gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>Merge or rebase is currently in progress in this working tree.</span>
                </div>
              )}

              {/* Path & snapshot summary */}
              <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-foreground">
                    <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{snap.repoPath}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    Scanned {formatTimestamp(snap.scannedAt)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  <span className="text-emerald-700 dark:text-emerald-400">
                    +{snap.stagedCount} staged
                  </span>
                  <span className="text-amber-700 dark:text-amber-400">
                    ~{snap.unstagedCount} unstaged
                  </span>
                  <span className="text-sky-700 dark:text-sky-400">
                    ?{snap.untrackedCount} untracked
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-foreground">
                    <ArrowUp className="size-3" />
                    {snap.aheadCount} ahead
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-foreground">
                    <ArrowDown className="size-3" />
                    {snap.behindCount} behind
                  </span>
                  {snap.upstreamDrift > 0 && (
                    <span className="text-purple-700 dark:text-purple-400">
                      upstream +{snap.upstreamDrift}
                    </span>
                  )}
                  {repo.failingCiCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                      <XCircle className="size-3" />
                      {repo.failingCiCount} failing CI
                    </span>
                  )}
                  {repo.criticalIssueCount > 0 && (
                    <span className="text-red-700 dark:text-red-400">
                      {repo.criticalIssueCount} critical
                    </span>
                  )}
                </div>
              </div>

              {/* Working Tree Changed Files */}
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Working Tree Changed Files
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {snap.statusSummary.length}
                  </span>
                </div>
                {totalStatusEntries === 0 ? (
                  <p className="rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground">
                    Working tree is clean.
                  </p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {grouped.staged.length > 0 && (
                      <StatusGroup
                        label="Staged"
                        tone="border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
                        badgeTone="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        entries={grouped.staged}
                        statusOf={(entry) => entry.indexStatus}
                      />
                    )}
                    {grouped.unstaged.length > 0 && (
                      <StatusGroup
                        label="Unstaged"
                        tone="border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300"
                        badgeTone="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        entries={grouped.unstaged}
                        statusOf={(entry) => entry.worktreeStatus}
                      />
                    )}
                    {grouped.untracked.length > 0 && (
                      <StatusGroup
                        label="Untracked"
                        tone="border-sky-500/30 bg-sky-500/5 text-sky-700 dark:text-sky-300"
                        badgeTone="border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                        entries={grouped.untracked}
                        statusOf={() => '?'}
                      />
                    )}
                  </div>
                )}
              </section>

              {/* Local Branches */}
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Local Branches
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {snap.branches.length}
                  </span>
                </div>
                {snap.branches.length === 0 ? (
                  <p className="rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground">
                    No local branches recorded.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-md border border-border">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/40 text-left text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">Branch</th>
                          <th className="px-3 py-2 font-medium">SHA</th>
                          <th className="px-3 py-2 font-medium">Upstream</th>
                          <th className="px-3 py-2 text-right font-medium">Ahead / Behind</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snap.branches.map((branch) => (
                          <tr key={branch.name} className="border-t border-border/70">
                            <td className="px-3 py-2 font-mono">
                              <span className="inline-flex items-center gap-1.5">
                                <span>{branch.name}</span>
                                {branch.isCurrent && (
                                  <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                                    current
                                  </Badge>
                                )}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono text-muted-foreground" title={branch.sha}>
                              {shortSha(branch.sha)}
                            </td>
                            <td className="px-3 py-2 font-mono text-muted-foreground">
                              {branch.upstream ?? '—'}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">
                              <span className={branch.ahead > 0 ? 'font-medium text-foreground' : 'text-muted-foreground'}>
                                ↑{branch.ahead}
                              </span>
                              {' / '}
                              <span className={branch.behind > 0 ? 'font-medium text-foreground' : 'text-muted-foreground'}>
                                ↓{branch.behind}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Configured Remotes */}
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Configured Remotes
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {snap.remotes.length}
                  </span>
                </div>
                {snap.remotes.length === 0 ? (
                  <p className="rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground">
                    No remotes configured.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {snap.remotes.map((remote) => (
                      <li
                        key={remote.name}
                        className="flex flex-col gap-1 rounded-md border border-border p-3 text-xs"
                      >
                        <div className="flex items-center gap-1.5 font-medium">
                          <Link2 className="size-3.5 text-muted-foreground" />
                          <span>{remote.name}</span>
                        </div>
                        <div className="grid gap-1 text-[11px] text-muted-foreground">
                          <div className="flex gap-2">
                            <span className="w-10 shrink-0 uppercase tracking-wide">Fetch</span>
                            <span className="min-w-0 truncate font-mono text-foreground">
                              {remote.fetchUrl}
                            </span>
                          </div>
                          <div className="flex gap-2">
                            <span className="w-10 shrink-0 uppercase tracking-wide">Push</span>
                            <span className="min-w-0 truncate font-mono text-foreground">
                              {remote.pushUrl}
                            </span>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Active Worktrees */}
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Active Worktrees
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {snap.worktrees.length}
                  </span>
                </div>
                {snap.worktrees.length === 0 ? (
                  <p className="rounded-md border border-border/70 px-3 py-2 text-xs text-muted-foreground">
                    No worktrees recorded.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {snap.worktrees.map((wt) => (
                      <li
                        key={`${wt.path}-${wt.headSha ?? ''}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-mono text-foreground">{wt.path}</span>
                            {wt.isMain && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                main
                              </Badge>
                            )}
                          </div>
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                            <GitBranch className="size-3" />
                            {wt.branch ?? 'detached'}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground" title={wt.headSha ?? undefined}>
                          {shortSha(wt.headSha)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function StatusGroup({
  label,
  tone,
  badgeTone,
  entries,
  statusOf,
}: {
  label: string;
  tone: string;
  badgeTone: string;
  entries: MultigitStatusEntry[];
  statusOf: (entry: MultigitStatusEntry) => string;
}) {
  return (
    <div className={`overflow-hidden rounded-md border ${tone}`}>
      <div className="flex items-center justify-between border-b border-inherit px-3 py-1.5 text-[11px] font-medium">
        <span>{label}</span>
        <span className="tabular-nums">{entries.length}</span>
      </div>
      <ul className="divide-y divide-border/50 bg-background">
        {entries.map((entry) => (
          <li
            key={`${label}-${entry.path}`}
            className="flex items-center gap-2 px-3 py-1.5 text-xs"
          >
            <span
              className={`inline-flex h-5 w-6 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-semibold ${badgeTone}`}
            >
              {statusOf(entry)}
            </span>
            <span className="min-w-0 truncate font-mono text-foreground">{entry.path}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
