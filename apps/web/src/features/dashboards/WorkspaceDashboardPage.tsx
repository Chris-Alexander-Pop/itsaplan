'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useProjectsQuery } from '@/services/projects.service';
import type { ReportWidgetType } from '@/features/dashboards/utils/widgetPreviews';
import {
  PRO_REPORT_WIDGET_CATALOG,
  ProReportWidget,
} from './components/ProReportWidget';

interface DashboardWidgetSlot {
  id: string;
  type: ReportWidgetType;
  colSpan: 6 | 12;
}

const DEFAULT_LAYOUT: DashboardWidgetSlot[] = PRO_REPORT_WIDGET_CATALOG.map((meta) => ({
  id: `default-${meta.type}`,
  type: meta.type,
  colSpan: meta.defaultColSpan,
}));

const STORAGE_PREFIX = 'flightdeck:workspace-dashboard:';

function readStoredLayout(workspaceId: number): DashboardWidgetSlot[] {
  if (typeof window === 'undefined') return DEFAULT_LAYOUT;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return DEFAULT_LAYOUT;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_LAYOUT;
    const validTypes = new Set(PRO_REPORT_WIDGET_CATALOG.map((c) => c.type));
    const filtered = parsed.filter(
      (item): item is DashboardWidgetSlot =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as DashboardWidgetSlot).id === 'string' &&
        validTypes.has((item as DashboardWidgetSlot).type),
    );
    return filtered.length > 0 ? filtered : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export default function WorkspaceDashboardPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const projectsQuery = useProjectsQuery(workspaceId != null);

  const [days, setDays] = useState<number>(30);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [customizing, setCustomizing] = useState(false);
  const [layout, setLayout] = useState<DashboardWidgetSlot[]>(DEFAULT_LAYOUT);

  useEffect(() => {
    if (workspaceId != null) {
      setLayout(readStoredLayout(workspaceId));
    }
  }, [workspaceId]);

  const persistLayout = (next: DashboardWidgetSlot[]) => {
    setLayout(next);
    if (workspaceId != null && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`${STORAGE_PREFIX}${workspaceId}`, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors.
      }
    }
  };

  const workspaceProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.workspaceSlug === workspace?.slug),
    [projectsQuery.data, workspace?.slug],
  );

  const catalogByType = useMemo(
    () => new Map(PRO_REPORT_WIDGET_CATALOG.map((c) => [c.type, c])),
    [],
  );

  const selectedProjectId = projectFilter === 'all' ? null : Number(projectFilter);

  const addWidget = (type: ReportWidgetType) => {
    const meta = catalogByType.get(type);
    if (!meta) return;
    persistLayout([
      ...layout,
      {
        id: `${type}-${Date.now()}`,
        type,
        colSpan: meta.defaultColSpan,
      },
    ]);
  };

  const removeWidget = (id: string) => {
    persistLayout(layout.filter((w) => w.id !== id));
  };

  const toggleWidth = (id: string) => {
    persistLayout(
      layout.map((w) => (w.id === id ? { ...w, colSpan: w.colSpan === 12 ? 6 : 12 } : w)),
    );
  };

  const resetLayout = () => {
    persistLayout(DEFAULT_LAYOUT);
  };

  return (
    <SectionPageView
      title="Workspace Dashboard"
      description="Live roll-up metrics, cycle time, flow analytics, velocity forecast, and initiative roadmap across your workspace."
      wide
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Select value={projectFilter} onValueChange={setProjectFilter}>
            <SelectTrigger className="h-8 w-[180px] text-xs">
              <SelectValue placeholder="All projects" />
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

          <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
            <SelectTrigger className="h-8 w-[100px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">7 days</SelectItem>
              <SelectItem value="14">14 days</SelectItem>
              <SelectItem value="30">30 days</SelectItem>
              <SelectItem value="90">90 days</SelectItem>
            </SelectContent>
          </Select>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Plus className="me-1.5 size-3.5" />
                Add widget
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              {PRO_REPORT_WIDGET_CATALOG.map((meta) => (
                <DropdownMenuItem key={meta.type} onClick={() => addWidget(meta.type)}>
                  <div className="flex flex-col">
                    <span className="text-xs font-medium">{meta.title}</span>
                    <span className="line-clamp-1 text-[11px] text-muted-foreground">
                      {meta.description}
                    </span>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant={customizing ? 'default' : 'outline'}
            size="sm"
            onClick={() => setCustomizing((v) => !v)}
          >
            <Settings2 className="me-1.5 size-3.5" />
            {customizing ? 'Done' : 'Customize'}
          </Button>

          {customizing && (
            <Button variant="ghost" size="sm" onClick={resetLayout}>
              <RotateCcw className="me-1.5 size-3.5" />
              Reset
            </Button>
          )}
        </div>
      }
    >
      {workspaceId == null ? (
        <p className="mt-8 text-sm text-muted-foreground">Loading workspace…</p>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {layout.map((slot) => {
            const meta = catalogByType.get(slot.type);
            if (!meta) return null;
            return (
              <Card
                key={slot.id}
                className={slot.colSpan === 12 ? 'lg:col-span-12' : 'lg:col-span-6'}
              >
                <CardHeader className="flex flex-row items-start justify-between gap-2 pb-3">
                  <div className="min-w-0">
                    <CardTitle className="text-sm font-semibold">{meta.title}</CardTitle>
                    <CardDescription className="text-xs">{meta.description}</CardDescription>
                  </div>
                  {customizing && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        onClick={() => toggleWidth(slot.id)}
                      >
                        {slot.colSpan === 12 ? 'Half width' : 'Full width'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 text-destructive hover:text-destructive"
                        onClick={() => removeWidget(slot.id)}
                        title="Remove widget"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent>
                  <ProReportWidget
                    workspaceId={workspaceId}
                    type={slot.type}
                    projectId={selectedProjectId}
                    days={days}
                  />
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </SectionPageView>
  );
}
