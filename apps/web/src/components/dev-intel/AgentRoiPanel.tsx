'use client';

import { useTranslations } from 'next-intl';
import type { AgentRoi } from '@/lib/api/endpoints/devIntel';

export default function AgentRoiPanel({ data }: { data: AgentRoi }) {
  const t = useTranslations('devIntel.agents');
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid gap-3 sm:grid-cols-4">
        {(
          [
            ['success', data.success],
            ['failed', data.failed],
            ['closed', data.closedIssues],
            ['depthClamped', data.depthClamped],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="rounded-lg bg-muted/40 p-3">
            <dt className="text-xs text-muted-foreground">{t(key)}</dt>
            <dd className="mt-1 text-lg tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted-foreground">
        {t('costPerClosed')}: {data.costPerClosedIssue.toFixed(4)}
      </p>

      <section>
        <h3 className="mb-2 text-sm font-medium">{t('live')}</h3>
        {data.live.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noneLive')}</p>
        ) : (
          <ul className="divide-y divide-divider text-sm">
            {data.live.map((run) => (
              <li key={run.runId} className="flex justify-between gap-3 py-2">
                <span>
                  {run.agentName} · {run.projectRef}
                </span>
                <span className="text-xs text-muted-foreground">
                  {run.lastSeenAt ? `${t('lastSeen')} ${run.lastSeenAt}` : t('noneLive')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-medium">{t('byModel')}</h3>
        <SpendTable
          rows={data.byModel.map((row) => ({
            name: row.model,
            tokens: row.tokensIn + row.tokensOut,
            cost: row.cost,
          }))}
        />
      </section>
      <section>
        <h3 className="mb-2 text-sm font-medium">{t('byProject')}</h3>
        <SpendTable
          rows={data.byProject.map((row) => ({
            name: row.name,
            tokens: row.tokensIn + row.tokensOut,
            cost: row.cost,
          }))}
        />
      </section>
    </div>
  );
}

function SpendTable({ rows }: { rows: { name: string; tokens: number; cost: number }[] }) {
  const t = useTranslations('devIntel.agents');
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground">
        <tr>
          <th className="py-2 font-medium" />
          <th className="py-2 font-medium">{t('tokens')}</th>
          <th className="py-2 font-medium">{t('cost')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name} className="border-t border-divider">
            <td className="py-2">{row.name}</td>
            <td className="py-2 tabular-nums">{row.tokens}</td>
            <td className="py-2 tabular-nums">{row.cost.toFixed(4)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
