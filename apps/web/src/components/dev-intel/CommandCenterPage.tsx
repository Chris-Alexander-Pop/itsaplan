'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { LeverageWeights } from '@/lib/api/endpoints/devIntel';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { revScope } from '@/utils/revScopes';
import { qk } from '@/services/queryKeys';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  useAgentRoiQuery,
  useFlowQuery,
  useMomentumQuery,
  useReadyQueueQuery,
  useRefreshRepoSummaryMutation,
  useUpdateProjectMetaMutation,
  useWorkspaceSummariesQuery,
  type ProjectMetaPatch,
  type RepoSummaryWithMeta,
} from '@/features/dev-intel/commandCenter.service';
import {
  useWorkspaceMultigitQuery,
  type MultigitRepoItem,
} from '@/features/dev-intel/multigit.service';
import { useWorkspaceGraphQuery } from '@/features/dev-intel/graph.service';
import { ProjectQuickSwitcher } from '@/features/projects/ProjectQuickSwitcher';
import MissionControlHeader, {
  getPresetMeta,
  isPresetId,
  type LayoutPresetId,
  type MissionControlKpis,
  type WidgetId,
  type WidgetVisibility,
} from './MissionControlHeader';
import CommandCenterPalette from './CommandCenterPalette';
import MultigitPanel from './MultigitPanel';
import ReadyQueueTable from './ReadyQueueTable';
import RepoSummaryCard from './RepoSummaryCard';
import MomentumMatrix from './MomentumMatrix';
import DependencyGraphEditor from './DependencyGraphEditor';
import FlowAnalytics from './FlowAnalytics';
import AgentRoiPanel from './AgentRoiPanel';

const WEIGHTS_KEY = 'dev-intel.weights';
const PRESET_KEY = 'dev-intel.layout-preset';
const WIDGETS_KEY = 'dev-intel.widget-overrides';
const DEFAULT_WEIGHTS: LeverageWeights = { wp: 3, wu: 2.5, wd: 2, ws: 0.75 };
const DEFAULT_PRESET: LayoutPresetId = 'morning-triage';

function readWeights(): LeverageWeights {
  if (typeof window === 'undefined') return DEFAULT_WEIGHTS;
  try {
    const raw = window.localStorage.getItem(WEIGHTS_KEY);
    if (!raw) return DEFAULT_WEIGHTS;
    const parsed = JSON.parse(raw) as Partial<LeverageWeights>;
    return {
      wp: Number(parsed.wp ?? DEFAULT_WEIGHTS.wp),
      wu: Number(parsed.wu ?? DEFAULT_WEIGHTS.wu),
      wd: Number(parsed.wd ?? DEFAULT_WEIGHTS.wd),
      ws: Number(parsed.ws ?? DEFAULT_WEIGHTS.ws),
    };
  } catch {
    return DEFAULT_WEIGHTS;
  }
}

function readPreset(): LayoutPresetId {
  if (typeof window === 'undefined') return DEFAULT_PRESET;
  try {
    const raw = window.localStorage.getItem(PRESET_KEY);
    return isPresetId(raw) ? raw : DEFAULT_PRESET;
  } catch {
    return DEFAULT_PRESET;
  }
}

