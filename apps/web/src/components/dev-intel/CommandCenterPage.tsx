'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { LeverageWeights } from '@/lib/api/endpoints/devIntel';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { revScope } from '@/utils/revScopes';
import { qk } from '@/services/queryKeys';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useAgentRoiQuery,
  useFlowQuery,
  useMomentumQuery,
  useReadyQueueQuery,
} from '@/features/dev-intel/commandCenter.service';
import ReadyQueueTable from './ReadyQueueTable';
import MomentumMatrix from './MomentumMatrix';
import FlowAnalytics from './FlowAnalytics';
import AgentRoiPanel from './AgentRoiPanel';

const WEIGHTS_KEY = 'dev-intel.weights';
const DEFAULT_WEIGHTS: LeverageWeights = { wp: 3, wu: 2.5, wd: 2, ws: 0.75 };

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

export default function CommandCenterPage() {
  const t = useTranslations('devIntel');
  const workspaceId = useCurrentWorkspace()?.id;
  const [weights, setWeights] = useState<LeverageWeights>(DEFAULT_WEIGHTS);
  const [weightsReady, setWeightsReady] = useState(false);
  const [executor, setExecutor] = useState<'human' | 'agent' | undefined>();
  const [days, setDays] = useState(30);

  useEffect(() => {
    setWeights(readWeights());
    setWeightsReady(true);
  }, []);

  useEffect(() => {
    if (!weightsReady) return;
    window.localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights));
  }, [weights, weightsReady]);

  const params = useMemo(
    () => ({ weights, executor, days }),
    [weights, executor, days],
  );
  const ready = useReadyQueueQuery(workspaceId, { weights });
  const momentum = useMomentumQuery(workspaceId, { executor });
  const flow = useFlowQuery(workspaceId, params);
  const agents = useAgentRoiQuery(workspaceId, { days });

  useLiveRefresh({
    scope: workspaceId != null ? revScope.devIntel(workspaceId) : null,
    targets: workspaceId != null ? [qk.devIntel(workspaceId)] : [],
  });

  if (workspaceId == null) return null;
  const noProjects = (momentum.data?.projects.length ?? 0) === 0 && !momentum.isLoading;

  return (
    <div className="flex flex-col gap-4 p-4">
      <h1 className="text-lg font-medium">{t('title')}</h1>
      {noProjects ? (
        <p className="text-sm text-muted-foreground">{t('emptyProjects')}</p>
      ) : (
        <Tabs defaultValue="overview">
          <TabsList>
            <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
            <TabsTrigger value="ready">{t('tabs.ready')}</TabsTrigger>
            <TabsTrigger value="flow">{t('tabs.flow')}</TabsTrigger>
            <TabsTrigger value="agents">{t('tabs.agents')}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview">
            {momentum.data && <MomentumMatrix projects={momentum.data.projects} />}
          </TabsContent>
          <TabsContent value="ready" className="flex flex-col gap-4">
            <WeightSliders weights={weights} onChange={setWeights} />
            {ready.data?.items.length ? (
              <ReadyQueueTable items={ready.data.items} />
            ) : (
              <p className="text-sm text-muted-foreground">{t('emptyReady')}</p>
            )}
          </TabsContent>
          <TabsContent value="flow" className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="flex items-center gap-2">
                {t('flow.executor')}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2"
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
              <label className="flex items-center gap-2">
                {t('flow.days')}
                <input
                  type="number"
                  min={1}
                  max={365}
                  className="h-8 w-20 rounded-md border border-input bg-background px-2"
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value) || 30)}
                />
              </label>
            </div>
            {flow.data && <FlowAnalytics data={flow.data} />}
          </TabsContent>
          <TabsContent value="agents">{agents.data && <AgentRoiPanel data={agents.data} />}</TabsContent>
        </Tabs>
      )}
    </div>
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
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="text-sm font-medium">{t('title')}</legend>
      {fields.map(([key, label, min, max, step]) => (
        <label key={key} className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="flex justify-between">
            {label}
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
