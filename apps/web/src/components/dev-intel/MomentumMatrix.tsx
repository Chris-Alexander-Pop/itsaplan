'use client';

import { useTranslations } from 'next-intl';
import type { MomentumProject } from '@/lib/api/endpoints/devIntel';
import { Badge } from '@/components/ui/badge';

function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const points = values
    .map((value, index) => {
      const x = values.length === 1 ? 0 : (index / (values.length - 1)) * 100;
      const y = 24 - (value / max) * 22;
      return `${x},${y}`;
    })
    .join(' ');
  return (
    <svg viewBox="0 0 100 24" className="h-6 w-28 text-muted-foreground" aria-hidden>
      <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={points} />
    </svg>
  );
}

export default function MomentumMatrix({ projects }: { projects: MomentumProject[] }) {
  const t = useTranslations('devIntel.momentum');
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {projects.map((project) => (
        <article key={project.projectId} className="rounded-lg bg-muted/40 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-medium">{project.name}</h3>
              <p className="text-xs text-muted-foreground">
                {project.branch ?? t('noBranch')}
              </p>
            </div>
            <Badge variant="outline">{t(`health.${project.health}`)}</Badge>
          </div>
          <div className="mt-3 flex items-end justify-between gap-3">
            <Sparkline values={project.sparkline} />
            <dl className="grid grid-cols-2 gap-x-4 text-xs text-muted-foreground">
              <dt>{t('wip')}</dt>
              <dd className="text-end tabular-nums text-foreground">{project.wip}</dd>
              <dt>{t('burnup')}</dt>
              <dd className="text-end tabular-nums text-foreground">{project.burnup}%</dd>
            </dl>
          </div>
        </article>
      ))}
    </div>
  );
}
