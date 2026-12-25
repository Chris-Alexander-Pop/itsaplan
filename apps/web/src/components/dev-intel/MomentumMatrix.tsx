'use client';

import { useMemo } from 'react';
import { Calendar, GitBranch, Pin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { MomentumProject } from '@/lib/api/endpoints/devIntel';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type EnrichedMomentumProject = MomentumProject & {
  projectPriority?: number;
  projectDeadlineAt?: string | null;
  groupName?: string | null;
  tags?: string[];
  isPinned?: boolean;
};

const PRIORITY_STYLE: Record<number, string> = {
  0: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  1: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  2: 'border-border bg-muted/60 text-foreground',
  3: 'border-border bg-muted/30 text-muted-foreground',
  4: 'border-border bg-transparent text-muted-foreground',
};

const HEALTH_STYLE: Record<
  MomentumProject['health'],
  { dot: string; spark: string; badge: string }
> = {
  Active: {
    dot: 'bg-emerald-500',
    spark: 'text-emerald-600 dark:text-emerald-400',
    badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  Blocked: {
    dot: 'bg-red-500',
    spark: 'text-red-600 dark:text-red-400',
    badge: 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300',
  },
  Stalled: {
    dot: 'bg-amber-500',
    spark: 'text-amber-600 dark:text-amber-400',
    badge: 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
};

const HEALTH_ORDER: Record<MomentumProject['health'], number> = {
  Blocked: 0,
  Stalled: 1,
  Active: 2,
};

export function formatDeadlineCountdown(
  deadlineAt: string | null | undefined,
  nowMs = Date.now(),
): { text: string; tone: string; urgent: boolean } | null {
  if (!deadlineAt) return null;
  const parsed = new Date(deadlineAt);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const target = parsed.toISOString().slice(0, 10);
  const days = Math.round(
    (Date.parse(`${target}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
  if (days < 0) {
    return {
      text: `Overdue ${Math.abs(days)}d`,
      tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
      urgent: true,
    };
  }
  if (days === 0) {
    return {
      text: 'Due today',
      tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
      urgent: true,
    };
  }
  if (days <= 14) {
    return {
      text: `Due in ${days}d`,
      tone: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
      urgent: days <= 7,
    };
  }
  return {
    text: target,
    tone: 'border-border bg-muted/30 text-muted-foreground',
    urgent: false,
  };
}

export function sortMomentumProjects(
  projects: EnrichedMomentumProject[],
): EnrichedMomentumProject[] {
  return [...projects].sort((a, b) => {
    const pinDiff = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
    if (pinDiff !== 0) return pinDiff;

    const prioA = a.projectPriority ?? 2;
    const prioB = b.projectPriority ?? 2;
    if (prioA !== prioB) return prioA - prioB;

    const healthDiff = (HEALTH_ORDER[a.health] ?? 3) - (HEALTH_ORDER[b.health] ?? 3);
    if (healthDiff !== 0) return healthDiff;

    return a.name.localeCompare(b.name);
  });
}

function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const safeValues = values.length > 0 ? values : [0];
  const max = Math.max(1, ...safeValues);
  const points = safeValues
    .map((value, index) => {
      const x = safeValues.length === 1 ? 50 : (index / (safeValues.length - 1)) * 100;
      const y = 22 - (value / max) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const areaPoints = `0,24 ${points} 100,24`;

  return (
    <svg viewBox="0 0 100 24" className={cn('h-7 w-28 shrink-0', className)} aria-hidden>
      <polygon fill="currentColor" fillOpacity="0.1" points={areaPoints} />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

export default function MomentumMatrix({
  projects,
}: {
  projects: EnrichedMomentumProject[];
}) {
  const t = useTranslations('devIntel.momentum');
  const sorted = useMemo(() => sortMomentumProjects(projects), [projects]);

  if (sorted.length === 0) return null;

  return (
    <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
      {sorted.map((project) => {
        const healthStyle = HEALTH_STYLE[project.health] ?? HEALTH_STYLE.Active;
        const deadline = formatDeadlineCountdown(project.projectDeadlineAt);
        const priority = project.projectPriority;
        const tags = project.tags ?? [];
        const burnupClamped = Math.max(0, Math.min(100, Math.round(project.burnup)));

        return (
          <article
            key={project.projectId}
            data-project-id={project.projectId}
            data-pinned={project.isPinned ? 'true' : 'false'}
            data-priority={priority ?? undefined}
            className="flex flex-col gap-2.5 rounded-lg bg-muted/35 p-3.5 transition-colors hover:bg-muted/55"
          >
            {/* Header row */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {project.isPinned && (
                    <Pin
                      className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                      aria-label="Pinned"
                    />
                  )}
                  <h3 className="truncate text-sm font-medium text-foreground">{project.name}</h3>
                  {priority != null && (
                    <span
                      className={cn(
                        'inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 text-[10px] font-medium tabular-nums',
                        PRIORITY_STYLE[priority] ?? PRIORITY_STYLE[2],
                      )}
                    >
                      P{priority}
                    </span>
                  )}
                </div>

                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                  <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px]">
                    <GitBranch className="size-3 shrink-0" />
                    <span className="truncate">{project.branch ?? t('noBranch')}</span>
                  </span>
                  {project.groupName && (
                    <span className="truncate text-[11px] text-subtle-foreground">
                      {project.groupName}
                    </span>
                  )}
                </div>
              </div>

              <Badge
                variant="outline"
                className={cn('shrink-0 gap-1.5 px-2 py-0.5 text-[10px] font-medium', healthStyle.badge)}
              >
                <span className={cn('size-1.5 rounded-full', healthStyle.dot)} aria-hidden />
                {t(`health.${project.health}`)}
              </Badge>
            </div>

            {/* Deadline & Tags */}
            {(deadline || tags.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {deadline && (
                  <span
                    className={cn(
                      'inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-[10px] font-medium tabular-nums',
                      deadline.tone,
                    )}
                  >
                    <Calendar className="size-2.5 shrink-0" />
                    {deadline.text}
                  </span>
                )}
                {tags.slice(0, 4).map((tag) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="h-5 px-1.5 py-0 text-[10px] font-normal"
                  >
                    {tag}
                  </Badge>
                ))}
                {tags.length > 4 && (
                  <span className="text-[10px] tabular-nums text-subtle-foreground">
                    +{tags.length - 4}
                  </span>
                )}
              </div>
            )}

            {/* Sparkline + metrics */}
            <div className="mt-auto flex items-end justify-between gap-3 pt-1">
              <Sparkline values={project.sparkline} className={healthStyle.spark} />
              <div className="flex flex-col items-end gap-1">
                <dl className="flex items-center gap-3 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1">
                    <dt>{t('wip')}</dt>
                    <dd className="font-medium tabular-nums text-foreground">{project.wip}</dd>
                  </div>
                  <div className="flex items-center gap-1">
                    <dt>{t('burnup')}</dt>
                    <dd className="font-medium tabular-nums text-foreground">{project.burnup}%</dd>
                  </div>
                </dl>
                <div
                  className="h-1 w-24 overflow-hidden rounded-full bg-border/60"
                  aria-hidden
                >
                  <div
                    className="h-full rounded-full bg-foreground/60 transition-[width] duration-300"
                    style={{ width: `${burnupClamped}%` }}
                  />
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
