'use client';

import {
  Activity,
  AlertTriangle,
  Bot,
  GitPullRequest,
  Keyboard,
  LayoutGrid,
  ListChecks,
  Network,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sunrise,
  Target,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export type LayoutPresetId =
  | 'morning-triage'
  | 'deep-focus'
  | 'ops-flow'
  | 'graph-deps'
  | 'all-panels';

export type WidgetId =
  | 'multigit'
  | 'ready'
  | 'summaries'
  | 'momentum'
  | 'graph'
  | 'flow'
  | 'agents';

export type WidgetVisibility = Record<WidgetId, boolean>;

export type LayoutPresetMeta = {
  id: LayoutPresetId;
  label: string;
  shortcutKey: '1' | '2' | '3' | '4' | '5';
  description: string;
  icon: LucideIcon;
  defaultWidgets: WidgetVisibility;
};

export const WIDGET_META: Array<{ id: WidgetId; label: string; chord: string }> = [
  { id: 'multigit', label: 'Multigit Status', chord: 'g m' },
  { id: 'ready', label: 'Recommended Next Tasks', chord: 'g q' },
  { id: 'summaries', label: 'Per-Repo Summaries', chord: 'g s' },
  { id: 'momentum', label: 'Momentum Matrix', chord: '' },
  { id: 'graph', label: 'Dependency Graph DAG', chord: 'g g' },
  { id: 'flow', label: 'Flow Analytics', chord: 'g f' },
  { id: 'agents', label: 'Agent ROI & Live Runs', chord: '' },
];

export const LAYOUT_PRESETS: LayoutPresetMeta[] = [
  {
    id: 'morning-triage',
    label: 'Morning Triage',
    shortcutKey: '1',
    description: 'Multigit alerts, recommended next tasks, and per-repo summaries',
    icon: Sunrise,
    defaultWidgets: {
      multigit: true,
      ready: true,
      summaries: true,
      momentum: false,
      graph: false,
      flow: false,
      agents: false,
    },
  },
  {
    id: 'deep-focus',
    label: 'Deep Focus',
    shortcutKey: '2',
    description: 'Recommended next tasks, momentum matrix, and live agent runs',
    icon: Target,
    defaultWidgets: {
      multigit: false,
      ready: true,
      summaries: false,
      momentum: true,
      graph: false,
      flow: false,
      agents: true,
    },
  },
  {
    id: 'ops-flow',
    label: 'Ops & Flow',
    shortcutKey: '3',
    description: 'Multigit fleet health, flow analytics, and agent ROI',
    icon: Activity,
    defaultWidgets: {
      multigit: true,
      ready: false,
      summaries: false,
      momentum: false,
      graph: false,
      flow: true,
      agents: true,
    },
  },
  {
    id: 'graph-deps',
    label: 'Graph & Deps',
    shortcutKey: '4',
    description: 'Interactive Beads DAG editor and critical path bottlenecks',
    icon: Network,
    defaultWidgets: {
      multigit: false,
      ready: false,
      summaries: false,
      momentum: false,
      graph: true,
      flow: false,
      agents: false,
    },
  },
  {
    id: 'all-panels',
    label: 'All Panels',
    shortcutKey: '5',
    description: 'Unified bento grid with every Command Center section',
    icon: LayoutGrid,
    defaultWidgets: {
      multigit: true,
      ready: true,
      summaries: true,
      momentum: true,
      graph: true,
      flow: true,
      agents: true,
    },
  },
];

export function getPresetMeta(presetId: LayoutPresetId): LayoutPresetMeta {
  return LAYOUT_PRESETS.find((preset) => preset.id === presetId) ?? LAYOUT_PRESETS[0]!;
}

export function isPresetId(value: unknown): value is LayoutPresetId {
  return LAYOUT_PRESETS.some((preset) => preset.id === value);
}

export type MissionControlKpis = {
  activeRepos: number;
  attentionRepos: number;
  readyTasks: number;
  liveAgentRuns: number;
  openPrs: number;
  failingCi: number;
};

export type MissionControlHeaderProps = {
  title: string;
  kpis: MissionControlKpis;
  activePreset: LayoutPresetId;
  widgets: WidgetVisibility;
  isCustomWidgets: boolean;
  onSelectPreset: (presetId: LayoutPresetId) => void;
  onToggleWidget: (widgetId: WidgetId, visible: boolean) => void;
  onResetWidgets: () => void;
  onOpenProjectSwitcher: () => void;
  onOpenPalette: () => void;
};

export default function MissionControlHeader({
  title,
  kpis,
  activePreset,
  widgets,
  isCustomWidgets,
  onSelectPreset,
  onToggleWidget,
  onResetWidgets,
  onOpenProjectSwitcher,
  onOpenPalette,
}: MissionControlHeaderProps) {
  const visibleCount = Object.values(widgets).filter(Boolean).length;
  const currentPreset = getPresetMeta(activePreset);

  return (
    <header className="flex flex-col gap-3 border-b border-divider pb-3">
      {/* Row 1: Title + Quick Triggers */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">{title}</h1>
          <span className="hidden text-xs text-subtle-foreground sm:inline">
            {currentPreset.description}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenProjectSwitcher}
            className="h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <Search className="size-3.5" />
            <span>Projects</span>
            <kbd className="hidden rounded border border-border bg-muted/60 px-1 py-0 font-mono text-[10px] sm:inline">
              ⌘⇧P
            </kbd>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenPalette}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <Keyboard className="size-3.5" />
            <kbd className="rounded border border-border bg-muted/60 px-1 py-0 font-mono text-[10px]">
              ?
            </kbd>
          </Button>
        </div>
      </div>

      {/* Row 2: Live Operational KPI Pills */}
      <div
        className="flex flex-wrap items-center gap-1.5"
        aria-label="Live operational metrics"
      >
        <KpiPill label="Active Repos" value={kpis.activeRepos} />
        <KpiPill
          label="Attention"
          value={kpis.attentionRepos}
          icon={AlertTriangle}
          tone={
            kpis.attentionRepos > 0
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              : undefined
          }
        />
        <KpiPill label="Ready Tasks" value={kpis.readyTasks} icon={ListChecks} />
        <KpiPill
          label="Live Agents"
          value={kpis.liveAgentRuns}
          icon={Bot}
          pulse={kpis.liveAgentRuns > 0}
          tone={
            kpis.liveAgentRuns > 0
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : undefined
          }
        />
        <KpiPill
          label="Open PRs"
          value={kpis.openPrs}
          icon={GitPullRequest}
          tone={
            kpis.openPrs > 0
              ? 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300'
              : undefined
          }
        />
        <KpiPill
          label="Failing CI"
          value={kpis.failingCi}
          icon={XCircle}
          tone={
            kpis.failingCi > 0
              ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
              : undefined
          }
        />
      </div>

      {/* Row 3: Layout Preset Switcher + Widget Visibility Popover */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Command Center layout presets"
          className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/50 p-0.5"
        >
          {LAYOUT_PRESETS.map((preset) => {
            const Icon = preset.icon;
            const active = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-preset-id={preset.id}
                onClick={() => onSelectPreset(preset.id)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span>{preset.label}</span>
                <kbd
                  className={cn(
                    'hidden rounded px-1 py-0 font-mono text-[10px] tabular-nums md:inline',
                    active ? 'bg-muted text-muted-foreground' : 'text-subtle-foreground',
                  )}
                >
                  {preset.shortcutKey}
                </kbd>
              </button>
            );
          })}
        </div>

        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <SlidersHorizontal className="size-3.5" />
              <span>Panels</span>
              <span className="tabular-nums text-muted-foreground">
                {visibleCount}/{WIDGET_META.length}
              </span>
              {isCustomWidgets && (
                <span className="size-1.5 rounded-full bg-amber-500" title="Custom panel selection" />
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">Visible Panels</span>
              {isCustomWidgets && (
                <button
                  type="button"
                  onClick={onResetWidgets}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="size-3" />
                  Reset
                </button>
              )}
            </div>
            <ul className="flex flex-col gap-1.5">
              {WIDGET_META.map((widget) => {
                const checked = widgets[widget.id];
                const inputId = `cc-widget-toggle-${widget.id}`;
                return (
                  <li key={widget.id}>
                    <label
                      htmlFor={inputId}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-muted/60"
                    >
                      <span className="flex items-center gap-2">
                        <Checkbox
                          id={inputId}
                          checked={checked}
                          onCheckedChange={(value) => onToggleWidget(widget.id, value === true)}
                        />
                        <span className="text-foreground">{widget.label}</span>
                      </span>
                      {widget.chord && (
                        <kbd className="font-mono text-[10px] text-subtle-foreground">
                          {widget.chord}
                        </kbd>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}

function KpiPill({
  label,
  value,
  icon: Icon,
  pulse = false,
  tone,
}: {
  label: string;
  value: number;
  icon?: LucideIcon;
  pulse?: boolean;
  tone?: string;
}) {
  return (
    <div
      data-kpi={label.toLowerCase().replace(/\s+/g, '-')}
      data-value={value}
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-full border border-border/80 bg-muted/35 px-2.5 text-[11px] text-muted-foreground',
        tone,
      )}
    >
      {pulse ? (
        <span className="relative flex size-2" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
        </span>
      ) : (
        Icon && <Icon className="size-3 shrink-0" />
      )}
      <span className="font-medium tabular-nums text-foreground">{value}</span>
      <span>{label}</span>
    </div>
  );
}
