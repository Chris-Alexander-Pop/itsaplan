'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  BotIcon,
  CheckCircle2Icon,
  Loader2Icon,
  WrenchIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { request } from '@/lib/api/core/client';
import type { ExecutionMode } from '@/lib/api/endpoints/runnerQueue';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { runnerQueuePath } from '@/utils/paths';
import ExecutionModeToggle from '@/features/runner-queue/components/ExecutionModeToggle';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { EnrichedPullRequest } from '../types';

export interface DispatchAgentOption {
  id: number;
  teamId: number;
  teamName: string;
  username: string;
  name: string;
  kind: 'external' | 'internal';
  model: string | null;
  harnessModels: string[];
  executionMode: ExecutionMode;
  harness: string | null;
  runnerState: 'push' | 'online' | 'offline' | 'never' | null;
}

interface DispatchAgentsResponse {
  agents: DispatchAgentOption[];
}

interface DispatchPrBody {
  agentId: number;
  model?: string | null;
  executionMode: ExecutionMode;
}

export interface DispatchPrResponse {
  runId: number;
  agentId: number;
  projectId: number;
  projectRef: string;
  mode: 'review' | 'fix';
  executionMode: ExecutionMode;
  harness: string | null;
  prNumber: number;
}

function pickDefaultAgent(agents: DispatchAgentOption[]): DispatchAgentOption | undefined {
  return (
    agents.find((a) => a.kind === 'external' && (a.runnerState === 'online' || a.runnerState === 'push')) ??
    agents.find((a) => a.kind === 'external') ??
    agents[0]
  );
}

function formatAgentOptionLabel(agent: DispatchAgentOption): string {
  const status =
    agent.kind === 'internal'
      ? 'internal'
      : agent.runnerState === 'online'
        ? 'online'
        : agent.runnerState === 'push'
          ? 'push'
          : agent.runnerState === 'offline'
            ? 'offline'
            : 'external';
  return `@${agent.username} (${status})`;
}

export interface PrDispatchBarProps {
  workspaceId: number;
  pr: EnrichedPullRequest;
}

export function PrDispatchBar({ workspaceId, pr }: PrDispatchBarProps) {
  const ws = useWorkspaceSlug();
  const router = useRouter();
  const modelListId = useId();

  const agentsQuery = useQuery({
    queryKey: ['pull-requests', 'dispatch-agents', workspaceId],
    queryFn: () =>
      request<DispatchAgentsResponse>(
        `/workspaces/${workspaceId}/pull-requests/dispatch-agents`,
      ),
    staleTime: 30_000,
  });

  const agents = useMemo(() => agentsQuery.data?.agents ?? [], [agentsQuery.data]);
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [model, setModel] = useState('');
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('headless');
  const [lastRun, setLastRun] = useState<DispatchPrResponse | null>(null);

  const selectedAgent = useMemo(
    () =>
      (selectedAgentId != null ? agents.find((a) => a.id === selectedAgentId) : undefined) ??
      pickDefaultAgent(agents),
    [agents, selectedAgentId],
  );

  // Sync defaults when the selected agent changes or first loads.
  useEffect(() => {
    if (!selectedAgent) return;
    if (selectedAgentId === null) setSelectedAgentId(selectedAgent.id);
    setExecutionMode(selectedAgent.executionMode);
    setModel(selectedAgent.model ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgent?.id]);

  // Reset confirmation pill when switching to a different PR.
  useEffect(() => {
    setLastRun(null);
  }, [pr.repositoryId, pr.number]);

  const dispatchMutation = useMutation({
    mutationFn: ({ mode, body }: { mode: 'review' | 'fix'; body: DispatchPrBody }) => {
      const endpoint = mode === 'review' ? 'dispatch-review' : 'dispatch-fix';
      return request<DispatchPrResponse>(
        `/workspaces/${workspaceId}/pull-requests/${pr.repositoryId}/${pr.number}/${endpoint}`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
      );
    },
    onSuccess: (result) => {
      setLastRun(result);
      const runUrl = `${runnerQueuePath(ws, result.projectRef)}/${result.runId}`;
      const label = result.mode === 'review' ? 'PR review' : 'PR fix-up';
      toast.success(`${label} queued as run #${result.runId}.`, {
        action: {
          label: 'View run',
          onClick: () => router.push(runUrl),
        },
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to dispatch agent run.');
    },
  });

  const handleDispatch = (mode: 'review' | 'fix') => {
    if (!selectedAgent) {
      toast.error('Select an agent first.');
      return;
    }
    const trimmedModel = model.trim();
    dispatchMutation.mutate({
      mode,
      body: {
        agentId: selectedAgent.id,
        executionMode,
        ...(trimmedModel ? { model: trimmedModel } : {}),
      },
    });
  };

  const highlightFix = pr.ciStatus === 'failure' || pr.reviewDecision === 'changes_requested';
  const isDisabled =
    pr.state === 'merged' ||
    agentsQuery.isLoading ||
    !selectedAgent ||
    dispatchMutation.isPending;

  const activeMode = dispatchMutation.isPending ? dispatchMutation.variables?.mode : null;
  const lastRunUrl = lastRun ? `${runnerQueuePath(ws, lastRun.projectRef)}/${lastRun.runId}` : null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {agentsQuery.isLoading ? (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2Icon className="size-3 animate-spin" />
          Loading agents…
        </span>
      ) : agents.length === 0 ? (
        <span className="text-xs text-muted-foreground">No dispatch agents configured</span>
      ) : (
        <>
          <select
            aria-label="Dispatch agent"
            value={selectedAgent?.id ?? ''}
            onChange={(event) => {
              const nextId = Number(event.target.value);
              setSelectedAgentId(Number.isFinite(nextId) ? nextId : null);
            }}
            disabled={dispatchMutation.isPending}
            className="h-7 max-w-[170px] rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {formatAgentOptionLabel(agent)}
              </option>
            ))}
          </select>

          <Input
            list={modelListId}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="Model (default)"
            aria-label="Model override"
            disabled={dispatchMutation.isPending}
            className="h-7 w-32 bg-background text-xs"
          />
          <datalist id={modelListId}>
            {(selectedAgent?.harnessModels ?? []).map((candidate) => (
              <option key={candidate} value={candidate} />
            ))}
          </datalist>

          <ExecutionModeToggle
            value={executionMode}
            onChange={setExecutionMode}
            disabled={dispatchMutation.isPending}
          />
        </>
      )}

      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2.5 text-xs"
        disabled={isDisabled}
        onClick={() => handleDispatch('review')}
      >
        {activeMode === 'review' ? (
          <Loader2Icon className="size-3 animate-spin" />
        ) : (
          <BotIcon className="size-3" />
        )}
        Dispatch Review
      </Button>

      <Button
        size="sm"
        variant={highlightFix ? 'default' : 'outline'}
        className={cn(
          'h-7 px-2.5 text-xs',
          highlightFix &&
            'bg-amber-600 text-white hover:bg-amber-700 dark:bg-amber-600 dark:hover:bg-amber-500',
        )}
        disabled={isDisabled}
        onClick={() => handleDispatch('fix')}
      >
        {activeMode === 'fix' ? (
          <Loader2Icon className="size-3 animate-spin" />
        ) : (
          <WrenchIcon className="size-3" />
        )}
        Dispatch Fix
      </Button>

      {lastRun && lastRunUrl && (
        <Link
          href={lastRunUrl}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
        >
          <CheckCircle2Icon className="size-3 shrink-0" />
          Run #{lastRun.runId}
        </Link>
      )}
    </div>
  );
}
