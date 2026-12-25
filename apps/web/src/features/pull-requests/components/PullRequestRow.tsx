'use client';

import Link from 'next/link';
import { GitBranchIcon, GitPullRequestDraftIcon, GitPullRequestIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import type { EnrichedPullRequest } from '../types';
import {
  CiStatusPill,
  ProviderLabelBadge,
  ReviewStatusBadge,
  formatRelativeAge,
} from './StatusBadges';

export function PullRequestRow({
  pr,
  selected,
  onSelect,
}: {
  pr: EnrichedPullRequest;
  selected?: boolean;
  onSelect: (pr: EnrichedPullRequest) => void;
}) {
  const ws = useWorkspaceSlug();

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(pr)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(pr);
        }
      }}
      className={cn(
        'group flex cursor-pointer flex-col gap-2 border-b border-border px-4 py-3 transition-colors last:border-b-0 hover:bg-muted/40 focus-visible:bg-muted/50 focus-visible:outline-hidden',
        selected && 'bg-muted/60',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {pr.draft ? (
            <GitPullRequestDraftIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          ) : (
            <GitPullRequestIcon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground group-hover:text-primary">
                {pr.title}
              </span>
              <span className="text-xs font-mono text-muted-foreground">#{pr.number}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                <ProviderLabelBadge provider={pr.provider} />
                {pr.repositoryFullName}
              </span>
              <span>by {pr.author.login}</span>
              <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                <GitBranchIcon className="size-3" />
                {pr.headBranch} → {pr.baseBranch}
              </span>
              {(pr.additions > 0 || pr.deletions > 0) && (
                <span className="font-mono text-[11px] tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions}</span>{' '}
                  <span className="text-destructive">-{pr.deletions}</span>
                </span>
              )}
              <span>{formatRelativeAge(pr.updatedAt)}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <CiStatusPill status={pr.ciStatus} />
          <ReviewStatusBadge decision={pr.reviewDecision} draft={pr.draft} />
        </div>
      </div>

      {(pr.linkedIssues.length > 0 || pr.labels.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 pl-6">
          {pr.linkedIssues.map((linked) => (
            <Link
              key={linked.issueId}
              href={issuePath(ws, linked.projectRef, linked.sequenceNumber)}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15"
            >
              <span>{linked.identifier}</span>
              {linked.beadId && (
                <span className="font-mono text-[10px] opacity-80">· {linked.beadId}</span>
              )}
            </Link>
          ))}
          {pr.labels.slice(0, 4).map((label) => (
            <span
              key={label.name}
              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
            >
              {label.color && (
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: label.color }}
                />
              )}
              {label.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
