'use client';

import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { useLiveRefresh } from '@/hooks/useLiveRefresh';
import { revScope } from '@/utils/revScopes';
import { qk } from '@/services/queryKeys';
import { useIssueBeadQuery } from '@/features/dev-intel/commandCenter.service';

export default function BeadsBadge({ issueId }: { issueId: number }) {
  const t = useTranslations('devIntel.badge');
  const bead = useIssueBeadQuery(issueId);
  useLiveRefresh({
    scope: revScope.issue(issueId),
    targets: [qk.issueBead(issueId)],
  });
  if (!bead.data?.beadId) return null;
  return (
    <Badge variant="outline" className="ms-1 shrink-0 font-mono text-[11px] text-muted-foreground">
      {bead.data.beadId}
      {bead.data.isReady ? <span className="text-subtle-foreground"> · {t('ready')}</span> : null}
    </Badge>
  );
}
