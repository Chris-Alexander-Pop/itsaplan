'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  WalletCards,
} from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import ConfirmDialog from '@/components/common/overlay/ConfirmDialog';
import Modal from '@/components/common/overlay/Modal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { formatCost, formatCount } from '@/features/agent-analytics/utils/format';
import {
  type AgentBudget,
  type AgentBudgetInput,
  type BudgetPeriod,
  useAgentBudgetsQuery,
  useCreateAgentBudgetMutation,
  useDeleteAgentBudgetMutation,
  useUpdateAgentBudgetMutation,
} from './budgets.service';

const PERIOD_LABELS: Record<BudgetPeriod, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

function microsToUsdString(micros: number): string {
  const usd = micros / 1_000_000;
  return Number.isInteger(usd) ? String(usd) : usd.toFixed(2);
}

function formatMicros(micros: number): string {
  return formatCost(micros / 1_000_000);
}

function statusBadge(budget: AgentBudget) {
  if (budget.status === 'exceeded') {
    return (
      <Badge variant="destructive" className="gap-1">
        <ShieldAlert className="size-3" />
        {budget.hardStop ? 'Exceeded (Blocked)' : 'Exceeded'}
      </Badge>
    );
  }
  if (budget.status === 'warning') {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
      >
        <AlertTriangle className="size-3" />
        Warning
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    >
      <CheckCircle2 className="size-3" />
      Healthy
    </Badge>
  );
}

