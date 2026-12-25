'use client';

import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertCircle, Clock, TrendingUp } from 'lucide-react';
import { request } from '@/lib/api/core/client';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ReportWidgetType } from '@/features/dashboards/utils/widgetPreviews';

export interface ProReportWidgetMeta {
  type: ReportWidgetType;
  title: string;
  description: string;
  defaultColSpan: 6 | 12;
}

export const PRO_REPORT_WIDGET_CATALOG: ProReportWidgetMeta[] = [
  {
    type: 'report_figures',
    title: 'Key Figures',
    description: 'Open, in progress, completed, overdue, unassigned, and weekly velocity.',
    defaultColSpan: 12,
  },
  {
    type: 'report_compare',
    title: 'Project Comparison',
    description: 'Compare open, active, and completed work across workspace projects.',
    defaultColSpan: 12,
  },
  {
    type: 'report_flow',
    title: 'Cumulative Flow',
    description: 'Issue distribution across backlog, unstarted, started, and completed over time.',
    defaultColSpan: 6,
  },
  {
    type: 'report_cycle_time',
    title: 'Cycle Time',
    description: 'Average, median, p90 cycle time and duration distribution.',
    defaultColSpan: 6,
  },
  {
    type: 'report_stuck',
    title: 'Stuck Items',
    description: 'Active issues sitting longest in their current workflow state.',
    defaultColSpan: 6,
  },
  {
    type: 'report_time',
    title: 'Time Logged',
    description: 'Logged versus estimated hours and top time-consuming issues.',
    defaultColSpan: 6,
  },
  {
    type: 'report_forecast',
    title: 'Velocity Forecast',
    description: '8-week throughput trend and projected completion date for open work.',
    defaultColSpan: 6,
  },
  {
    type: 'report_table',
    title: 'Recent Work Table',
    description: 'Snapshot of recently updated issues across selected projects.',
    defaultColSpan: 6,
  },
  {
    type: 'roadmap',
    title: 'Initiative Roadmap',
    description: 'Workspace initiatives with timelines and issue completion progress.',
    defaultColSpan: 12,
  },
];

interface ReportWidgetResponse {
  type: ReportWidgetType;
  workspaceId: number;
  projectId: number | null;
  days: number;
  generatedAt: string;
  data: Record<string, unknown>;
}

const COLORS = {
  backlog: '#94a3b8',
  unstarted: '#64748b',
  started: '#3b82f6',
  completed: '#10b981',
  overdue: '#ef4444',
  accent: '#6366f1',
};

function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0h';
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0h';
  const h = minutes / 60;
  return h >= 10 ? `${Math.round(h)}h` : `${h.toFixed(1)}h`;
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex h-40 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
      {message}
    </div>
  );
}

