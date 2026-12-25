'use client';

import type { ReactNode } from 'react';
import { useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitMergeIcon,
  Loader2Icon,
  MessageSquareIcon,
  XCircleIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  useMergePullRequestMutation,
  usePullRequestDetailQuery,
  useSubmitReviewMutation,
} from './pullRequests.service';
import type { EnrichedPullRequest, MergeMethod, ReviewEvent } from './types';
import { DiffViewer } from './components/DiffViewer';
import {
  CiStatusPill,
  ProviderLabelBadge,
  ReviewStatusBadge,
  formatRelativeAge,
} from './components/StatusBadges';

export interface PullRequestDetailViewProps {
  workspaceId: number;
  repositoryId: number;
  prNumber: number;
  initialPr?: EnrichedPullRequest;
  /** Extension slot for Wave 3 (bd-ys8.3) agent dispatch buttons, etc. */
  headerActions?: ReactNode | ((pr: EnrichedPullRequest) => ReactNode);
  onMerged?: () => void;
}

export function PullRequestDetailView({
  workspaceId,
  repositoryId,
  prNumber,
  initialPr,
  headerActions,
  onMerged,
}: PullRequestDetailViewProps) {
  const ws = useWorkspaceSlug();
  const detailQuery = usePullRequestDetailQuery(workspaceId, repositoryId, prNumber);
  const reviewMutation = useSubmitReviewMutation(workspaceId, repositoryId, prNumber);
  const mergeMutation = useMergePullRequestMutation(workspaceId, repositoryId, prNumber);

  const [reviewBody, setReviewBody] = useState('');
  const [mergeMethod, setMergeMethod] = useState<MergeMethod>('squash');
  const [commitTitle, setCommitTitle] = useState('');

  const detail = detailQuery.data;
  const pr = detail?.pullRequest ?? initialPr;
  const isMerged = pr?.state === 'merged' || mergeMutation.isSuccess;

  const handleReview = async (event: ReviewEvent) => {
    if (event === 'REQUEST_CHANGES' && !reviewBody.trim()) {
      toast.error('Please enter a comment explaining the requested changes.');
      return;
    }
    try {
      await reviewMutation.mutateAsync({
        event,
        body: reviewBody.trim() || undefined,
        commitId: pr?.headSha ?? undefined,
      });
      setReviewBody('');
      toast.success(
        event === 'APPROVE'
          ? 'Pull request approved.'
          : event === 'REQUEST_CHANGES'
            ? 'Requested changes submitted.'
            : 'Comment submitted.',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to submit review.');
    }
  };

  const handleMerge = async () => {
    try {
      const result = await mergeMutation.mutateAsync({
        method: mergeMethod,
        commitTitle: commitTitle.trim() || undefined,
        sha: pr?.headSha ?? undefined,
      });
      if (result.merged) {
        toast.success(`Pull request #${prNumber} merged via ${mergeMethod}.`);
        onMerged?.();
      } else {
        toast.error(result.message ?? 'Merge was not completed.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to merge pull request.');
    }
  };

  const resolvedHeaderActions =
    typeof headerActions === 'function' ? (pr ? headerActions(pr) : null) : headerActions;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-border px-5 py-4 pr-12">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {pr && <ProviderLabelBadge provider={pr.provider} />}
              <span className="font-medium text-foreground/80">
                {pr?.repositoryFullName ?? `repo:${repositoryId}`}
              </span>
              <span className="font-mono">#{prNumber}</span>
              {pr?.htmlUrl && (
                <a
                  href={pr.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  Open on host
                  <ExternalLinkIcon className="size-3" />
                </a>
              )}
            </div>
            <h2 className="mt-1 text-base font-semibold leading-snug text-foreground">
              {pr?.title ?? `Pull Request #${prNumber}`}
            </h2>
          </div>

          {resolvedHeaderActions && (
            <div className="flex shrink-0 items-center gap-2">{resolvedHeaderActions}</div>
          )}
        </div>

        {pr && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              <strong className="font-medium text-foreground">{pr.author.login}</strong> wants to
              merge
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              <GitBranchIcon className="size-3" />
              {pr.headBranch}
            </span>
            <span>into</span>
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              {pr.baseBranch}
            </span>
            <span className="font-mono text-[11px] tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions}</span>{' '}
              <span className="text-destructive">-{pr.deletions}</span>
            </span>
            <CiStatusPill status={pr.ciStatus} />
            <ReviewStatusBadge decision={pr.reviewDecision} draft={pr.draft} />
            {isMerged && (
              <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-[11px] font-medium text-purple-700 dark:text-purple-300">
                <GitMergeIcon className="size-3" />
                Merged
              </span>
            )}
          </div>
        )}

        {pr && pr.linkedIssues.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {pr.linkedIssues.map((linked) => (
              <Link
                key={linked.issueId}
                href={issuePath(ws, linked.projectRef, linked.sequenceNumber)}
                className="inline-flex items-center gap-1 rounded border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15"
              >
                <span>{linked.identifier}</span>
                <span className="max-w-[180px] truncate font-normal opacity-85">
                  {linked.title}
                </span>
                {linked.beadId && (
                  <span className="font-mono text-[10px] opacity-80">· {linked.beadId}</span>
                )}
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {detailQuery.isLoading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : detailQuery.isError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {detailQuery.error instanceof Error
              ? detailQuery.error.message
              : 'Failed to load pull request details.'}
          </div>
        ) : detail ? (
          <Tabs defaultValue="files" className="flex flex-col gap-4">
            <TabsList>
              <TabsTrigger value="files">Files changed ({detail.files.length})</TabsTrigger>
              <TabsTrigger value="conversation">
                Conversation ({detail.reviews.length + detail.comments.length})
              </TabsTrigger>
              <TabsTrigger value="checks">Checks ({detail.checks.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="files" className="mt-0">
              <DiffViewer files={detail.files} comments={detail.comments} />
            </TabsContent>

            <TabsContent value="conversation" className="mt-0 flex flex-col gap-3">
              {detail.pullRequest.body && (
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="mb-1.5 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {detail.pullRequest.author.login}
                    </span>{' '}
                    opened {formatRelativeAge(detail.pullRequest.createdAt)}
                  </div>
                  <div className="whitespace-pre-wrap text-sm text-foreground">
                    {detail.pullRequest.body}
                  </div>
                </div>
              )}

              {detail.reviews.map((review) => (
                <div key={`r-${review.id}`} className="rounded-lg border border-border bg-card p-3">
                  <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{review.author.login}</span>
                    <span
                      className={
                        review.state === 'APPROVED'
                          ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400'
                          : review.state === 'CHANGES_REQUESTED'
                            ? 'rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400'
                            : 'rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
                      }
                    >
                      {review.state.replace('_', ' ').toLowerCase()}
                    </span>
                    <span>{formatRelativeAge(review.submittedAt)}</span>
                  </div>
                  {review.body ? (
                    <div className="whitespace-pre-wrap text-sm text-foreground">{review.body}</div>
                  ) : (
                    <div className="text-xs italic text-muted-foreground">No review summary.</div>
                  )}
                </div>
              ))}

              {detail.comments.map((comment) => (
                <div key={`c-${comment.id}`} className="rounded-lg border border-border bg-card p-3">
                  <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{comment.author.login}</span>
                    {comment.path && (
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                        {comment.path}
                        {comment.line != null ? `:${comment.line}` : ''}
                      </span>
                    )}
                    <span>{formatRelativeAge(comment.createdAt)}</span>
                  </div>
                  <div className="whitespace-pre-wrap text-sm text-foreground">{comment.body}</div>
                </div>
              ))}

              {!detail.pullRequest.body &&
                detail.reviews.length === 0 &&
                detail.comments.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                    No comments or reviews yet.
                  </div>
                )}
            </TabsContent>

            <TabsContent value="checks" className="mt-0 flex flex-col gap-2">
              {detail.checks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                  No CI check runs reported for this commit.
                </div>
              ) : (
                detail.checks.map((check) => (
                  <div
                    key={check.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <CiStatusPill status={check.status} />
                      <span className="truncate font-medium text-foreground">{check.name}</span>
                    </div>
                    {check.url && (
                      <a
                        href={check.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 text-xs text-primary hover:underline"
                      >
                        Details
                        <ExternalLinkIcon className="size-3" />
                      </a>
                    )}
                  </div>
                ))
              )}
            </TabsContent>
          </Tabs>
        ) : null}
      </div>

      {/* Review composer + Merge bar */}
      <div className="flex flex-col gap-3 border-t border-border bg-muted/20 px-5 py-3">
        <div className="flex flex-col gap-2">
          <Textarea
            value={reviewBody}
            onChange={(e) => setReviewBody(e.target.value)}
            placeholder="Write a review comment (required when requesting changes)…"
            rows={2}
            className="resize-none bg-background text-sm"
            disabled={isMerged || reviewMutation.isPending}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={isMerged || reviewMutation.isPending}
                onClick={() => handleReview('COMMENT')}
              >
                <MessageSquareIcon className="size-3.5" />
                Comment
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
                disabled={isMerged || reviewMutation.isPending}
                onClick={() => handleReview('REQUEST_CHANGES')}
              >
                <XCircleIcon className="size-3.5" />
                Request changes
              </Button>
              <Button
                size="sm"
                className="bg-emerald-600 text-white hover:bg-emerald-700"
                disabled={isMerged || reviewMutation.isPending}
                onClick={() => handleReview('APPROVE')}
              >
                {reviewMutation.isPending ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <CheckCircle2Icon className="size-3.5" />
                )}
                Approve
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                value={commitTitle}
                onChange={(e) => setCommitTitle(e.target.value)}
                placeholder="Commit title (optional)"
                className="h-8 w-44 bg-background text-xs"
                disabled={isMerged || mergeMutation.isPending}
              />
              <select
                value={mergeMethod}
                onChange={(e) => setMergeMethod(e.target.value as MergeMethod)}
                aria-label="Merge method"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                disabled={isMerged || mergeMutation.isPending}
              >
                <option value="squash">Squash</option>
                <option value="merge">Merge</option>
                <option value="rebase">Rebase</option>
              </select>
              <Button
                size="sm"
                disabled={isMerged || mergeMutation.isPending || pr?.mergeable === false}
                onClick={handleMerge}
              >
                {mergeMutation.isPending ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <GitMergeIcon className="size-3.5" />
                )}
                {isMerged ? 'Merged' : 'Merge'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
