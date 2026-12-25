'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Building2Icon,
  CalendarDaysIcon,
  Columns3Icon,
  FolderKanbanIcon,
  ListIcon,
  Loader2Icon,
  RotateCcwIcon,
  TableIcon,
  UserIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  BOARD_GROUP_FIELDS,
  BOARD_SORT_FIELDS,
  BOARD_VISIBLE_FIELDS,
  DIALOG_BOARD_LAYOUTS,
  SYSTEM_DEFAULT_BOARD_VIEW,
  useProjectBoardDefaultsQuery,
  useSaveProjectBoardDefaultsMutation,
  useSaveWorkspaceBoardDefaultsMutation,
  useWorkspaceBoardDefaultsQuery,
  type BoardGroupBy,
  type BoardLayout,
  type BoardSortBy,
  type BoardViewPatch,
  type BoardVisibleField,
} from './boardDefaults.service';

export type BoardDefaultsScope = 'workspace' | 'user' | 'project';

export interface DefaultBoardViewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: number | undefined;
  projectId?: number;
  projectName?: string;
  initialScope?: BoardDefaultsScope;
  canEditWorkspace?: boolean;
}

const LAYOUT_OPTIONS: { value: BoardLayout; label: string; icon: typeof Columns3Icon }[] = [
  { value: 'kanban', label: 'Kanban', icon: Columns3Icon },
  { value: 'list', label: 'List', icon: ListIcon },
  { value: 'table', label: 'Table', icon: TableIcon },
  { value: 'calendar', label: 'Calendar', icon: CalendarDaysIcon },
];

const GROUP_LABELS: Record<string, string> = {
  state: 'State',
  status: 'Status',
  statusType: 'Status category',
  priority: 'Priority',
  assignee: 'Assignee',
  delegate: 'Delegate / Agent',
  type: 'Issue type',
  labels: 'Labels',
  initiative: 'Initiative',
  cycle: 'Cycle',
  project: 'Project',
  source: 'Source',
  none: 'None (flat list)',
};

const SORT_LABELS: Record<string, string> = {
  manual: 'Manual order',
  priority: 'Priority',
  dueDate: 'Due date',
  startDate: 'Start date',
  status: 'Status',
  assignee: 'Assignee',
  type: 'Issue type',
  title: 'Title',
  identifier: 'Identifier',
  created: 'Created date',
  updated: 'Updated date',
};

const FIELD_LABELS: Record<string, string> = {
  priority: 'Priority',
  assignee: 'Assignee',
  labels: 'Labels',
  dueDate: 'Due date',
  status: 'Status',
  type: 'Type',
  id: 'ID',
  project: 'Project',
  delegate: 'Delegate',
  initiative: 'Initiative',
  cycle: 'Cycle',
  estimatePoints: 'Points',
  estimateTime: 'Time est.',
  loggedTime: 'Logged time',
  startDate: 'Start date',
  created: 'Created',
  updated: 'Updated',
  statusAge: 'Status age',
  source: 'Source',
};

