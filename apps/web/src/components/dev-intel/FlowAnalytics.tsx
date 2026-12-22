'use client';

import Link from 'next/link';
import { Bar, BarChart, CartesianGrid, XAxis } from 'recharts';
import { useTranslations } from 'next-intl';
import type { FlowMetrics } from '@/lib/api/endpoints/devIntel';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';

export default function FlowAnalytics({ data }: { data: FlowMetrics }) {
  const t = useTranslations('devIntel.flow');
  const ws = useWorkspaceSlug();
  const chartConfig: ChartConfig = {
    completed: { label: t('completed'), color: 'var(--chart-2)' },
    commits: { label: t('commits'), color: 'var(--chart-4)' },
  };
  const chartData = data.weeks.map((week) => ({
    week: week.week,
    completed: week.projects.reduce((sum, project) => sum + project.completed, 0),
    commits: week.projects.reduce((sum, project) => sum + project.commits, 0),
  }));
  const empty = chartData.every((row) => row.completed === 0 && row.commits === 0);

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid gap-3 sm:grid-cols-4">
        {(
          [
            ['leadMedian', data.leadTime.median],
            ['leadP90', data.leadTime.p90],
            ['cycleMedian', data.cycleTime.median],
            ['cycleP90', data.cycleTime.p90],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-lg bg-muted/40 p-3">
            <dt className="text-xs text-muted-foreground">{t(key)}</dt>
            <dd className="mt-1 text-lg tabular-nums">{t('hours', { value: value.toFixed(1) })}</dd>
          </div>
        ))}
      </dl>

      <section>
        <h3 className="mb-2 text-sm font-medium">{t('blockers')}</h3>
        {data.blockers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('emptyBlockers')}</p>
        ) : (
          <ul className="divide-y divide-divider">
            {data.blockers.map((blocker) => (
              <li key={blocker.issueId} className="flex items-center justify-between gap-3 py-2">
                <Link
                  href={issuePath(ws, blocker.projectRef, blocker.sequenceNumber)}
                  className="min-w-0 truncate hover:underline"
                >
                  {blocker.identifier} · {blocker.title}
                </Link>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t('downstream', { count: blocker.downstream })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-medium">{t('throughput')}</h3>
        {empty ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ChartContainer dir="ltr" config={chartConfig} className="h-[220px] w-full">
            <BarChart data={chartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="week" tickLine={false} axisLine={false} tickMargin={8} fontSize={11} />
              <ChartTooltip isAnimationActive={false} content={<ChartTooltipContent />} />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar dataKey="completed" stackId="ship" fill="var(--color-completed)" radius={3} />
              <Bar dataKey="commits" stackId="ship" fill="var(--color-commits)" radius={3} />
            </BarChart>
          </ChartContainer>
        )}
      </section>
    </div>
  );
}