export function ProReportWidget({
  workspaceId,
  type,
  projectId,
  days = 30,
}: {
  workspaceId: number;
  type: ReportWidgetType;
  projectId?: number | null;
  days?: number;
}) {
  const query = useQuery({
    queryKey: ['pro-report-widget', workspaceId, type, projectId ?? 'all', days],
    queryFn: () => {
      const params = new URLSearchParams({ type, days: String(days) });
      if (projectId != null) params.set('projectId', String(projectId));
      return request<ReportWidgetResponse>(
        `/workspaces/${workspaceId}/dashboards/report-widget?${params.toString()}`,
      );
    },
    staleTime: 30_000,
  });

  if (query.isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-6 w-1/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div className="flex h-36 items-center justify-center gap-2 text-xs text-destructive">
        <AlertCircle className="size-4" />
        <span>Failed to load widget data</span>
      </div>
    );
  }

  const data = query.data.data;

  switch (type) {
    case 'report_figures': {
      const tiles = [
        { label: 'Open issues', value: Number(data.open ?? 0), tone: 'text-foreground' },
        { label: 'In progress', value: Number(data.inProgress ?? 0), tone: 'text-blue-600 dark:text-blue-400' },
        { label: `Completed (${days}d)`, value: Number(data.completed ?? 0), tone: 'text-emerald-600 dark:text-emerald-400' },
        { label: 'Overdue', value: Number(data.overdue ?? 0), tone: 'text-rose-600 dark:text-rose-400' },
        { label: 'Unassigned', value: Number(data.unassigned ?? 0), tone: 'text-amber-600 dark:text-amber-400' },
        { label: 'Velocity / wk', value: Number(data.weeklyVelocity ?? 0), tone: 'text-indigo-600 dark:text-indigo-400' },
      ];
      return (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {tiles.map((tile) => (
            <div key={tile.label} className="rounded-lg border bg-muted/30 p-3">
              <div className={`text-2xl font-semibold tabular-nums ${tile.tone}`}>
                {tile.value}
              </div>
              <div className="mt-1 truncate text-xs text-muted-foreground">{tile.label}</div>
            </div>
          ))}
        </div>
      );
    }

    case 'report_compare': {
      const projects = (data.projects as Array<{
        projectId: number;
        projectKey: string;
        projectName: string;
        open: number;
        inProgress: number;
        completed: number;
        overdue: number;
        completionRate: number;
      }>) ?? [];
      if (projects.length === 0) return <EmptyState message="No projects found in scope." />;
      return (
        <div className="space-y-4">
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={projects} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                <XAxis dataKey="projectKey" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="open" name="Open" stackId="a" fill={COLORS.backlog} radius={[0, 0, 0, 0]} />
                <Bar dataKey="inProgress" name="In progress" stackId="a" fill={COLORS.started} />
                <Bar dataKey="completed" name={`Completed (${days}d)`} stackId="a" fill={COLORS.completed} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {projects.slice(0, 4).map((p) => (
              <div key={p.projectId} className="space-y-1 rounded-md border p-2.5 text-xs">
                <div className="flex items-center justify-between font-medium">
                  <span className="truncate">{p.projectName}</span>
                  <span className="tabular-nums text-muted-foreground">{p.completionRate}%</span>
                </div>
                <Progress value={p.completionRate} className="h-1.5" />
              </div>
            ))}
          </div>
        </div>
      );
    }

    case 'report_flow': {
      const points = (data.points as Array<{
        date: string;
        backlog: number;
        unstarted: number;
        started: number;
        completed: number;
      }>) ?? [];
      if (points.length === 0) return <EmptyState message="No flow history available." />;
      return (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.slice(5)} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip />
              <Area type="monotone" dataKey="completed" stackId="1" stroke={COLORS.completed} fill={COLORS.completed} fillOpacity={0.7} name="Completed" />
              <Area type="monotone" dataKey="started" stackId="1" stroke={COLORS.started} fill={COLORS.started} fillOpacity={0.7} name="In progress" />
              <Area type="monotone" dataKey="unstarted" stackId="1" stroke={COLORS.unstarted} fill={COLORS.unstarted} fillOpacity={0.5} name="Unstarted" />
              <Area type="monotone" dataKey="backlog" stackId="1" stroke={COLORS.backlog} fill={COLORS.backlog} fillOpacity={0.4} name="Backlog" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      );
    }

    case 'report_cycle_time': {
      const sampleSize = Number(data.sampleSize ?? 0);
      const buckets = (data.buckets as Array<{ label: string; count: number }>) ?? [];
      return (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="text-lg font-semibold tabular-nums">{formatHours(Number(data.avgHours ?? 0))}</div>
              <div className="text-[11px] text-muted-foreground">Average</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="text-lg font-semibold tabular-nums">{formatHours(Number(data.medianHours ?? 0))}</div>
              <div className="text-[11px] text-muted-foreground">Median (p50)</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="text-lg font-semibold tabular-nums">{formatHours(Number(data.p90Hours ?? 0))}</div>
              <div className="text-[11px] text-muted-foreground">p90 ({sampleSize} done)</div>
            </div>
          </div>
          {sampleSize === 0 ? (
            <EmptyState message="No completed issues in this window." />
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={buckets} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Issues" fill={COLORS.accent} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      );
    }

    case 'report_stuck': {
      const items = (data.items as Array<{
        id: number;
        key: string;
        title: string;
        priority: string | null;
        columnName: string;
        hoursInState: number;
      }>) ?? [];
      if (items.length === 0) return <EmptyState message="No stuck items right now." />;
      return (
        <div className="max-h-64 space-y-2 overflow-y-auto pe-1">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-medium text-muted-foreground">{item.key}</span>
                  <span className="truncate font-medium">{item.title}</span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <Badge variant="secondary" className="text-[10px]">
                    {item.columnName}
                  </Badge>
                  {item.priority && (
                    <span className="capitalize text-muted-foreground">{item.priority}</span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1 font-mono font-semibold text-amber-600 dark:text-amber-400">
                <Clock className="size-3" />
                {formatHours(item.hoursInState)}
              </div>
            </div>
          ))}
        </div>
      );
    }

    case 'report_time': {
      const logged = Number(data.totalLoggedMinutes ?? 0);
      const estimated = Number(data.totalEstimatedMinutes ?? 0);
      const daily = ((data.daily as Array<{ date: string; minutes: number }>) ?? []).map((d) => ({
        date: d.date,
        hours: Number((d.minutes / 60).toFixed(2)),
      }));
      const topIssues = (data.topIssues as Array<{ id: number; key: string; title: string; minutes: number }>) ?? [];
      const pct = estimated > 0 ? Math.min(100, Math.round((logged / estimated) * 100)) : 0;
      return (
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <span className="text-2xl font-semibold tabular-nums">{formatMinutes(logged)}</span>
              <span className="ms-1.5 text-xs text-muted-foreground">
                logged / {formatMinutes(estimated)} estimated
              </span>
            </div>
            {estimated > 0 && <Badge variant="outline">{pct}%</Badge>}
          </div>
          {estimated > 0 && <Progress value={pct} className="h-1.5" />}
          {daily.length > 0 ? (
            <div className="h-32 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={daily}>
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Bar dataKey="hours" name="Hours" fill={COLORS.started} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No worklog entries in the last {days} days.</p>
          )}
          {topIssues.length > 0 && (
            <div className="space-y-1 border-t pt-2 text-xs">
              {topIssues.slice(0, 3).map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    <span className="me-1.5 font-mono text-muted-foreground">{item.key}</span>
                    {item.title}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums">{formatMinutes(item.minutes)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    case 'report_table': {
      const rows = (data.rows as Array<{
        id: number;
        key: string;
        title: string;
        projectKey: string;
        columnName: string;
        priority: string | null;
        assigneeName: string | null;
        dueDate: string | null;
      }>) ?? [];
      if (rows.length === 0) return <EmptyState message="No issues found." />;
      return (
        <div className="max-h-64 overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Key</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Assignee</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-mono text-xs">{row.key}</TableCell>
                  <TableCell className="max-w-[180px] truncate text-xs font-medium">{row.title}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="text-[10px]">
                      {row.columnName}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs capitalize text-muted-foreground">
                    {row.priority ?? '—'}
                  </TableCell>
                  <TableCell className="truncate text-xs text-muted-foreground">
                    {row.assigneeName ?? 'Unassigned'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      );
    }

    case 'report_forecast': {
      const remainingOpen = Number(data.remainingOpen ?? 0);
      const avg = Number(data.avgWeeklyVelocity ?? 0);
      const projectedWeeks = data.projectedWeeks != null ? Number(data.projectedWeeks) : null;
      const projectedDate = typeof data.projectedDate === 'string' ? data.projectedDate : null;
      const weeks = (data.weeks as Array<{ week: string; completed: number }>) ?? [];
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="flex items-center gap-1 text-lg font-semibold tabular-nums">
                <TrendingUp className="size-4 text-emerald-500" />
                {avg}/wk
              </div>
              <div className="text-[11px] text-muted-foreground">Avg velocity</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="text-lg font-semibold tabular-nums">{remainingOpen}</div>
              <div className="text-[11px] text-muted-foreground">Remaining open</div>
            </div>
            <div className="rounded-md border bg-muted/30 p-2.5">
              <div className="text-lg font-semibold tabular-nums">
                {projectedWeeks != null ? `${projectedWeeks}w` : '—'}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {projectedDate ? `Est. ${projectedDate}` : 'Need velocity'}
              </div>
            </div>
          </div>
          {weeks.length === 0 ? (
            <EmptyState message="No throughput history yet." />
          ) : (
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeks}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                  <XAxis dataKey="week" tick={{ fontSize: 10 }} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  {avg > 0 && (
                    <ReferenceLine y={avg} stroke={COLORS.completed} strokeDasharray="4 4" />
                  )}
                  <Bar dataKey="completed" name="Completed" fill={COLORS.accent} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      );
    }

    case 'roadmap': {
      const initiatives = (data.initiatives as Array<{
        id: number;
        title: string;
        status: string;
        priority: string | null;
        teamName: string | null;
        startDate: string;
        targetDate: string | null;
        totalIssues: number;
        completedIssues: number;
        progressPct: number;
      }>) ?? [];
      if (initiatives.length === 0) {
        return <EmptyState message="No initiatives created in this workspace yet." />;
      }

      const timestamps = initiatives.flatMap((init) => {
        const start = new Date(init.startDate).getTime();
        const end = init.targetDate ? new Date(init.targetDate).getTime() : start + 30 * 86_400_000;
        return [start, end];
      });
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps, minTs + 7 * 86_400_000);
      const span = maxTs - minTs;

      return (
        <div className="space-y-3">
          {initiatives.map((init) => {
            const start = new Date(init.startDate).getTime();
            const end = init.targetDate ? new Date(init.targetDate).getTime() : start + 30 * 86_400_000;
            const leftPct = Math.max(0, Math.min(96, ((start - minTs) / span) * 100));
            const widthPct = Math.max(6, Math.min(100 - leftPct, ((end - start) / span) * 100));
            return (
              <div key={init.id} className="space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium">{init.title}</span>
                    <Badge variant="secondary" className="text-[10px] capitalize">
                      {init.status}
                    </Badge>
                    {init.teamName && (
                      <span className="text-muted-foreground">{init.teamName}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
                    <span>
                      {init.completedIssues}/{init.totalIssues} ({init.progressPct}%)
                    </span>
                    <span className="font-mono text-[11px]">
                      {init.startDate} → {init.targetDate ?? 'TBD'}
                    </span>
                  </div>
                </div>
                <div className="relative h-5 w-full overflow-hidden rounded bg-muted">
                  <div
                    className="absolute inset-y-0.5 overflow-hidden rounded bg-indigo-500/25 ring-1 ring-indigo-500/40"
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  >
                    <div
                      className="h-full bg-indigo-500/80 transition-all"
                      style={{ width: `${init.progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      );
    }
  }
}

export default ProReportWidget;
