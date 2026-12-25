'use client';

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  History,
  Pencil,
  Play,
  Plus,
  Trash2,
  Workflow as WorkflowIcon,
  XCircle,
} from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { Textarea } from '@/components/ui/textarea';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useProjectsQuery } from '@/services/projects.service';
import {
  useCreateWorkflowMutation,
  useDeleteWorkflowMutation,
  useTestWorkflowMutation,
  useUpdateWorkflowMutation,
  useWorkflowRunsQuery,
  useWorkflowsQuery,
  type Workflow,
  type WorkflowActionType,
  type WorkflowConditionOperator,
  type WorkflowEvaluationResult,
  type WorkflowTriggerType,
} from './workflows.service';

const TRIGGERS: { value: WorkflowTriggerType; label: string }[] = [
  { value: 'issue.created', label: 'Issue created' },
  { value: 'issue.updated', label: 'Issue updated' },
  { value: 'issue.status_changed', label: 'Issue status changed' },
  { value: 'pr.merged', label: 'Pull request merged' },
  { value: 'ci.failed', label: 'CI workflow failed' },
];

const OPERATORS: { value: WorkflowConditionOperator; label: string }[] = [
  { value: 'equals', label: 'equals' },
  { value: 'not_equals', label: 'does not equal' },
  { value: 'contains', label: 'contains' },
  { value: 'in', label: 'in list' },
];

const ACTION_TYPES: { value: WorkflowActionType; label: string; configKey: string; placeholder: string }[] = [
  { value: 'move_column', label: 'Move to column', configKey: 'columnName', placeholder: 'Triage' },
  { value: 'set_priority', label: 'Set priority', configKey: 'priority', placeholder: 'urgent' },
  { value: 'add_label', label: 'Add label', configKey: 'label', placeholder: 'bug' },
  { value: 'delegate_agent', label: 'Delegate to agent', configKey: 'agentName', placeholder: 'Fixer Bot' },
  { value: 'webhook', label: 'Send webhook', configKey: 'url', placeholder: 'https://hooks.example.com/notify' },
];

function samplePayloadFor(triggerType: string) {
  switch (triggerType) {
    case 'issue.created':
      return {
        type: 'issue.created',
        payload: {
          issue: { key: 'DEMO-42', title: 'Checkout button unresponsive on Safari' },
          priority: 'high',
          labels: ['bug', 'frontend'],
          status: 'backlog',
        },
      };
    case 'issue.updated':
      return {
        type: 'issue.updated',
        payload: { priority: 'urgent', labels: ['backend'], changedFields: ['priority'] },
      };
    case 'issue.status_changed':
      return {
        type: 'issue.status_changed',
        payload: { fromStatus: 'in_progress', toStatus: 'review', status: 'review', labels: ['feature'] },
      };
    case 'pr.merged':
      return {
        type: 'pr.merged',
        payload: { pr: { number: 128, title: 'feat: add caching layer' }, branch: 'main' },
      };
    case 'ci.failed':
      return {
        type: 'ci.failed',
        payload: { workflowName: 'CI / Test & Build', branch: 'main', status: 'failure' },
      };
    default:
      return { type: triggerType, payload: {} };
  }
}

interface ConditionDraft {
  field: string;
  operator: WorkflowConditionOperator;
  value: string;
}

interface ActionDraft {
  type: WorkflowActionType;
  value: string;
}

