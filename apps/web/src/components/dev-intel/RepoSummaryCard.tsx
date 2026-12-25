'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Calendar, Check, Copy, GitCommitHorizontal, GitPullRequest, Pin, RefreshCw, Sparkles } from 'lucide-react';
import type { ProjectMetaPatch, RepoSummaryWithMeta } from '@/features/dev-intel/commandCenter.service';
import { copyText } from '@/utils/clipboard';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

const PRIORITY_STYLE: Record<number, string> = {
  0: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  1: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  2: 'border-border bg-muted/60 text-foreground',
  3: 'border-border bg-muted/30 text-muted-foreground',
  4: 'border-border bg-transparent text-muted-foreground',
};

function deadlineLabel(deadlineAt: string | null): { text: string; tone: string } | null {
  if (!deadlineAt) return null;
  const target = new Date(deadlineAt);
  if (Number.isNaN(target.getTime())) return null;
  const todayStr = new Date().toISOString().slice(0, 10);
  const targetStr = target.toISOString().slice(0, 10);
  const days = Math.round(
    (Date.parse(`${targetStr}T00:00:00Z`) - Date.parse(`${todayStr}T00:00:00Z`)) / 86_400_000,
  );
  if (days < 0) return { text: `Overdue ${Math.abs(days)}d`, tone: 'text-red-600 dark:text-red-400' };
  if (days === 0) return { text: 'Due today', tone: 'text-red-600 dark:text-red-400' };
  if (days <= 7) return { text: `Due in ${days}d`, tone: 'text-amber-600 dark:text-amber-400' };
  return { text: targetStr, tone: 'text-muted-foreground' };
}

function runStatusVariant(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'success') return 'secondary';
  if (status === 'failed') return 'destructive';
  return 'outline';
}

export type RepoSummaryCardProps = {
  item: RepoSummaryWithMeta;
  onRefresh?: (projectId: number, useLlm: boolean) => void | Promise<void>;
  onUpdateMeta?: (projectId: number, patch: ProjectMetaPatch) => void | Promise<void>;
  isRefreshing?: boolean;
};