export function DefaultBoardViewDialog({
  open,
  onOpenChange,
  workspaceId,
  projectId,
  projectName,
  initialScope,
  canEditWorkspace = true,
}: DefaultBoardViewDialogProps) {
  const defaultScope: BoardDefaultsScope =
    initialScope ?? (projectId != null ? 'project' : 'user');
  const [scope, setScope] = useState<BoardDefaultsScope>(defaultScope);

  useEffect(() => {
    if (open) {
      setScope(initialScope ?? (projectId != null ? 'project' : 'user'));
    }
  }, [open, initialScope, projectId]);

  const wsQuery = useWorkspaceBoardDefaultsQuery(workspaceId, open && workspaceId != null);
  const projectQuery = useProjectBoardDefaultsQuery(
    projectId,
    open && projectId != null && scope === 'project',
  );

  const saveWorkspaceMutation = useSaveWorkspaceBoardDefaultsMutation(workspaceId);
  const saveProjectMutation = useSaveProjectBoardDefaultsMutation(projectId, workspaceId);

  const activeLayer: BoardViewPatch | null = useMemo(() => {
    if (scope === 'project') return projectQuery.data?.projectOverride ?? null;
    if (scope === 'workspace') return wsQuery.data?.workspaceDefault ?? null;
    return wsQuery.data?.userDefault ?? null;
  }, [scope, projectQuery.data, wsQuery.data]);

  const effectiveSource = useMemo(() => {
    if (scope === 'project' && projectQuery.data) return projectQuery.data.effective;
    if (wsQuery.data) return wsQuery.data.effective;
    return SYSTEM_DEFAULT_BOARD_VIEW;
  }, [scope, projectQuery.data, wsQuery.data]);

  const [layout, setLayout] = useState<BoardLayout>('kanban');
  const [groupBy, setGroupBy] = useState<BoardGroupBy>('state');
  const [sortBy, setSortBy] = useState<BoardSortBy>('manual');
  const [showEmptyColumns, setShowEmptyColumns] = useState(true);
  const [visibleFields, setVisibleFields] = useState<BoardVisibleField[]>([
    ...SYSTEM_DEFAULT_BOARD_VIEW.visibleFields,
  ]);
  const [hiddenColumnsText, setHiddenColumnsText] = useState('');
  const [filterPriority, setFilterPriority] = useState('');
  const [filterState, setFilterState] = useState('');
  const [filterAssignee, setFilterAssignee] = useState('');
  const [filterJson, setFilterJson] = useState('{}');
  const [useRawJson, setUseRawJson] = useState(false);

  useEffect(() => {
    if (!open) return;
    const base = {
      ...effectiveSource,
      ...(activeLayer ?? {}),
    };
    const safeLayout = DIALOG_BOARD_LAYOUTS.includes(
      base.layout as (typeof DIALOG_BOARD_LAYOUTS)[number],
    )
      ? base.layout
      : 'kanban';
    setLayout(safeLayout);
    setGroupBy(base.groupBy ?? SYSTEM_DEFAULT_BOARD_VIEW.groupBy);
    setSortBy(base.sortBy ?? SYSTEM_DEFAULT_BOARD_VIEW.sortBy);
    setShowEmptyColumns(base.showEmptyColumns ?? SYSTEM_DEFAULT_BOARD_VIEW.showEmptyColumns);
    setVisibleFields(
      Array.isArray(base.visibleFields)
        ? [...base.visibleFields]
        : [...SYSTEM_DEFAULT_BOARD_VIEW.visibleFields],
    );
    setHiddenColumnsText((base.hiddenColumns ?? []).join(', '));

    const df = base.defaultFilter ?? {};
    setFilterPriority(typeof df.priority === 'string' ? df.priority : '');
    setFilterState(typeof df.state === 'string' ? df.state : '');
    setFilterAssignee(typeof df.assignee === 'string' ? df.assignee : '');
    setFilterJson(JSON.stringify(df, null, 2));
  }, [open, scope, activeLayer, effectiveSource]);

  const isLoading =
    (scope === 'project' ? projectQuery.isLoading : wsQuery.isLoading) && !activeLayer;
  const isSaving = saveWorkspaceMutation.isPending || saveProjectMutation.isPending;

  const toggleField = (field: BoardVisibleField) => {
    setVisibleFields((prev) =>
      prev.includes(field) ? prev.filter((item) => item !== field) : [...prev, field],
    );
  };

  const buildFilterObject = (): Record<string, unknown> | null => {
    if (useRawJson) {
      try {
        const parsed = JSON.parse(filterJson.trim() || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          toast.error('Filter preset JSON must be a plain object');
          return null;
        }
        return parsed as Record<string, unknown>;
      } catch {
        toast.error('Invalid JSON in filter preset');
        return null;
      }
    }
    const preset: Record<string, unknown> = {};
    if (filterState.trim()) preset.state = filterState.trim();
    if (filterPriority.trim()) preset.priority = filterPriority.trim();
    if (filterAssignee.trim()) preset.assignee = filterAssignee.trim();
    return preset;
  };

  const handleSave = async () => {
    const defaultFilter = buildFilterObject();
    if (defaultFilter === null) return;

    const hiddenColumns = hiddenColumnsText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    const config: BoardViewPatch = {
      layout,
      groupBy,
      sortBy,
      showEmptyColumns,
      hiddenColumns,
      visibleFields,
      defaultFilter,
    };

    try {
      if (scope === 'project') {
        if (projectId == null) return;
        await saveProjectMutation.mutateAsync(config);
        toast.success(`Saved default board view for ${projectName ?? 'project'}`);
      } else {
        if (workspaceId == null) return;
        await saveWorkspaceMutation.mutateAsync({ scope, config });
        toast.success(
          scope === 'workspace'
            ? 'Saved workspace default board view'
            : 'Saved your personal default board view',
        );
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save default board view');
    }
  };

  const handleReset = async () => {
    try {
      if (scope === 'project') {
        if (projectId == null) return;
        await saveProjectMutation.mutateAsync(null);
        toast.success('Cleared project override — now inheriting user/workspace default');
      } else {
        if (workspaceId == null) return;
        await saveWorkspaceMutation.mutateAsync({ scope, config: null });
        toast.success(
          scope === 'workspace'
            ? 'Reset workspace default to system default'
            : 'Cleared personal override — now inheriting workspace default',
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset default board view');
    }
  };

  const scopeTabs: {
    id: BoardDefaultsScope;
    label: string;
    icon: typeof Building2Icon;
    disabled?: boolean;
  }[] = [
    ...(projectId != null
      ? [{ id: 'project' as const, label: 'Project', icon: FolderKanbanIcon }]
      : []),
    { id: 'user' as const, label: 'Personal', icon: UserIcon },
    {
      id: 'workspace' as const,
      label: 'Workspace',
      icon: Building2Icon,
      disabled: !canEditWorkspace,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Default board view</DialogTitle>
          <DialogDescription>
            Configure the initial layout, grouping, sorting, visible fields, and filter preset.
            Precedence: Project &gt; Personal &gt; Workspace &gt; System.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <div className="flex items-center gap-1 rounded-md border bg-muted/40 p-0.5">
            {scopeTabs.map((tab) => {
              const Icon = tab.icon;
              const active = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  disabled={tab.disabled}
                  onClick={() => setScope(tab.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                    tab.disabled && 'cursor-not-allowed opacity-50',
                  )}
                >
                  <Icon className="size-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
          <Badge variant={activeLayer ? 'default' : 'outline'} className="text-[11px]">
            {activeLayer ? `Custom ${scope} override` : 'Inheriting lower layer'}
          </Badge>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
            <Loader2Icon className="mr-2 size-4 animate-spin" />
            Loading board defaults…
          </div>
        ) : (
          <div className="space-y-4 py-1">
            {scope === 'project' && projectName && (
              <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                Editing override for <span className="font-medium text-foreground">{projectName}</span>
              </div>
            )}

            <div className="space-y-2">
              <Label>Layout</Label>
              <div className="grid grid-cols-4 gap-2">
                {LAYOUT_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const selected = layout === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setLayout(option.value)}
                      className={cn(
                        'flex flex-col items-center gap-1 rounded-md border px-2 py-2.5 text-xs font-medium transition-colors',
                        selected
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                      )}
                    >
                      <Icon className="size-4" />
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="board-default-group">Group by</Label>
                <select
                  id="board-default-group"
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value as BoardGroupBy)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {BOARD_GROUP_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {GROUP_LABELS[field] ?? field}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="board-default-sort">Sort by</Label>
                <select
                  id="board-default-sort"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as BoardSortBy)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {BOARD_SORT_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {SORT_LABELS[field] ?? field}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-md border px-3 py-2.5">
              <div>
                <p className="text-sm font-medium">Show empty columns</p>
                <p className="text-xs text-muted-foreground">
                  Keep columns or groups visible even when they have zero items.
                </p>
              </div>
              <Switch checked={showEmptyColumns} onCheckedChange={setShowEmptyColumns} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Visible fields</Label>
                <span className="text-xs text-muted-foreground">
                  {visibleFields.length} selected
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 rounded-md border p-3">
                {BOARD_VISIBLE_FIELDS.map((field) => {
                  const checked = visibleFields.includes(field);
                  return (
                    <label
                      key={field}
                      className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleField(field)}
                      />
                      <span>{FIELD_LABELS[field] ?? field}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="board-default-hidden">Hidden columns (comma-separated keys)</Label>
              <Input
                id="board-default-hidden"
                placeholder="e.g. backlog, canceled"
                value={hiddenColumnsText}
                onChange={(e) => setHiddenColumnsText(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Saved default filter preset</Label>
                <button
                  type="button"
                  onClick={() => {
                    if (!useRawJson) {
                      const next: Record<string, unknown> = {};
                      if (filterState.trim()) next.state = filterState.trim();
                      if (filterPriority.trim()) next.priority = filterPriority.trim();
                      if (filterAssignee.trim()) next.assignee = filterAssignee.trim();
                      setFilterJson(JSON.stringify(next, null, 2));
                    }
                    setUseRawJson((v) => !v);
                  }}
                  className="text-xs text-primary hover:underline"
                >
                  {useRawJson ? 'Use structured inputs' : 'Edit JSON'}
                </button>
              </div>
              {useRawJson ? (
                <Textarea
                  rows={4}
                  className="font-mono text-xs"
                  value={filterJson}
                  onChange={(e) => setFilterJson(e.target.value)}
                  placeholder='{"state": "open", "priority": "high"}'
                />
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  <Input
                    placeholder="State (e.g. open)"
                    value={filterState}
                    onChange={(e) => setFilterState(e.target.value)}
                  />
                  <Input
                    placeholder="Priority (e.g. high)"
                    value={filterPriority}
                    onChange={(e) => setFilterPriority(e.target.value)}
                  />
                  <Input
                    placeholder="Assignee (e.g. me)"
                    value={filterAssignee}
                    onChange={(e) => setFilterAssignee(e.target.value)}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isSaving || !activeLayer}
            onClick={handleReset}
          >
            <RotateCcwIcon className="mr-1.5 size-3.5" />
            Reset to inherited
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleSave} disabled={isSaving || isLoading}>
              {isSaving && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}
              Save default
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
