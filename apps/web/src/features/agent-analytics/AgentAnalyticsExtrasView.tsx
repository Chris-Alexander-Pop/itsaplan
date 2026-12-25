'use client';

import { useQuery } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';
import type { AgentAnalyticsScope } from '@/lib/api/endpoints/agentAnalytics';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import Panel from './components/Panel';
import { formatCost, formatCount } from './utils/format';

interface BreakdownSummary {
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  failureRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  avgDurationMs: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number | null;
}

interface ModelBreakdownRow {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  sharePct: number;
}

interface ProjectBreakdownRow {
  projectId: number;
  name: string;
  runs: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

interface AgentBreakdownRow {
  agentId: number;
  name: string;
  runs: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  p50DurationMs: number | null;
  p90DurationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

interface AgentAnalyticsBreakdown {
  from: string;
  to: string;
  days: number;
  summary: BreakdownSummary;
  byModel: ModelBreakdownRow[];
  byProject: ProjectBreakdownRow[];
  byAgent: AgentBreakdownRow[];
}

function formatDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const min = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return `${min}m ${remSec}s`;
}

function formatRatePct(rate: number | null): string {
  if (rate == null) return '—';
  return `${rate.toFixed(1)}%`;
}

export default function AgentAnalyticsExtrasView({
  scope,
  days,
}: {
  scope: AgentAnalyticsScope;
  days: number;
}) {
  const workspaceId = 'workspaceId' in scope ? scope.workspaceId : null;

  const { data, isLoading, error } = useQuery({
    queryKey: ['agent-analytics-breakdown', workspaceId, days],
    queryFn: () =>
      request<AgentAnalyticsBreakdown>(
        `/workspaces/${workspaceId}/agent-analytics/breakdown?days=${days}`,
      ),
    enabled: workspaceId != null,
  });

  if (workspaceId == null) return null;

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (error || !data) {
    return null;
  }

  const { summary, byModel, byProject, byAgent } = data;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl bg-card p-4 shadow-sm">
          <p className="text-xs text-muted-foreground">Success rate</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {formatRatePct(summary.successRate)}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {summary.succeededRuns} succeeded
          </p>
        </div>
        <div className="rounded-xl bg-card p-4 shadow-sm">
          <p className="text-xs text-muted-foreground">Failure rate</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-destructive">
            {formatRatePct(summary.failureRate)}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {summary.failedRuns} failed
          </p>
        </div>
        <div className="rounded-xl bg-card p-4 shadow-sm">
          <p className="text-xs text-muted-foreground">p50 duration</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {formatDuration(summary.p50DurationMs)}
          </p>
          <p className="text-xs text-muted-foreground">Median run time</p>
        </div>
        <div className="rounded-xl bg-card p-4 shadow-sm">
          <p className="text-xs text-muted-foreground">p90 duration</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {formatDuration(summary.p90DurationMs)}
          </p>
          <p className="text-xs text-muted-foreground">90th percentile</p>
        </div>
        <div className="rounded-xl bg-card p-4 shadow-sm">
          <p className="text-xs text-muted-foreground">Avg duration</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">
            {formatDuration(summary.avgDurationMs)}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {summary.totalRuns} total runs
          </p>
        </div>
      </div>

      <Panel
        title="Model cost breakdown"
        description={`Cost and token share by provider and model over the last ${data.days} days.`}
        value={formatCost(summary.totalCostUsd)}
        valueLabel="Total estimated cost"
      >
        {byModel.length === 0 ? (
          <p className="text-xs text-muted-foreground">No model inference calls in this window.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Input</TableHead>
                <TableHead className="text-right">Output</TableHead>
                <TableHead className="text-right">Share</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {byModel.map((row) => (
                <TableRow key={`${row.provider}/${row.model}`}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-[11px]">
                        {row.provider || 'unknown'}
                      </Badge>
                      <span className="font-mono text-xs">{row.model || 'unknown'}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(row.calls)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(row.inputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCount(row.outputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.sharePct.toFixed(1)}%
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatCost(row.costUsd)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title="Project spend & latency"
          description="Per-project spend, reliability, and latency percentiles."
        >
          {byProject.length === 0 ? (
            <p className="text-xs text-muted-foreground">No project runs recorded in this window.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Success</TableHead>
                  <TableHead className="text-right">p50 / p90</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byProject.map((row) => (
                  <TableRow key={row.projectId}>
                    <TableCell className="font-medium">
                      {row.name || `Project #${row.projectId}`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatRatePct(row.successRate)}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {formatDuration(row.p50DurationMs)} / {formatDuration(row.p90DurationMs)}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatCost(row.costUsd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>

        <Panel
          title="Agent reliability & latency"
          description="Per-agent spend, success rate, and p50/p90 duration."
        >
          {byAgent.length === 0 ? (
            <p className="text-xs text-muted-foreground">No agent runs recorded in this window.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agent</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Success</TableHead>
                  <TableHead className="text-right">p50 / p90</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byAgent.map((row) => (
                  <TableRow key={row.agentId}>
                    <TableCell className="font-medium">
                      {row.name || `Agent #${row.agentId}`}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatRatePct(row.successRate)}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {formatDuration(row.p50DurationMs)} / {formatDuration(row.p90DurationMs)}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatCost(row.costUsd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>
      </div>
    </div>
  );
}