export default function RepoSummaryCard({
  item,
  onRefresh,
  onUpdateMeta,
  isRefreshing = false,
}: RepoSummaryCardProps) {
  const ws = useWorkspaceSlug();
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);

  const { summary } = item;
  const deadline = deadlineLabel(item.deadlineAt);
  const dateInputValue = item.deadlineAt ? item.deadlineAt.slice(0, 10) : '';

  const handleCopy = async (issueId: number, cmd: string) => {
    await copyText(cmd);
    setCopiedId(issueId);
    setTimeout(() => setCopiedId((prev) => (prev === issueId ? null : prev)), 1500);
  };

  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-semibold">{item.projectName}</h3>
            {item.isPinned && <Pin className="size-3.5 text-muted-foreground" aria-label="Pinned" />}
            {onUpdateMeta ? (
              <select
                aria-label="Project priority"
                value={item.priority}
                onChange={(event) =>
                  onUpdateMeta(item.projectId, { priority: Number(event.target.value) })
                }
                className={`h-6 rounded-full border px-2 text-xs font-medium ${PRIORITY_STYLE[item.priority] ?? PRIORITY_STYLE[2]}`}
              >
                <option value={0}>P0</option>
                <option value={1}>P1</option>
                <option value={2}>P2</option>
                <option value={3}>P3</option>
                <option value={4}>P4</option>
              </select>
            ) : (
              <span
                className={`inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium ${PRIORITY_STYLE[item.priority] ?? PRIORITY_STYLE[2]}`}
              >
                P{item.priority}
              </span>
            )}
            {onUpdateMeta ? (
              <label className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-muted/40 px-2 text-xs">
                <Calendar className="size-3 text-muted-foreground" />
                {editingMeta ? (
                  <input
                    type="date"
                    className="h-5 bg-transparent text-xs outline-none"
                    value={dateInputValue}
                    autoFocus
                    onBlur={() => setEditingMeta(false)}
                    onChange={(event) => {
                      const next = event.target.value ? `${event.target.value}T00:00:00.000Z` : null;
                      onUpdateMeta(item.projectId, { deadlineAt: next });
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingMeta(true)}
                    className={deadline ? deadline.tone : 'text-muted-foreground'}
                  >
                    {deadline ? deadline.text : 'Set deadline'}
                  </button>
                )}
              </label>
            ) : (
              deadline && (
                <span className={`inline-flex items-center gap-1 text-xs ${deadline.tone}`}>
                  <Calendar className="size-3" />
                  {deadline.text}
                </span>
              )
            )}
          </div>
          {(item.groupName || item.tags.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {item.groupName && <Badge variant="outline">{item.groupName}</Badge>}
              {item.tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="text-[11px]">
                  {tag}
                </Badge>
              ))}
            </div>
          )}
        </div>

        {onRefresh && (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isRefreshing}
              onClick={() => onRefresh(item.projectId, false)}
              title="Refresh summary"
            >
              <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isRefreshing}
              onClick={() => onRefresh(item.projectId, true)}
              title="Refresh with AI narrative if configured"
            >
              <Sparkles className="size-3.5" />
            </Button>
          </div>
        )}
      </div>

      <section className="flex flex-col gap-2 rounded-md bg-muted/40 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Latest Work (7d)
          </span>
          {summary.generationMode === 'llm' && (
            <Badge variant="outline" className="text-[10px]">
              AI narrative
            </Badge>
          )}
        </div>
        <p className="text-xs leading-relaxed text-foreground">{summary.latestWorkText}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <GitCommitHorizontal className="size-3.5" />
            <span className="tabular-nums text-foreground">{summary.commits7d.count}</span> commits
            {(summary.commits7d.insertions > 0 || summary.commits7d.deletions > 0) && (
              <span className="tabular-nums">
                (+{summary.commits7d.insertions}/-{summary.commits7d.deletions})
              </span>
            )}
          </span>
          <span>
            <span className="tabular-nums text-foreground">{summary.recentlyClosed.count}</span> closed
          </span>
          <span className="inline-flex items-center gap-1">
            <GitPullRequest className="size-3.5" />
            <span className="tabular-nums text-foreground">{summary.prs.openCount}</span> open ·{' '}
            <span className="tabular-nums text-foreground">{summary.prs.mergedCount7d}</span> merged
          </span>
          {summary.lastAgentRun && (
            <Badge variant={runStatusVariant(summary.lastAgentRun.status)} className="text-[10px]">
              Agent: {summary.lastAgentRun.status}
            </Badge>
          )}
        </div>
        {summary.commits7d.topSubjects.length > 0 && (
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {summary.commits7d.topSubjects.slice(0, 3).map((subject) => (
              <li key={subject} className="truncate">
                · {subject}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          What&apos;s Next
        </span>
        {summary.nextTasks.length === 0 ? (
          <p className="text-xs text-muted-foreground">{summary.whatsNextText}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {summary.nextTasks.map((task) => (
              <li
                key={task.issueId}
                className="flex items-start justify-between gap-2 rounded-md border border-border/70 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Link
                      href={issuePath(ws, task.projectRef, task.sequenceNumber)}
                      className="truncate text-xs font-medium hover:underline"
                    >
                      {task.identifier} {task.title}
                    </Link>
                    <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      {task.score.toFixed(1)}
                    </span>
                  </div>
                  {task.rankReasons.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {task.rankReasons.slice(0, 3).map((reason) => (
                        <Badge key={reason} variant="outline" className="px-1.5 py-0 text-[10px]">
                          {reason}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                {task.claimCommand && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 px-2 text-xs"
                    onClick={() => handleCopy(task.issueId, task.claimCommand!)}
                  >
                    {copiedId === task.issueId ? (
                      <>
                        <Check className="size-3" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" />
                        Claim
                      </>
                    )}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