function readWidgetOverrides(): Partial<Record<LayoutPresetId, Partial<WidgetVisibility>>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(WIDGETS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function sortSummaries(items: RepoSummaryWithMeta[]): RepoSummaryWithMeta[] {
  return [...items].sort((a, b) => {
    const pinDiff = Number(b.isPinned) - Number(a.isPinned);
    if (pinDiff !== 0) return pinDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.projectName.localeCompare(b.projectName);
  });
}

export type CommandCenterPageProps = {
  onOpenRemoteGit?: (repo: MultigitRepoItem) => void;
};

export default function CommandCenterPage({ onOpenRemoteGit }: CommandCenterPageProps = {}) {
  const t = useTranslations('devIntel');
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;

  const [weights, setWeights] = useState<LeverageWeights>(DEFAULT_WEIGHTS);
  const [activePreset, setActivePreset] = useState<LayoutPresetId>(DEFAULT_PRESET);
  const [widgetOverrides, setWidgetOverrides] = useState<
    Partial<Record<LayoutPresetId, Partial<WidgetVisibility>>>
  >({});
  const [prefsReady, setPrefsReady] = useState(false);

  const [executor, setExecutor] = useState<'human' | 'agent' | undefined>();
  const [days, setDays] = useState(30);
  const [refreshingProjectId, setRefreshingProjectId] = useState<number | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [highlightedWidget, setHighlightedWidget] = useState<WidgetId | null>(null);

  useEffect(() => {
    setWeights(readWeights());
    setActivePreset(readPreset());
    setWidgetOverrides(readWidgetOverrides());
    setPrefsReady(true);
  }, []);

  useEffect(() => {
    if (!prefsReady) return;
    try {
      window.localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights));
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }, [weights, prefsReady]);

  useEffect(() => {
    if (!prefsReady) return;
    try {
      window.localStorage.setItem(PRESET_KEY, activePreset);
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }, [activePreset, prefsReady]);

  useEffect(() => {
    if (!prefsReady) return;
    try {
      window.localStorage.setItem(WIDGETS_KEY, JSON.stringify(widgetOverrides));
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }, [widgetOverrides, prefsReady]);

  const effectiveWidgets = useMemo<WidgetVisibility>(() => {
    const base = getPresetMeta(activePreset).defaultWidgets;
    const override = widgetOverrides[activePreset];
    if (!override) return base;
    return { ...base, ...override };
  }, [activePreset, widgetOverrides]);

  const isCustomWidgets = useMemo(() => {
    const base = getPresetMeta(activePreset).defaultWidgets;
    return (Object.keys(base) as WidgetId[]).some((key) => effectiveWidgets[key] !== base[key]);
  }, [activePreset, effectiveWidgets]);

  const params = useMemo(() => ({ weights, executor, days }), [weights, executor, days]);

  const ready = useReadyQueueQuery(workspaceId, { weights });
  const momentum = useMomentumQuery(workspaceId, { executor });
  const flow = useFlowQuery(workspaceId, params);
  const agents = useAgentRoiQuery(workspaceId, { days });
  const multigit = useWorkspaceMultigitQuery(workspaceId);
  const summaries = useWorkspaceSummariesQuery(workspaceId);
  const graph = useWorkspaceGraphQuery(workspaceId);

  const refreshSummary = useRefreshRepoSummaryMutation(workspaceId);
  const updateMeta = useUpdateProjectMetaMutation(workspaceId);

  useLiveRefresh({
    scope: workspaceId != null ? revScope.devIntel(workspaceId) : null,
    targets: workspaceId != null ? [qk.devIntel(workspaceId)] : [],
  });

  const sortedSummaries = useMemo(
    () => sortSummaries(summaries.data?.summaries ?? []),
    [summaries.data?.summaries],
  );

  const kpis = useMemo<MissionControlKpis>(() => {
    const repos = multigit.data?.repos ?? [];
    let attentionRepos = 0;
    let openPrs = 0;
    let failingCi = 0;
    for (const repo of repos) {
      if (repo.attentionScore > 0) attentionRepos += 1;
      openPrs += repo.openPrCount;
      failingCi += repo.failingCiCount;
    }
    const activeRepos =
      repos.length > 0
        ? repos.length
        : Math.max(momentum.data?.projects.length ?? 0, sortedSummaries.length);

    return {
      activeRepos,
      attentionRepos,
      readyTasks: ready.data?.items.length ?? 0,
      liveAgentRuns: agents.data?.live.length ?? 0,
      openPrs,
      failingCi,
    };
  }, [
    multigit.data?.repos,
    momentum.data?.projects.length,
    sortedSummaries.length,
    ready.data?.items.length,
    agents.data?.live.length,
  ]);

  const handleSelectPreset = useCallback((presetId: LayoutPresetId) => {
    setActivePreset(presetId);
  }, []);

  const handleToggleWidget = useCallback(
    (widgetId: WidgetId, visible: boolean) => {
      setWidgetOverrides((prev) => ({
        ...prev,
        [activePreset]: {
          ...prev[activePreset],
          [widgetId]: visible,
        },
      }));
    },
    [activePreset],
  );

  const handleResetWidgets = useCallback(() => {
    setWidgetOverrides((prev) => {
      const next = { ...prev };
      delete next[activePreset];
      return next;
    });
  }, [activePreset]);

  const handleJumpToWidget = useCallback(
    (widgetId: WidgetId) => {
      setWidgetOverrides((prev) => {
        const currentPresetOverride = prev[activePreset] ?? {};
        const patch: Partial<WidgetVisibility> = { [widgetId]: true };
        if (widgetId === 'flow') {
          patch.agents = true;
        }
        return {
          ...prev,
          [activePreset]: { ...currentPresetOverride, ...patch },
        };
      });
      setHighlightedWidget(widgetId);
      setTimeout(() => {
        setHighlightedWidget((prev) => (prev === widgetId ? null : prev));
      }, 1200);
      requestAnimationFrame(() => {
        const el = document.getElementById(`cc-section-${widgetId}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },
    [activePreset],
  );

  const handleRefreshSummary = useCallback(
    async (projectId: number, useLlm: boolean) => {
      setRefreshingProjectId(projectId);
      try {
        await refreshSummary.mutateAsync({ projectId, useLlm });
      } finally {
        setRefreshingProjectId((prev) => (prev === projectId ? null : prev));
      }
    },
    [refreshSummary],
  );

  const handleUpdateMeta = useCallback(
    async (projectId: number, patch: ProjectMetaPatch) => {
      await updateMeta.mutateAsync({ projectId, patch });
    },
    [updateMeta],
  );

  if (workspaceId == null) return null;

  const isAllLoaded = !momentum.isLoading && !multigit.isLoading && !summaries.isLoading;
  const noProjects =
    isAllLoaded &&
    (momentum.data?.projects.length ?? 0) === 0 &&
    (multigit.data?.repos.length ?? 0) === 0 &&
    sortedSummaries.length === 0;

  const anyVisible = Object.values(effectiveWidgets).some(Boolean);
  const isBento = activePreset === 'all-panels';
  const isOpsFlow = activePreset === 'ops-flow';
  const isGraphDeps = activePreset === 'graph-deps';

  const criticalPath = graph.data?.report.criticalPath ?? graph.data?.criticalPath;
  const bottlenecks = criticalPath?.bottlenecks ?? [];

  const sectionSpan = (widgetId: WidgetId): string => {
    if (!isBento && !isOpsFlow) return 'col-span-12';
    if (isOpsFlow) {
      if (widgetId === 'flow' || widgetId === 'agents') return 'col-span-12 xl:col-span-6';
      return 'col-span-12';
    }
    // Unified bento grid for All Panels
    switch (widgetId) {
      case 'multigit':
      case 'summaries':
      case 'graph':
      case 'momentum':
        return 'col-span-12';
      case 'ready':
        return 'col-span-12';
      case 'flow':
      case 'agents':
        return 'col-span-12 xl:col-span-6';
    }
  };

  return (
    <div className="flex w-full flex-col gap-5 px-4 py-4 sm:px-6 lg:px-7">
      <MissionControlHeader
        title={t('title')}
        kpis={kpis}
        activePreset={activePreset}
        widgets={effectiveWidgets}
        isCustomWidgets={isCustomWidgets}
        onSelectPreset={handleSelectPreset}
        onToggleWidget={handleToggleWidget}
        onResetWidgets={handleResetWidgets}
        onOpenProjectSwitcher={() => setSwitcherOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <ProjectQuickSwitcher
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        showTrigger={false}
        enableShortcut
      />

      <CommandCenterPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onSelectPreset={handleSelectPreset}
        onJumpToWidget={handleJumpToWidget}
        onOpenProjectSwitcher={() => setSwitcherOpen(true)}
      />

      {noProjects ? (
        <div className="rounded-lg bg-muted/30 p-8 text-center text-sm text-muted-foreground">
          {t('emptyProjects')}
        </div>
      ) : !anyVisible ? (
        <div className="flex flex-col items-center gap-3 rounded-lg bg-muted/30 p-8 text-center text-sm text-muted-foreground">
          <span>All panels are hidden in this layout.</span>
          <Button type="button" size="sm" variant="outline" onClick={handleResetWidgets}>
            Restore preset panels
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-12 gap-x-6 gap-y-7">
          {effectiveWidgets.multigit && (
            <WidgetSection
              id="cc-section-multigit"
              title="Multigit Alerts & Fleet Status"
              meta={
                kpis.attentionRepos > 0
                  ? `${kpis.attentionRepos} need attention`
                  : `${kpis.activeRepos} repos`
              }
              highlighted={highlightedWidget === 'multigit'}
              className={sectionSpan('multigit')}
            >
              <MultigitPanel
                workspaceId={workspaceId}
                workspaceSlug={workspace?.slug}
                onOpenRemoteGit={onOpenRemoteGit}
              />
            </WidgetSection>
          )}

          {effectiveWidgets.ready && (
            <WidgetSection
              id="cc-section-ready"
              title="Recommended Next Tasks"
              meta={ready.data ? `${ready.data.items.length} ready` : undefined}
              highlighted={highlightedWidget === 'ready'}
              className={sectionSpan('ready')}
              actions={
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" size="sm" variant="ghost" className="h-7 gap-1.5 text-xs">
                      <SlidersHorizontal className="size-3.5" />
                      Weights
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80">
                    <WeightSliders weights={weights} onChange={setWeights} />
                  </PopoverContent>
                </Popover>
              }
            >
              {ready.data?.items.length ? (
                <ReadyQueueTable items={ready.data.items} />
              ) : (
                <p className="text-sm text-muted-foreground">{t('emptyReady')}</p>
              )}
            </WidgetSection>
          )}

          {effectiveWidgets.summaries && (
            <WidgetSection
              id="cc-section-summaries"
              title="Per-Repo Summaries"
              meta={sortedSummaries.length > 0 ? `${sortedSummaries.length} repos` : undefined}
              highlighted={highlightedWidget === 'summaries'}
              className={sectionSpan('summaries')}
            >
              {summaries.isLoading ? (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {Array.from({ length: 3 }).map((_, index) => (
                    <div key={index} className="h-44 animate-pulse rounded-lg bg-muted/40" />
                  ))}
                </div>
              ) : sortedSummaries.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No repository summaries available yet.
                </p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {sortedSummaries.map((item) => (
                    <RepoSummaryCard
                      key={item.projectId}
                      item={item}
                      onRefresh={handleRefreshSummary}
                      onUpdateMeta={handleUpdateMeta}
                      isRefreshing={refreshingProjectId === item.projectId}
                    />
                  ))}
                </div>
              )}
            </WidgetSection>
          )}

          {effectiveWidgets.momentum && (
            <WidgetSection
              id="cc-section-momentum"
              title="Momentum Matrix"
              meta={
                momentum.data ? `${momentum.data.projects.length} projects` : undefined
              }
              highlighted={highlightedWidget === 'momentum'}
              className={sectionSpan('momentum')}
            >
              {momentum.data && momentum.data.projects.length > 0 ? (
                <MomentumMatrix projects={momentum.data.projects} />
              ) : (
                <p className="text-sm text-muted-foreground">{t('emptyProjects')}</p>
              )}
            </WidgetSection>
          )}

          {effectiveWidgets.graph && (
            <WidgetSection
              id="cc-section-graph"
              title="Interactive Dependency Graph"
              meta={
                criticalPath ? `Critical path: ${criticalPath.length}` : undefined
              }
              highlighted={highlightedWidget === 'graph'}
              className={sectionSpan('graph')}
            >
              <div className="flex flex-col gap-4">
                <DependencyGraphEditor workspaceId={workspaceId} />
                {isGraphDeps && bottlenecks.length > 0 && (
                  <div className="rounded-lg bg-muted/30 p-3.5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Critical Path Bottlenecks
                      </h3>
                      <span className="text-xs tabular-nums text-subtle-foreground">
                        {criticalPath?.nodes.length ?? 0} nodes on path
                      </span>
                    </div>
                    <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {bottlenecks.slice(0, 6).map((node) => (
                        <li
                          key={node.beadId}
                          className="flex items-start justify-between gap-2 rounded-md bg-background/70 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {node.beadId}
                              </span>
                              {node.onCriticalPath && (
                                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                  critical
                                </Badge>
                              )}
                            </div>
                            <p className="mt-0.5 truncate font-medium text-foreground">
                              {node.title}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                            {node.downstreamCount} downstream
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </WidgetSection>
          )}

          {effectiveWidgets.flow && (
            <WidgetSection
              id="cc-section-flow"
              title="Flow Analytics"
              highlighted={highlightedWidget === 'flow'}
              className={sectionSpan('flow')}
              actions={
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-1.5 text-muted-foreground">
                    <span>{t('flow.executor')}</span>
                    <select
                      aria-label={t('flow.executor')}
                      className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                      value={executor ?? ''}
                      onChange={(event) =>
                        setExecutor(
                          event.target.value === 'human' || event.target.value === 'agent'
                            ? event.target.value
                            : undefined,
                        )
                      }
                    >
                      <option value="">{t('flow.anyone')}</option>
                      <option value="human">{t('flow.human')}</option>
                      <option value="agent">{t('flow.agent')}</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-muted-foreground">
                    <span>{t('flow.days')}</span>
                    <input
                      type="number"
                      aria-label={t('flow.days')}
                      min={1}
                      max={365}
                      className="h-7 w-16 rounded-md border border-input bg-background px-2 text-xs tabular-nums text-foreground"
                      value={days}
                      onChange={(event) => setDays(Number(event.target.value) || 30)}
                    />
                  </label>
                </div>
              }
            >
              {flow.data ? (
                <FlowAnalytics data={flow.data} />
              ) : (
                <div className="h-40 animate-pulse rounded-lg bg-muted/30" />
              )}
            </WidgetSection>
          )}

          {effectiveWidgets.agents && (
            <WidgetSection
              id="cc-section-agents"
              title={
                activePreset === 'deep-focus'
                  ? 'Active Agent Runs & ROI'
                  : 'Agent ROI & Live Runs'
              }
              meta={
                kpis.liveAgentRuns > 0 ? `${kpis.liveAgentRuns} live` : 'idle'
              }
              highlighted={highlightedWidget === 'agents'}
              className={sectionSpan('agents')}
            >
              {agents.data ? (
                <AgentRoiPanel data={agents.data} />
              ) : (
                <div className="h-40 animate-pulse rounded-lg bg-muted/30" />
              )}
            </WidgetSection>
          )}
        </div>
      )}
    </div>
  );
}

function WidgetSection({
  id,
  title,
  meta,
  actions,
  highlighted = false,
  className,
  children,
}: {
  id: string;
  title: string;
  meta?: string;
  actions?: ReactNode;
  highlighted?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={cn(
        'flex scroll-mt-4 flex-col gap-3 rounded-lg transition-colors duration-300',
        highlighted && 'bg-accent/25 ring-1 ring-ring/40',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider pb-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm font-medium text-foreground">{title}</h2>
          {meta && (
            <span className="text-xs tabular-nums text-subtle-foreground">{meta}</span>
          )}
        </div>
        {actions}
      </div>
      <div>{children}</div>
    </section>
  );
}

function WeightSliders({
  weights,
  onChange,
}: {
  weights: LeverageWeights;
  onChange: (next: LeverageWeights) => void;
}) {
  const t = useTranslations('devIntel.weights');
  const fields = [
    ['wp', t('priority'), 0, 10, 0.25],
    ['wu', t('unblocks'), 0, 10, 0.25],
    ['wd', t('urgency'), 0, 10, 0.25],
    ['ws', t('staleness'), 0, 5, 0.05],
  ] as const;
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-xs font-semibold text-foreground">{t('title')}</legend>
      {fields.map(([key, label, min, max, step]) => (
        <label key={key} className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="flex justify-between">
            <span>{label}</span>
            <span className="tabular-nums text-foreground">{weights[key].toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={weights[key]}
            onChange={(event) => onChange({ ...weights, [key]: Number(event.target.value) })}
          />
        </label>
      ))}
    </fieldset>
  );
}