function BudgetModal({
  initial,
  saving,
  onSave,
  onClose,
}: {
  initial?: AgentBudget;
  saving: boolean;
  onSave: (input: AgentBudgetInput) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [period, setPeriod] = useState<BudgetPeriod>(initial?.period ?? 'monthly');
  const [usdLimit, setUsdLimit] = useState(
    initial ? microsToUsdString(initial.limitUsdMicros) : '50',
  );
  const [tokenLimit, setTokenLimit] = useState(
    initial?.limitTokens != null ? String(initial.limitTokens) : '',
  );
  const [warnThresholdPct, setWarnThresholdPct] = useState(
    String(initial?.warnThresholdPct ?? 80),
  );
  const [projectId, setProjectId] = useState(initial?.projectId != null ? String(initial.projectId) : '');
  const [agentId, setAgentId] = useState(initial?.agentId != null ? String(initial.agentId) : '');
  const [hardStop, setHardStop] = useState(initial?.hardStop ?? false);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);

  const parsedUsd = Number(usdLimit);
  const parsedWarn = Number(warnThresholdPct);
  const parsedTokens = tokenLimit.trim() === '' ? null : Number(tokenLimit);
  const isValid =
    name.trim().length > 0 &&
    Number.isFinite(parsedUsd) &&
    parsedUsd >= 0 &&
    Number.isFinite(parsedWarn) &&
    parsedWarn >= 1 &&
    parsedWarn <= 100 &&
    (parsedTokens == null || (Number.isFinite(parsedTokens) && parsedTokens >= 0));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValid) return;
    await onSave({
      name: name.trim(),
      period,
      limitUsdMicros: Math.round(parsedUsd * 1_000_000),
      limitTokens: parsedTokens == null ? null : Math.round(parsedTokens),
      warnThresholdPct: Math.round(parsedWarn),
      projectId: projectId.trim() ? Number(projectId) : null,
      agentId: agentId.trim() ? Number(agentId) : null,
      hardStop,
      enabled,
    });
  }

  return (
    <Modal
      title={initial ? 'Edit agent budget' : 'New agent budget'}
      description="Set a spend or token cap across the workspace, a single project, or one agent."
      onClose={onClose}
      wide
    >
      <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="budget-name">Name</Label>
            <Input
              id="budget-name"
              required
              autoFocus
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Monthly workspace cap"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="budget-period">Period</Label>
            <Select value={period} onValueChange={(v) => setPeriod(v as BudgetPeriod)}>
              <SelectTrigger id="budget-period" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">Daily (UTC)</SelectItem>
                <SelectItem value="weekly">Weekly (Mon–Sun UTC)</SelectItem>
                <SelectItem value="monthly">Monthly (UTC)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="budget-usd">Spend limit (USD)</Label>
            <Input
              id="budget-usd"
              type="number"
              step="0.01"
              min="0"
              required
              value={usdLimit}
              onChange={(e) => setUsdLimit(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="budget-tokens">Token limit (optional)</Label>
            <Input
              id="budget-tokens"
              type="number"
              step="1000"
              min="0"
              value={tokenLimit}
              onChange={(e) => setTokenLimit(e.target.value)}
              placeholder="Unlimited"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="budget-warn">Warning threshold (%)</Label>
            <Input
              id="budget-warn"
              type="number"
              step="1"
              min="1"
              max="100"
              required
              value={warnThresholdPct}
              onChange={(e) => setWarnThresholdPct(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="budget-project">Project ID (optional)</Label>
            <Input
              id="budget-project"
              type="number"
              min="1"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              placeholder="All projects in workspace"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="budget-agent">Agent ID (optional)</Label>
            <Input
              id="budget-agent"
              type="number"
              min="1"
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              placeholder="All agents"
            />
          </div>
        </div>

        <div className="space-y-3 rounded-lg border border-border/60 bg-muted/30 p-3.5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label htmlFor="budget-hard-stop" className="text-sm font-medium">
                Hard stop
              </Label>
              <p className="text-xs text-muted-foreground">
                Block new agent runs when this budget reaches 100%.
              </p>
            </div>
            <Switch id="budget-hard-stop" checked={hardStop} onCheckedChange={setHardStop} />
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-border/50 pt-3">
            <div>
              <Label htmlFor="budget-enabled" className="text-sm font-medium">
                Enabled
              </Label>
              <p className="text-xs text-muted-foreground">
                Actively track spend and evaluate warnings or hard stops.
              </p>
            </div>
            <Switch id="budget-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-border/50 pt-4">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={!isValid || saving}>
            {saving ? 'Saving…' : initial ? 'Save budget' : 'Create budget'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function WorkspaceAgentBudgetsPage({ workspaceId }: { workspaceId: number }) {
  const { data: budgets, isLoading, error } = useAgentBudgetsQuery(workspaceId);
  const createMutation = useCreateAgentBudgetMutation(workspaceId);
  const updateMutation = useUpdateAgentBudgetMutation(workspaceId);
  const deleteMutation = useDeleteAgentBudgetMutation(workspaceId);

  const [editing, setEditing] = useState<AgentBudget | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AgentBudget | null>(null);

  const activeBudgets = (budgets ?? []).filter((b) => b.enabled);
  const warningCount = activeBudgets.filter((b) => b.status === 'warning').length;
  const exceededCount = activeBudgets.filter((b) => b.status === 'exceeded').length;
  const hardStopCount = activeBudgets.filter((b) => b.hardStop).length;
  const highestSpend = activeBudgets.reduce((max, b) => Math.max(max, b.spendUsdMicros), 0);

  async function handleSave(input: AgentBudgetInput) {
    if (editing === 'new') {
      await createMutation.mutateAsync(input);
    } else if (editing) {
      await updateMutation.mutateAsync({ budgetId: editing.id, patch: input });
    }
    setEditing(null);
  }

  return (
    <SectionPageView
      title="Agent Budgets"
      description="Monitor spend and token usage across your workspace with daily, weekly, or monthly limits and optional hard stops."
      wide
      actions={
        <Button onClick={() => setEditing('new')} size="sm">
          <Plus className="size-4" />
          New budget
        </Button>
      }
    >
      {isLoading ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
          <Skeleton className="h-48 w-full" />
        </div>
      ) : error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
          Failed to load agent budgets.
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl bg-card p-5 shadow-sm">
              <p className="text-xs text-muted-foreground">Active budgets</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{activeBudgets.length}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {budgets?.length ?? 0} total configured
              </p>
            </div>
            <div className="rounded-xl bg-card p-5 shadow-sm">
              <p className="text-xs text-muted-foreground">Peak period spend</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {formatMicros(highestSpend)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Highest active budget window</p>
            </div>
            <div className="rounded-xl bg-card p-5 shadow-sm">
              <p className="text-xs text-muted-foreground">Warnings / exceeded</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {warningCount} /{' '}
                <span className={exceededCount > 0 ? 'text-destructive' : ''}>{exceededCount}</span>
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Live threshold evaluation</p>
            </div>
            <div className="rounded-xl bg-card p-5 shadow-sm">
              <p className="text-xs text-muted-foreground">Hard stops enabled</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{hardStopCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">Caps that block new runs</p>
            </div>
          </div>

          {!budgets || budgets.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-16 text-center">
              <WalletCards className="mb-3 size-8 text-muted-foreground" />
              <h3 className="text-sm font-semibold">No agent budgets configured</h3>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                Create daily, weekly, or monthly spend caps to track costs and optionally block runs
                when a limit is hit.
              </p>
              <Button onClick={() => setEditing('new')} size="sm" className="mt-4">
                <Plus className="size-4" />
                Create your first budget
              </Button>
            </div>
          ) : (
            <div className="grid gap-4">
              {budgets.map((budget) => {
                const barWidth = Math.min(100, Math.max(0, budget.percentUsed));
                const barColor =
                  budget.status === 'exceeded'
                    ? 'bg-destructive'
                    : budget.status === 'warning'
                      ? 'bg-amber-500'
                      : 'bg-emerald-500';
                const scopeLabel = budget.projectName
                  ? `Project: ${budget.projectName}`
                  : budget.projectId != null
                    ? `Project #${budget.projectId}`
                    : 'All projects';
                const agentLabel = budget.agentName
                  ? `Agent: ${budget.agentName}`
                  : budget.agentId != null
                    ? `Agent #${budget.agentId}`
                    : 'All agents';

                return (
                  <div
                    key={budget.id}
                    className={cn(
                      'rounded-xl bg-card p-5 shadow-sm transition-opacity',
                      !budget.enabled && 'opacity-60',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold">{budget.name}</h3>
                          <Badge variant="secondary">{PERIOD_LABELS[budget.period]}</Badge>
                          {statusBadge(budget)}
                          {budget.hardStop && (
                            <Badge variant="outline">Hard stop</Badge>
                          )}
                          {!budget.enabled && (
                            <Badge variant="outline" className="text-muted-foreground">
                              Paused
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {scopeLabel} · {agentLabel} · Warn at {budget.warnThresholdPct}%
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <Switch
                          checked={budget.enabled}
                          onCheckedChange={(checked) =>
                            void updateMutation.mutateAsync({
                              budgetId: budget.id,
                              patch: { enabled: checked },
                            })
                          }
                          aria-label={`Toggle ${budget.name}`}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setEditing(budget)}
                          aria-label={`Edit ${budget.name}`}
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setDeleting(budget)}
                          aria-label={`Delete ${budget.name}`}
                        >
                          <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                        </Button>
                      </div>
                    </div>

                    <div className="mt-4 space-y-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <span className="font-medium tabular-nums">
                          {formatMicros(budget.spendUsdMicros)} /{' '}
                          {formatMicros(budget.limitUsdMicros)}
                        </span>
                        <span className="text-muted-foreground tabular-nums">
                          {budget.percentUsed.toFixed(1)}% used
                        </span>
                      </div>
                      <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn('h-full transition-all', barColor)}
                          style={{ width: `${barWidth}%` }}
                        />
                        <div
                          className="absolute inset-y-0 w-0.5 bg-foreground/30"
                          style={{ left: `${budget.warnThresholdPct}%` }}
                          title={`Warning threshold: ${budget.warnThresholdPct}%`}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          Tokens:{' '}
                          <span className="font-medium text-foreground tabular-nums">
                            {formatCount(budget.spendTokens)}
                          </span>
                          {budget.limitTokens != null
                            ? ` / ${formatCount(budget.limitTokens)}`
                            : ' (unlimited)'}
                        </span>
                        <span>Since {budget.periodStart.slice(0, 10)} UTC</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {editing && (
        <BudgetModal
          initial={editing === 'new' ? undefined : editing}
          saving={createMutation.isPending || updateMutation.isPending}
          onSave={handleSave}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteMutation.mutateAsync(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          <p className="text-sm text-muted-foreground">
            This removes the budget and stops tracking its limits immediately. Historical spend data
            is unaffected.
          </p>
        </ConfirmDialog>
      )}
    </SectionPageView>
  );
}
