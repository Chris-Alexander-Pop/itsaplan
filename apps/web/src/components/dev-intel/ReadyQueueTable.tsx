'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReadyQueueItem } from '@/lib/api/endpoints/devIntel';
import { updateIssue } from '@/lib/api/endpoints/issues';
import { copyText } from '@/utils/clipboard';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Button } from '@/components/ui/button';
import { useAiAgentsQuery } from '@/services/aiAgents.service';

function DelegatePicker({ item }: { item: ReadyQueueItem }) {
  const t = useTranslations('devIntel.ready');
  const agents = useAiAgentsQuery(item.teamId, item.projectId);
  const external = (agents.data ?? []).filter((agent) => agent.kind === 'external');
  const [busy, setBusy] = useState(false);
  if (external.length === 0) {
    return <span className="text-xs text-muted-foreground">{t('noAgent')}</span>;
  }
  return (
    <select
      className="h-8 rounded-md border border-input bg-background px-2 text-xs"
      defaultValue=""
      disabled={busy}
      aria-label={t('delegate')}
      onChange={async (event) => {
        const userId = event.target.value;
        if (!userId) return;
        setBusy(true);
        try {
          await updateIssue(item.issueId, { delegateUserId: userId });
        } finally {
          setBusy(false);
        }
      }}
    >
      <option value="">{t('delegate')}</option>
      {external.map((agent) => (
        <option key={agent.id} value={agent.userId}>
          {agent.name}
        </option>
      ))}
    </select>
  );
}

export default function ReadyQueueTable({ items }: { items: ReadyQueueItem[] }) {
  const t = useTranslations('devIntel.ready');
  const ws = useWorkspaceSlug();
  if (items.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-2 pe-3 font-medium">{t('issue')}</th>
            <th className="py-2 pe-3 font-medium">{t('score')}</th>
            <th className="py-2 pe-3 font-medium">{t('priority')}</th>
            <th className="py-2 pe-3 font-medium">{t('unblocks')}</th>
            <th className="py-2 pe-3 font-medium">{t('urgency')}</th>
            <th className="py-2 pe-3 font-medium">{t('staleness')}</th>
            <th className="py-2 font-medium" />
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.issueId} className="border-t border-divider">
              <td className="py-2 pe-3">
                <div className="font-medium">{item.title}</div>
                <div className="text-xs text-muted-foreground">
                  {item.identifier}
                  {item.beadId ? ` · ${item.beadId}` : ''}
                  {` · ${item.projectName}`}
                </div>
              </td>
              <td className="py-2 pe-3 tabular-nums">{item.parts.score.toFixed(2)}</td>
              <td className="py-2 pe-3 tabular-nums">{item.parts.priority}</td>
              <td className="py-2 pe-3 tabular-nums">{item.parts.unblocks}</td>
              <td className="py-2 pe-3 tabular-nums">{item.parts.urgency}</td>
              <td className="py-2 pe-3 tabular-nums">{item.parts.staleness}</td>
              <td className="py-2">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {item.claimCommand && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => copyText(item.claimCommand!)}
                    >
                      {t('copyClaim')}
                    </Button>
                  )}
                  <DelegatePicker item={item} />
                  <Button type="button" size="sm" variant="ghost" asChild>
                    <Link href={issuePath(ws, item.projectRef, item.sequenceNumber)}>{t('open')}</Link>
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
