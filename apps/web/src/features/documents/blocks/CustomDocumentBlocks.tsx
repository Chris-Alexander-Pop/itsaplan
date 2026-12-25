'use client';

import type { NodeViewProps } from '@tiptap/react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Info,
  ListFilter,
  ShieldAlert,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { DocumentBlockViews } from '@/utils/documentExtensions';

type CalloutTone = 'info' | 'warning' | 'danger' | 'success';

const CALLOUT_STYLES: Record<
  CalloutTone,
  { label: string; container: string; iconClass: string; Icon: typeof Info }
> = {
  info: {
    label: 'Note',
    container: 'border-sky-500/30 bg-sky-500/10 text-sky-950 dark:text-sky-100',
    iconClass: 'text-sky-600 dark:text-sky-400',
    Icon: Info,
  },
  warning: {
    label: 'Warning',
    container: 'border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100',
    iconClass: 'text-amber-600 dark:text-amber-400',
    Icon: AlertTriangle,
  },
  danger: {
    label: 'Critical',
    container: 'border-destructive/40 bg-destructive/10 text-destructive',
    iconClass: 'text-destructive',
    Icon: ShieldAlert,
  },
  success: {
    label: 'Verified',
    container: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    Icon: CheckCircle2,
  },
};

function parseCalloutRef(rawRef: string): { tone: CalloutTone; title: string; body: string } {
  const trimmed = rawRef.trim();
  const parts = trimmed.split(':');
  const candidateTone = parts[0]?.toLowerCase() ?? '';
  if (
    (candidateTone === 'info' ||
      candidateTone === 'warning' ||
      candidateTone === 'danger' ||
      candidateTone === 'success') &&
    parts.length >= 2
  ) {
    const rest = parts.slice(1).join(':').trim();
    const [title, ...bodyParts] = rest.split('|');
    return {
      tone: candidateTone,
      title: (title || CALLOUT_STYLES[candidateTone].label).trim(),
      body: bodyParts.join('|').trim(),
    };
  }
  return {
    tone: 'info',
    title: 'Note',
    body: trimmed || 'Referenced callout block',
  };
}

function CalloutBlockView({ node }: NodeViewProps) {
  const ref = String(node.attrs.ref ?? '');
  const { tone, title, body } = parseCalloutRef(ref);
  const style = CALLOUT_STYLES[tone];
  const Icon = style.Icon;

  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-lg border px-4 py-3 text-sm',
        style.container,
      )}
    >
      <Icon className={cn('mt-0.5 size-4 shrink-0', style.iconClass)} />
      <div className="min-w-0 space-y-0.5">
        <p className="font-semibold leading-snug">{title}</p>
        {body && <p className="text-xs opacity-90 leading-relaxed">{body}</p>}
      </div>
    </div>
  );
}

function IssueQueryBlockView({ node }: NodeViewProps) {
  const ref = String(node.attrs.ref ?? '').trim();
  const label = ref || 'All open issues';

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-4 py-3 shadow-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <ListFilter className="size-4" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold">Issue Query</p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">{label}</p>
        </div>
      </div>
      <Badge variant="secondary" className="shrink-0 font-mono text-[11px]">
        live-query
      </Badge>
    </div>
  );
}

function RepoStatusBlockView({ node }: NodeViewProps) {
  const ref = String(node.attrs.ref ?? '').trim();
  const [repoName, branch] = ref.split('@');

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-4 py-3 shadow-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <GitBranch className="size-4" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold">
            {repoName?.trim() || 'Repository Status'}
          </p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {branch?.trim() ? `branch: ${branch.trim()}` : 'default branch'}
          </p>
        </div>
      </div>
      <Badge
        variant="outline"
        className="shrink-0 border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300"
      >
        tracked
      </Badge>
    </div>
  );
}

/**
 * Custom document block views ready to wire into `apps/web/src/ce/useDocumentBlockViews.ts`.
 */
export const CUSTOM_DOCUMENT_BLOCK_VIEWS: DocumentBlockViews = {
  callout: CalloutBlockView,
  issue_query: IssueQueryBlockView,
  repo_status: RepoStatusBlockView,
};