export default function WorkflowsPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const workflowsQuery = useWorkflowsQuery(workspaceId);
  const projectsQuery = useProjectsQuery(workspaceId != null);
  const createMutation = useCreateWorkflowMutation(workspaceId);
  const updateMutation = useUpdateWorkflowMutation(workspaceId);
  const deleteMutation = useDeleteWorkflowMutation(workspaceId);
  const testMutation = useTestWorkflowMutation(workspaceId);

  const workspaceProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.workspaceSlug === workspace?.slug),
    [projectsQuery.data, workspace?.slug],
  );
  const projectMap = useMemo(
    () => new Map(workspaceProjects.map((p) => [p.id, p])),
    [workspaceProjects],
  );

  // Builder modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Workflow | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<WorkflowTriggerType>('issue.created');
  const [projectId, setProjectId] = useState<string>('all');
  const [enabled, setEnabled] = useState(true);
  const [conditions, setConditions] = useState<ConditionDraft[]>([]);
  const [actions, setActions] = useState<ActionDraft[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  // Test modal state
  const [testTarget, setTestTarget] = useState<Workflow | null>(null);
  const [testJson, setTestJson] = useState('');
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<WorkflowEvaluationResult | null>(null);

  // Run history state
  const [historyTarget, setHistoryTarget] = useState<Workflow | null>(null);
  const runsQuery = useWorkflowRunsQuery(workspaceId, historyTarget?.id ?? null);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setTriggerType('issue.created');
    setProjectId('all');
    setEnabled(true);
    setConditions([{ field: 'priority', operator: 'equals', value: 'high' }]);
    setActions([{ type: 'add_label', value: 'triage' }]);
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (wf: Workflow) => {
    setEditing(wf);
    setName(wf.name);
    setDescription(wf.description);
    setTriggerType(wf.triggerType as WorkflowTriggerType);
    setProjectId(wf.projectId != null ? String(wf.projectId) : 'all');
    setEnabled(wf.enabled);
    setConditions(
      wf.conditions.map((c) => ({
        field: String(c.field ?? ''),
        operator: (c.operator as WorkflowConditionOperator) ?? 'equals',
        value: Array.isArray(c.value) ? c.value.join(', ') : String(c.value ?? ''),
      })),
    );
    setActions(
      wf.actions.map((a) => {
        const type = (a.type as WorkflowActionType) ?? 'add_label';
        const cfg = (a.config as Record<string, unknown> | undefined) ?? a;
        const meta = ACTION_TYPES.find((m) => m.value === type);
        const val = meta ? cfg[meta.configKey] : '';
        return { type, value: val != null ? String(val) : '' };
      }),
    );
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setFormError('Workflow name is required.');
      return;
    }
    setFormError(null);
    const payload = {
      name: name.trim(),
      description: description.trim(),
      triggerType,
      projectId: projectId === 'all' ? null : Number(projectId),
      enabled,
      conditions: conditions
        .filter((c) => c.field.trim())
        .map((c) => ({
          field: c.field.trim(),
          operator: c.operator,
          value:
            c.operator === 'in'
              ? c.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : c.value,
        })),
      actions: actions.map((a) => {
        const meta = ACTION_TYPES.find((m) => m.value === a.type)!;
        return {
          type: a.type,
          config: { [meta.configKey]: a.value.trim() },
        };
      }),
    };
    try {
      if (editing) {
        await updateMutation.mutateAsync({ workflowId: editing.id, patch: payload });
      } else {
        await createMutation.mutateAsync(payload);
      }
      setEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save workflow');
    }
  };

  const openTest = (wf: Workflow) => {
    setTestTarget(wf);
    setTestJson(JSON.stringify(samplePayloadFor(wf.triggerType), null, 2));
    setTestError(null);
    setTestResult(null);
  };

  const runDryTest = async () => {
    if (!testTarget) return;
    setTestError(null);
    let parsed: { type: string; payload?: Record<string, unknown> };
    try {
      parsed = JSON.parse(testJson);
    } catch {
      setTestError('Invalid JSON payload.');
      return;
    }
    try {
      const res = await testMutation.mutateAsync({ workflowId: testTarget.id, event: parsed });
      setTestResult(res.evaluation);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test run failed');
    }
  };

  const workflows = workflowsQuery.data ?? [];

  return (
    <SectionPageView
      title="Workflows"
      description="Automate issue triage, agent delegation, and notifications with event-driven rules."
      wide
      actions={
        <Button onClick={openCreate} size="sm">
          <Plus className="me-1.5 size-4" />
          New workflow
        </Button>
      }
    >
      <div className="mt-6 space-y-4">
        {workflowsQuery.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : workflows.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <WorkflowIcon className="mb-3 size-8 text-muted-foreground" />
              <p className="text-sm font-medium">No workflows yet</p>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                Create your first rule to react to issue changes, merged PRs, or CI failures.
              </p>
              <Button onClick={openCreate} size="sm" className="mt-4">
                <Plus className="me-1.5 size-4" />
                Create workflow
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {workflows.map((wf) => {
              const proj = wf.projectId != null ? projectMap.get(wf.projectId) : null;
              return (
                <Card key={wf.id}>
                  <CardHeader className="flex flex-row items-start justify-between gap-4 pb-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-base">{wf.name}</CardTitle>
                        <Badge variant="secondary">{wf.triggerType}</Badge>
                        {proj ? (
                          <Badge variant="outline">{proj.key}</Badge>
                        ) : (
                          <Badge variant="outline">Workspace-wide</Badge>
                        )}
                        {!wf.enabled && <Badge variant="outline">Disabled</Badge>}
                      </div>
                      {wf.description && (
                        <CardDescription className="line-clamp-2">{wf.description}</CardDescription>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={wf.enabled}
                        onCheckedChange={(checked) =>
                          updateMutation.mutate({ workflowId: wf.id, patch: { enabled: checked } })
                        }
                        aria-label={`Toggle ${wf.name}`}
                      />
                    </div>
                  </CardHeader>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-0">
                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      <span>{wf.conditions.length} condition{wf.conditions.length === 1 ? '' : 's'}</span>
                      <span>·</span>
                      <span>{wf.actions.length} action{wf.actions.length === 1 ? '' : 's'}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openTest(wf)}>
                        <Play className="me-1.5 size-3.5" />
                        Test run
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setHistoryTarget(wf)}>
                        <History className="me-1.5 size-3.5" />
                        History
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => openEdit(wf)} title="Edit">
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => deleteMutation.mutate(wf.id)}
                        title="Delete"
                        className="text-destructive hover:text-destructive"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Builder Dialog */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit workflow' : 'New workflow'}</DialogTitle>
            <DialogDescription>
              Configure the trigger event, matching conditions (AND), and resulting actions.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {formError && <p className="text-sm text-destructive">{formError}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="wf-name">Name</Label>
                <Input
                  id="wf-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Auto-triage urgent bugs"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Project scope</Label>
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All workspace projects</SelectItem>
                    {workspaceProjects.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        {p.key} — {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="wf-desc">Description</Label>
              <Input
                id="wf-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional summary of what this rule automates"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Trigger</Label>
                <Select
                  value={triggerType}
                  onValueChange={(v) => setTriggerType(v as WorkflowTriggerType)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRIGGERS.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label} ({t.value})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-end gap-2 pb-2">
                <Switch checked={enabled} onCheckedChange={setEnabled} id="wf-enabled" />
                <Label htmlFor="wf-enabled">Enabled</Label>
              </div>
            </div>

            {/* Conditions */}
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Conditions (all must match)
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setConditions((prev) => [...prev, { field: '', operator: 'equals', value: '' }])
                  }
                >
                  <Plus className="me-1 size-3.5" />
                  Add condition
                </Button>
              </div>
              {conditions.length === 0 && (
                <p className="text-xs text-muted-foreground">No conditions — matches every event.</p>
              )}
              {conditions.map((cond, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_140px_1fr_auto] items-center gap-2">
                  <Input
                    value={cond.field}
                    onChange={(e) =>
                      setConditions((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, field: e.target.value } : c)),
                      )
                    }
                    placeholder="priority or issue.title"
                  />
                  <Select
                    value={cond.operator}
                    onValueChange={(v) =>
                      setConditions((prev) =>
                        prev.map((c, i) =>
                          i === idx ? { ...c, operator: v as WorkflowConditionOperator } : c,
                        ),
                      )
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OPERATORS.map((op) => (
                        <SelectItem key={op.value} value={op.value}>
                          {op.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    value={cond.value}
                    onChange={(e) =>
                      setConditions((prev) =>
                        prev.map((c, i) => (i === idx ? { ...c, value: e.target.value } : c)),
                      )
                    }
                    placeholder={cond.operator === 'in' ? 'high, urgent' : 'high'}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setConditions((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            {/* Actions */}
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Actions
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setActions((prev) => [...prev, { type: 'add_label', value: '' }])
                  }
                >
                  <Plus className="me-1 size-3.5" />
                  Add action
                </Button>
              </div>
              {actions.map((act, idx) => {
                const meta = ACTION_TYPES.find((m) => m.value === act.type)!;
                return (
                  <div key={idx} className="grid grid-cols-[180px_1fr_auto] items-center gap-2">
                    <Select
                      value={act.type}
                      onValueChange={(v) =>
                        setActions((prev) =>
                          prev.map((a, i) =>
                            i === idx ? { ...a, type: v as WorkflowActionType } : a,
                          ),
                        )
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACTION_TYPES.map((m) => (
                          <SelectItem key={m.value} value={m.value}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={act.value}
                      onChange={(e) =>
                        setActions((prev) =>
                          prev.map((a, i) => (i === idx ? { ...a, value: e.target.value } : a)),
                        )
                      }
                      placeholder={meta.placeholder}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => setActions((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editing ? 'Save changes' : 'Create workflow'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dry-run Test Dialog */}
      <Dialog open={testTarget != null} onOpenChange={(o) => !o && setTestTarget(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Test run: {testTarget?.name}</DialogTitle>
            <DialogDescription>
              Run a dry-run evaluation with a sample event payload. The result is logged to run history.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Label htmlFor="test-json">Sample event JSON</Label>
            <Textarea
              id="test-json"
              className="min-h-[160px] font-mono text-xs"
              value={testJson}
              onChange={(e) => setTestJson(e.target.value)}
            />
            {testError && <p className="text-sm text-destructive">{testError}</p>}
            {testResult && (
              <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
                <div className="flex items-center gap-2 font-medium">
                  {testResult.matched ? (
                    <>
                      <CheckCircle2 className="size-4 text-emerald-500" />
                      Matched ({testResult.plannedActions.length} action
                      {testResult.plannedActions.length === 1 ? '' : 's'} planned)
                    </>
                  ) : (
                    <>
                      <XCircle className="size-4 text-amber-500" />
                      Skipped ({testResult.skippedReason ?? 'no match'})
                    </>
                  )}
                </div>
                {testResult.conditionResults.length > 0 && (
                  <ul className="space-y-1 text-xs">
                    {testResult.conditionResults.map((c, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <Badge variant={c.passed ? 'default' : 'destructive'} className="text-[10px]">
                          {c.passed ? 'PASS' : 'FAIL'}
                        </Badge>
                        <code className="text-muted-foreground">
                          {c.field} {c.operator} {JSON.stringify(c.expected)}
                        </code>
                        <span className="text-muted-foreground">
                          (actual: {JSON.stringify(c.actual)})
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {testResult.plannedActions.length > 0 && (
                  <ul className="list-disc space-y-0.5 ps-5 text-xs">
                    {testResult.plannedActions.map((a, i) => (
                      <li key={i}>{a.summary}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTestTarget(null)}>
              Close
            </Button>
            <Button onClick={runDryTest} disabled={testMutation.isPending}>
              <Play className="me-1.5 size-3.5" />
              Run evaluation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Run History Dialog */}
      <Dialog open={historyTarget != null} onOpenChange={(o) => !o && setHistoryTarget(null)}>
        <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Run history: {historyTarget?.name}</DialogTitle>
            <DialogDescription>Recent dry-run and automated evaluations.</DialogDescription>
          </DialogHeader>
          {runsQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (runsQuery.data ?? []).length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No runs recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {(runsQuery.data ?? []).map((run) => (
                <div key={run.id} className="rounded-md border p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge
                        variant={
                          run.status === 'matched'
                            ? 'default'
                            : run.status === 'error'
                              ? 'destructive'
                              : 'secondary'
                        }
                      >
                        {run.status}
                      </Badge>
                      <span className="font-mono text-muted-foreground">#{run.id}</span>
                    </div>
                    <span className="text-muted-foreground">
                      {new Date(run.startedAt).toLocaleString()}
                    </span>
                  </div>
                  <pre className="mt-2 max-h-28 overflow-auto rounded bg-muted p-2 font-mono text-[11px]">
                    {JSON.stringify(run.result, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </SectionPageView>
  );
}
