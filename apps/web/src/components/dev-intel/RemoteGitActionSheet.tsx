'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Clock,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { getDirtyTotal, type MultigitRepoItem } from '@/features/dev-intel/multigit.service';
import {
  isRemoteGitTerminalStatus,
  remoteGitHistoryQueryKey,
  useDraftCommitMessageMutation,
  useQueueRemoteGitActionMutation,
  useRemoteGitCommandQuery,
  useRemoteGitHistoryQuery,
  type RemoteGitAction,
  type RemoteGitCommand,
} from '@/features/dev-intel/remoteGit.service';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release']);

export type RemoteGitActionSheetProps = {
  repo: MultigitRepoItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

function actionLabel(action: string): string {
  switch (action) {
    case 'diff_preview':
      return 'Inspect Diff';
    case 'commit':
      return 'Commit';
    case 'push':
      return 'Push';
    case 'pull':
      return 'Pull (ff-only)';
    case 'sync_upstream':
      return 'Sync Upstream';
    default:
      return action;
  }
}

function statusBadgeVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'succeeded':
      return 'default';
    case 'failed':
    case 'rejected':
      return 'destructive';
    case 'running':
      return 'secondary';
    default:
      return 'outline';
  }
}

function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'succeeded':
      return <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />;
    case 'failed':
    case 'rejected':
      return <XCircle className="size-3.5 text-destructive" />;
    case 'running':
      return <Loader2 className="size-3.5 animate-spin text-primary" />;
    default:
      return <Clock className="size-3.5 text-muted-foreground" />;
  }
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function RemoteGitActionSheet({
  repo,
  open,
  onOpenChange,
}: RemoteGitActionSheetProps) {
  const queryClient = useQueryClient();
  const bindingId = repo?.bindingId;
  const snap = repo?.snapshot ?? null;
  const currentBranch = snap?.currentBranch ?? null;
  const isProtectedBranch = currentBranch ? PROTECTED_BRANCHES.has(currentBranch) : false;

  const [activeTab, setActiveTab] = useState<RemoteGitAction>('diff_preview');
  const [selectedCommandId, setSelectedCommandId] = useState<number | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [stageAll, setStageAll] = useState(true);
  const [pathsText, setPathsText] = useState('');
  const [remoteName, setRemoteName] = useState('origin');
  const [branchName, setBranchName] = useState('');
  const [lastDiffText, setLastDiffText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState<'deterministic' | 'llm' | null>(null);

  const historyQuery = useRemoteGitHistoryQuery(bindingId, open);
  const activeCommandQuery = useRemoteGitCommandQuery(selectedCommandId);
  const queueMutation = useQueueRemoteGitActionMutation(bindingId);
  const draftMutation = useDraftCommitMessageMutation(bindingId);

  const historyCommands = historyQuery.data?.commands ?? [];
  const activeCommand: RemoteGitCommand | null = useMemo(() => {
    if (activeCommandQuery.data) return activeCommandQuery.data;
    if (selectedCommandId != null) {
      return historyCommands.find((cmd) => cmd.id === selectedCommandId) ?? null;
    }
    return historyCommands[0] ?? null;
  }, [activeCommandQuery.data, historyCommands, selectedCommandId]);

  useEffect(() => {
    setSelectedCommandId(null);
    setCommitMessage('');
    setPathsText('');
    setStageAll(true);
    setBranchName(snap?.currentBranch ?? '');
    setRemoteName('origin');
    setLastDiffText('');
    setFormError(null);
    setDraftMode(null);
  }, [bindingId, snap?.currentBranch]);

  useEffect(() => {
    const cmd = activeCommandQuery.data;
    if (!cmd) return;
    if (cmd.action === 'diff_preview' && cmd.status === 'succeeded' && cmd.stdout) {
      setLastDiffText(cmd.stdout);
    }
    if (isRemoteGitTerminalStatus(cmd.status) && bindingId != null) {
      void queryClient.invalidateQueries({ queryKey: remoteGitHistoryQueryKey(bindingId) });
      if (cmd.status === 'succeeded') {
        void queryClient.invalidateQueries({ queryKey: ['devIntel'] });
      }
    }
  }, [activeCommandQuery.data, bindingId, queryClient]);

  if (!repo) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-full sm:max-w-2xl" />
      </Sheet>
    );
  }

  const dirtyTotal = getDirtyTotal(repo);
  const machineId = snap?.machineId;

  const fallbackDiffFromSnapshot = (): string => {
    if (!snap || snap.statusSummary.length === 0) return '';
    return [
      '=== git status --short ===',
      ...snap.statusSummary.map((entry) => `${entry.indexStatus}${entry.worktreeStatus} ${entry.path}`),
    ].join('\n');
  };

  const runAction = async (action: RemoteGitAction, payload: Record<string, unknown> = {}) => {
    setFormError(null);
    try {
      const queued = await queueMutation.mutateAsync({
        action,
        payload,
        ...(machineId ? { machineId } : {}),
      });
      setSelectedCommandId(queued.id);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to queue remote Git action');
    }
  };

  const handleCommit = async () => {
    const trimmed = commitMessage.trim();
    if (!trimmed) {
      setFormError('Enter a commit message before committing.');
      return;
    }
    const paths = stageAll
      ? undefined
      : pathsText
          .split(/[\n,]+/)
          .map((item) => item.trim())
          .filter(Boolean);
    if (!stageAll && (!paths || paths.length === 0)) {
      setFormError('Provide at least one relative file path or enable Stage All.');
      return;
    }
    await runAction('commit', {
      message: trimmed,
      stageAll,
      ...(paths ? { paths } : {}),
    });
  };

  const handleDraftMessage = async () => {
    setFormError(null);
    const diffSource =
      lastDiffText ||
      (historyCommands.find((cmd) => cmd.action === 'diff_preview' && cmd.stdout)?.stdout ?? '') ||
      fallbackDiffFromSnapshot();

    if (!diffSource.trim()) {
      setFormError('Run Inspect Diff first so the commit message draft has context.');
      return;
    }

    try {
      const result = await draftMutation.mutateAsync({ diff: diffSource, useLlm: false });
      setCommitMessage(result.message);
      setDraftMode(result.mode);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to draft commit message');
    }
  };

  const isExecuting =
    queueMutation.isPending ||
    (activeCommand != null &&
      (activeCommand.status === 'queued' || activeCommand.status === 'running') &&
      activeCommand.id === selectedCommandId);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex h-full w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <SheetHeader className="border-b px-4 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-3 pr-6">
            <div className="min-w-0">
              <SheetTitle className="truncate text-base sm:text-lg">
                Remote Git — {repo.displayName}
              </SheetTitle>
              <SheetDescription className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="size-3.5" />
                  {currentBranch ?? 'detached'}
                </span>
                {snap ? (
                  <span className="inline-flex items-center gap-1">
                    <Laptop className="size-3.5" />
                    {snap.machineId}
                  </span>
                ) : null}
                <Badge variant={dirtyTotal > 0 ? 'secondary' : 'outline'} className="text-[11px]">
                  {dirtyTotal} dirty
                </Badge>
                {snap && (snap.aheadCount > 0 || snap.behindCount > 0) ? (
                  <Badge variant="outline" className="text-[11px]">
                    ↑{snap.aheadCount} ↓{snap.behindCount}
                  </Badge>
                ) : null}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="border-b px-4 py-3 sm:px-6">
            <Tabs
              value={activeTab}
              onValueChange={(value) => {
                setActiveTab(value as RemoteGitAction);
                setFormError(null);
              }}
            >
              <TabsList className="grid h-auto w-full grid-cols-5 gap-1 p-1">
                <TabsTrigger value="diff_preview" className="px-1.5 py-1.5 text-[11px] sm:text-xs">
                  <FileDiff className="mr-1 hidden size-3.5 sm:inline" />
                  Diff
                </TabsTrigger>
                <TabsTrigger value="commit" className="px-1.5 py-1.5 text-[11px] sm:text-xs">
                  <GitCommitHorizontal className="mr-1 hidden size-3.5 sm:inline" />
                  Commit
                </TabsTrigger>
                <TabsTrigger value="push" className="px-1.5 py-1.5 text-[11px] sm:text-xs">
                  <ArrowUpFromLine className="mr-1 hidden size-3.5 sm:inline" />
                  Push
                </TabsTrigger>
                <TabsTrigger value="pull" className="px-1.5 py-1.5 text-[11px] sm:text-xs">
                  <ArrowDownToLine className="mr-1 hidden size-3.5 sm:inline" />
                  Pull
                </TabsTrigger>
                <TabsTrigger value="sync_upstream" className="px-1.5 py-1.5 text-[11px] sm:text-xs">
                  <RefreshCw className="mr-1 hidden size-3.5 sm:inline" />
                  Upstream
                </TabsTrigger>
              </TabsList>

              {formError ? (
                <Alert variant="destructive" className="mt-3 py-2">
                  <AlertTriangle className="size-4" />
                  <AlertDescription className="text-xs">{formError}</AlertDescription>
                </Alert>
              ) : null}

              <TabsContent value="diff_preview" className="mt-3 space-y-3">
                <p className="text-xs text-muted-foreground">
                  Runs <code className="rounded bg-muted px-1 py-0.5">git status --short</code>,{' '}
                  <code className="rounded bg-muted px-1 py-0.5">git diff --stat</code>, and{' '}
                  <code className="rounded bg-muted px-1 py-0.5">git diff</code> on the local daemon
                  (truncated at 64 KB).
                </p>
                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={queueMutation.isPending}
                  onClick={() => void runAction('diff_preview', {})}
                >
                  {queueMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <FileDiff className="mr-1.5 size-3.5" />
                  )}
                  Inspect Diff
                </Button>
              </TabsContent>

              <TabsContent value="commit" className="mt-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="remote-git-commit-message" className="text-xs font-medium">
                    Commit message
                  </Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={draftMutation.isPending}
                    onClick={() => void handleDraftMessage()}
                  >
                    {draftMutation.isPending ? (
                      <Loader2 className="mr-1 size-3 animate-spin" />
                    ) : (
                      <Sparkles className="mr-1 size-3" />
                    )}
                    Draft Commit Message
                  </Button>
                </div>
                <Textarea
                  id="remote-git-commit-message"
                  value={commitMessage}
                  onChange={(e) => {
                    setCommitMessage(e.target.value);
                    setDraftMode(null);
                  }}
                  placeholder="feat(scope): summarize changes"
                  className="min-h-[88px] font-mono text-xs"
                  maxLength={4000}
                />
                {draftMode ? (
                  <p className="text-[11px] text-muted-foreground">
                    Drafted via {draftMode === 'llm' ? 'LLM polish' : 'deterministic diff analyzer'}.
                  </p>
                ) : null}

                <div className="flex items-center justify-between rounded-md border px-3 py-2">
                  <div>
                    <Label htmlFor="remote-git-stage-all" className="text-xs font-medium">
                      Stage all changes
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Runs <code className="rounded bg-muted px-1">git add -A</code> before committing.
                    </p>
                  </div>
                  <Switch
                    id="remote-git-stage-all"
                    checked={stageAll}
                    onCheckedChange={setStageAll}
                  />
                </div>

                {!stageAll ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="remote-git-paths" className="text-xs">
                      Relative file paths (comma or newline separated)
                    </Label>
                    <Textarea
                      id="remote-git-paths"
                      value={pathsText}
                      onChange={(e) => setPathsText(e.target.value)}
                      placeholder={'src/index.ts\nREADME.md'}
                      className="min-h-[60px] font-mono text-xs"
                    />
                  </div>
                ) : null}

                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={queueMutation.isPending}
                  onClick={() => void handleCommit()}
                >
                  {queueMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <GitCommitHorizontal className="mr-1.5 size-3.5" />
                  )}
                  Commit Changes
                </Button>
              </TabsContent>

              <TabsContent value="push" className="mt-3 space-y-3">
                {isProtectedBranch ? (
                  <Alert className="border-amber-500/40 bg-amber-500/10 py-2.5 text-amber-900 dark:text-amber-200">
                    <ShieldAlert className="size-4" />
                    <AlertTitle className="text-xs font-semibold">
                      Protected branch: {currentBranch}
                    </AlertTitle>
                    <AlertDescription className="text-[11px]">
                      Force push flags (--force, -f, --force-with-lease) are strictly blocked by both
                      the API and local daemon. Only standard non-force pushes are permitted.
                    </AlertDescription>
                  </Alert>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Executes a safe non-force <code className="rounded bg-muted px-1">git push</code>.
                    Force flags are never permitted.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="remote-git-push-remote" className="text-xs">
                      Remote
                    </Label>
                    <Input
                      id="remote-git-push-remote"
                      value={remoteName}
                      onChange={(e) => setRemoteName(e.target.value)}
                      placeholder="origin"
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="remote-git-push-branch" className="text-xs">
                      Branch (optional)
                    </Label>
                    <Input
                      id="remote-git-push-branch"
                      value={branchName}
                      onChange={(e) => setBranchName(e.target.value)}
                      placeholder={currentBranch ?? 'current branch'}
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                </div>

                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={queueMutation.isPending}
                  onClick={() =>
                    void runAction('push', {
                      ...(remoteName.trim() ? { remote: remoteName.trim() } : {}),
                      ...(branchName.trim() ? { branch: branchName.trim() } : {}),
                    })
                  }
                >
                  {queueMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <ArrowUpFromLine className="mr-1.5 size-3.5" />
                  )}
                  Safe Push
                </Button>
              </TabsContent>

              <TabsContent value="pull" className="mt-3 space-y-3">
                <p className="text-xs text-muted-foreground">
                  Runs <code className="rounded bg-muted px-1 py-0.5">git pull --ff-only</code> so
                  divergent branches fail safely instead of creating merge commits or rebasing.
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="remote-git-pull-remote" className="text-xs">
                      Remote (optional)
                    </Label>
                    <Input
                      id="remote-git-pull-remote"
                      value={remoteName}
                      onChange={(e) => setRemoteName(e.target.value)}
                      placeholder="origin"
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="remote-git-pull-branch" className="text-xs">
                      Branch (optional)
                    </Label>
                    <Input
                      id="remote-git-pull-branch"
                      value={branchName}
                      onChange={(e) => setBranchName(e.target.value)}
                      placeholder={currentBranch ?? 'tracking branch'}
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                </div>
                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={queueMutation.isPending}
                  onClick={() =>
                    void runAction('pull', {
                      ...(remoteName.trim() ? { remote: remoteName.trim() } : {}),
                      ...(branchName.trim() ? { branch: branchName.trim() } : {}),
                    })
                  }
                >
                  {queueMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <ArrowDownToLine className="mr-1.5 size-3.5" />
                  )}
                  Pull (ff-only)
                </Button>
              </TabsContent>

              <TabsContent value="sync_upstream" className="mt-3 space-y-3">
                <p className="text-xs text-muted-foreground">
                  Runs <code className="rounded bg-muted px-1 py-0.5">git fetch upstream</code> and
                  reports ahead/behind counts without modifying or rewriting local branches.
                </p>
                <Button
                  size="sm"
                  className="w-full sm:w-auto"
                  disabled={queueMutation.isPending}
                  onClick={() => void runAction('sync_upstream', {})}
                >
                  {queueMutation.isPending ? (
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 size-3.5" />
                  )}
                  Sync Upstream
                </Button>
              </TabsContent>
            </Tabs>
          </div>

          <ScrollArea className="min-h-0 flex-1 px-4 py-4 sm:px-6">
            <div className="space-y-4">
              {/* Active / Selected Command Output */}
              <div className="rounded-lg border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    {activeCommand ? (
                      <>
                        <StatusIcon status={activeCommand.status} />
                        <span>{actionLabel(activeCommand.action)}</span>
                        <Badge variant={statusBadgeVariant(activeCommand.status)} className="text-[10px]">
                          {activeCommand.status}
                        </Badge>
                        {activeCommand.exitCode !== null ? (
                          <span className="font-mono text-[10px] text-muted-foreground">
                            exit {activeCommand.exitCode}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-muted-foreground">No command selected</span>
                    )}
                  </div>
                  {activeCommand ? (
                    <span className="text-[10px] text-muted-foreground">
                      #{activeCommand.id} · {formatTimestamp(activeCommand.createdAt)}
                    </span>
                  ) : null}
                </div>

                <div className="p-3">
                  {!activeCommand ? (
                    <p className="text-xs text-muted-foreground">
                      Run an action above to inspect live daemon output here.
                    </p>
                  ) : activeCommand.status === 'queued' || activeCommand.status === 'running' ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      <span>
                        {activeCommand.status === 'queued'
                          ? `Waiting for local daemon (${activeCommand.machineId}) to pick up command...`
                          : `Executing on ${activeCommand.machineId}...`}
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {activeCommand.stdout ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                            stdout
                          </div>
                          <pre className="max-h-72 overflow-auto rounded-md bg-muted/60 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                            {activeCommand.stdout}
                          </pre>
                        </div>
                      ) : null}
                      {activeCommand.stderr ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-destructive">
                            stderr
                          </div>
                          <pre className="max-h-48 overflow-auto rounded-md bg-destructive/10 p-2.5 font-mono text-[11px] leading-relaxed text-destructive whitespace-pre-wrap break-words">
                            {activeCommand.stderr}
                          </pre>
                        </div>
                      ) : null}
                      {!activeCommand.stdout && !activeCommand.stderr ? (
                        <p className="text-xs text-muted-foreground">No output captured.</p>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>

              {/* Recent Command History */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-foreground">Recent commands</h3>
                  {isExecuting ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Loader2 className="size-3 animate-spin" />
                      Polling...
                    </span>
                  ) : null}
                </div>
                {historyQuery.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading command history...</p>
                ) : historyCommands.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No remote Git commands have been queued for this repository yet.
                  </p>
                ) : (
                  <div className="divide-y rounded-lg border">
                    {historyCommands.map((cmd) => {
                      const isSelected = activeCommand?.id === cmd.id;
                      return (
                        <button
                          key={cmd.id}
                          type="button"
                          onClick={() => setSelectedCommandId(cmd.id)}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50 ${
                            isSelected ? 'bg-muted/70' : ''
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <StatusIcon status={cmd.status} />
                            <span className="truncate font-medium">{actionLabel(cmd.action)}</span>
                            <Badge
                              variant={statusBadgeVariant(cmd.status)}
                              className="shrink-0 text-[10px]"
                            >
                              {cmd.status}
                            </Badge>
                          </div>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {formatTimestamp(cmd.createdAt)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </ScrollArea>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default RemoteGitActionSheet;
