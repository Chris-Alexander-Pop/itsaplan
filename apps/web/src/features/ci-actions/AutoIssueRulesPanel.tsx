'use client';

import { useMemo, useState } from 'react';
import { BotIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useProjectsQuery } from '@/services/projects.service';
import { useAiAgentsQuery } from '@/services/aiAgents.service';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useCiAutoIssueRulesQuery,
  useCreateAutoIssueRuleMutation,
  useDeleteAutoIssueRuleMutation,
  useUpdateAutoIssueRuleMutation,
} from './ciActions.service';

const PRIORITY_OPTIONS = [
  { value: 0, label: 'P0 · Urgent' },
  { value: 1, label: 'P1 · High' },
  { value: 2, label: 'P2 · Medium' },
  { value: 3, label: 'P3 · Low' },
  { value: 4, label: 'P4 · Lowest' },
];

function priorityLabel(priority: number): string {
  return PRIORITY_OPTIONS.find((opt) => opt.value === priority)?.label ?? `P${priority}`;
}

export function AutoIssueRulesPanel() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const projectsQuery = useProjectsQuery();
  const rulesQuery = useCiAutoIssueRulesQuery(workspaceId);
  const createMutation = useCreateAutoIssueRuleMutation(workspaceId);
  const updateMutation = useUpdateAutoIssueRuleMutation(workspaceId);
  const deleteMutation = useDeleteAutoIssueRuleMutation(workspaceId);

  const workspaceProjects = useMemo(() => {
    if (!workspace) return [];
    return (projectsQuery.data ?? [])
      .filter((p) => p.workspaceSlug === workspace.slug && p.archivedAt == null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [projectsQuery.data, workspace]);

  const [selectedProjectRef, setSelectedProjectRef] = useState<string>('');
  const [workflowPattern, setWorkflowPattern] = useState('*');
  const [branchPattern, setBranchPattern] = useState('main');
  const [priority, setPriority] = useState(1);
  const [agentId, setAgentId] = useState<string>('');

  const activeProject = useMemo(() => {
    if (selectedProjectRef) {
      return workspaceProjects.find((p) => p.ref === selectedProjectRef) ?? null;
    }
    return workspaceProjects[0] ?? null;
  }, [workspaceProjects, selectedProjectRef]);

  const agentsQuery = useAiAgentsQuery(activeProject?.teamId ?? null, activeProject?.id);
  const agents = agentsQuery.data ?? [];

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;
    try {
      await createMutation.mutateAsync({
        projectKey: activeProject.ref,
        input: {
          workflowPattern: workflowPattern.trim() || '*',
          branchPattern: branchPattern.trim() || 'main',
          priority,
          autoDelegateAgentId: agentId ? Number(agentId) : null,
          enabled: true,
        },
      });
      setWorkflowPattern('*');
      setBranchPattern('main');
      setPriority(1);
      setAgentId('');
      toast.success('Auto-issue rule created');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create rule');
    }
  };

  const handleToggle = async (ruleId: number, enabled: boolean) => {
    try {
      await updateMutation.mutateAsync({ ruleId, patch: { enabled } });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update rule');
    }
  };

  const handleDelete = async (ruleId: number) => {
    try {
      await deleteMutation.mutateAsync(ruleId);
      toast.success('Auto-issue rule deleted');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete rule');
    }
  };

  const rules = rulesQuery.data ?? [];

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold text-foreground">Auto-Issue Rules</h2>
        <p className="text-xs text-muted-foreground">
          Automatically create or update an issue in the project&apos;s default Todo column when a
          matching CI workflow fails. Existing open issues for the same workflow and branch receive
          a comment instead of duplicates.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="grid grid-cols-1 gap-2 rounded-md border border-border bg-muted/30 p-3 md:grid-cols-6"
      >
        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium text-muted-foreground">Project</label>
          <select
            value={activeProject?.ref ?? ''}
            onChange={(e) => {
              setSelectedProjectRef(e.target.value);
              setAgentId('');
            }}
            aria-label="Rule project"
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
            required
          >
            {workspaceProjects.map((project) => (
              <option key={project.id} value={project.ref}>
                {project.key} — {project.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium text-muted-foreground">Workflow pattern</label>
          <Input
            value={workflowPattern}
            onChange={(e) => setWorkflowPattern(e.target.value)}
            placeholder="*, CI, Deploy*"
            className="h-8 text-xs font-mono"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium text-muted-foreground">Branch pattern</label>
          <Input
            value={branchPattern}
            onChange={(e) => setBranchPattern(e.target.value)}
            placeholder="main, release/*"
            className="h-8 text-xs font-mono"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium text-muted-foreground">Priority</label>
          <select
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value))}
            aria-label="Rule priority"
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            {PRIORITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            Auto-delegate agent
          </label>
          <select
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            aria-label="Auto-delegate agent"
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="">None</option>
            {agents.map((agent) => (
              <option key={agent.id} value={String(agent.id)}>
                @{agent.username}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-end">
          <Button
            type="submit"
            size="sm"
            className="h-8 w-full"
            disabled={!activeProject || createMutation.isPending}
          >
            <PlusIcon className="size-3.5" />
            Add Rule
          </Button>
        </div>
      </form>

      {rulesQuery.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : rulesQuery.isError ? (
        <p className="text-xs text-destructive">
          {rulesQuery.error instanceof Error
            ? rulesQuery.error.message
            : 'Failed to load auto-issue rules.'}
        </p>
      ) : rules.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">
          No auto-issue rules configured yet.
        </p>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
          {rules.map((rule) => (
            <div
              key={rule.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono font-medium text-foreground">
                  {rule.projectKey}
                </span>
                <span className="text-muted-foreground">
                  workflow{' '}
                  <code className="rounded bg-muted/70 px-1 py-0.5 text-foreground">
                    {rule.workflowPattern}
                  </code>
                </span>
                <span className="text-muted-foreground">
                  branch{' '}
                  <code className="rounded bg-muted/70 px-1 py-0.5 text-foreground">
                    {rule.branchPattern}
                  </code>
                </span>
                <span className="rounded-full border border-border px-2 py-0.5 font-medium text-muted-foreground">
                  {priorityLabel(rule.priority)}
                </span>
                {rule.autoDelegateAgentUsername && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary">
                    <BotIcon className="size-3" />@{rule.autoDelegateAgentUsername}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Switch
                    checked={rule.enabled}
                    onCheckedChange={(checked) => void handleToggle(rule.id, checked)}
                    aria-label={`Toggle rule ${rule.id}`}
                  />
                  <span>{rule.enabled ? 'Enabled' : 'Paused'}</span>
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-destructive"
                  onClick={() => void handleDelete(rule.id)}
                  disabled={deleteMutation.isPending}
                  aria-label="Delete rule"
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
