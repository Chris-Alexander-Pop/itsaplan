'use client';

import {
  CheckCircle2Icon,
  ClockIcon,
  GitPullRequestDraftIcon,
  Loader2Icon,
  MessageSquareIcon,
  MinusCircleIcon,
  XCircleIcon,
} from 'lucide-react';
import { formatDistanceToNowStrict } from 'date-fns';
import { cn } from '@/lib/utils';
import type { PullRequestCiStatus, PullRequestReviewDecision } from '../types';

export function formatRelativeAge(isoDate: string): string {
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) return '';
  return formatDistanceToNowStrict(ms, { addSuffix: true });
}

export function CiStatusPill({
  status,
  className,
}: {
  status: PullRequestCiStatus;
  className?: string;
}) {
  if (status === 'success') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400',
          className,
        )}
      >
        <CheckCircle2Icon className="size-3 shrink-0" />
        CI passing
      </span>
    );
  }
  if (status === 'failure') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive',
          className,
        )}
      >
        <XCircleIcon className="size-3 shrink-0" />
        CI failing
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400',
          className,
        )}
      >
        <Loader2Icon className="size-3 shrink-0 animate-spin" />
        CI running
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400',
          className,
        )}
      >
        <ClockIcon className="size-3 shrink-0" />
        CI pending
      </span>
    );
  }
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground',
        className,
      )}
    >
      <MinusCircleIcon className="size-3 shrink-0" />
      No CI
    </span>
  );
}

export function ReviewStatusBadge({
  decision,
  draft,
  className,
}: {
  decision: PullRequestReviewDecision;
  draft?: boolean;
  className?: string;
}) {
  if (draft) {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground',
          className,
        )}
      >
        <GitPullRequestDraftIcon className="size-3 shrink-0" />
        Draft
      </span>
    );
  }
  if (decision === 'approved') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400',
          className,
        )}
      >
        <CheckCircle2Icon className="size-3 shrink-0" />
        Approved
      </span>
    );
  }
  if (decision === 'changes_requested') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400',
          className,
        )}
      >
        <XCircleIcon className="size-3 shrink-0" />
        Changes requested
      </span>
    );
  }
  if (decision === 'commented') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400',
          className,
        )}
      >
        <MessageSquareIcon className="size-3 shrink-0" />
        Commented
      </span>
    );
  }
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground',
        className,
      )}
    >
      Review needed
    </span>
  );
}

export function ProviderLabelBadge({ provider }: { provider: string }) {
  const label =
    provider === 'github'
      ? 'GitHub'
      : provider === 'forgejo'
        ? 'Forgejo'
        : provider === 'gitea'
          ? 'Gitea'
          : provider === 'gitlab'
            ? 'GitLab'
            : provider;
  return (
    <span className="inline-flex items-center rounded border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
      {label}
    </span>
  );
}
