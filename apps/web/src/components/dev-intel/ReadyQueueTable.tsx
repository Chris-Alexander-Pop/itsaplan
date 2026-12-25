'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { EnrichedReadyQueueItem } from '@/features/dev-intel/commandCenter.service';
import { updateIssue } from '@/lib/api/endpoints/issues';
import { copyText } from '@/utils/clipboard';
import { issuePath } from '@/utils/paths';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAiAgentsQuery } from '@/services/aiAgents.service';

const PRIORITY_STYLE: Record<number, string> = {
  0: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
  1: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  2: 'border-border bg-muted/60 text-foreground',
  3: 'border-border bg-muted/30 text-muted-foreground',
  4: 'border-border bg-transparent text-muted-foreground',
};

function deadlinePill(deadlineAt: string | null | undefined): { text: string; tone: string } | null {
  if (!deadlineAt) return null;
  const parsed = new Date(deadlineAt);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date().toISOString().slice(0, 10);
  const target = parsed.toISOString().slice(0, 10);
  const days = Math.round(
    (Date.parse(`${target}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
  if (days < 0) {
    return { text: `Overdue ${Math.abs(days)}d`, tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' };
  }
  if (days === 0) {
    return { text: 'Due today', tone: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' };
  }
  if (days <= 14) {
    return { text: `Due ${days}d`, tone: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300' };
  }
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function DelegatePicker({
  item,
  selectRef,
}: {
  item: EnrichedReadyQueueItem;
  selectRef?: (el: HTMLSelectElement | null) => void;
}) {
  const t = useTranslations('devIntel.ready');
  const agents = useAiAgentsQuery(item.teamId, item.projectId);
  const external = (agents.data ?? []).filter((agent) => agent.kind === 'external');
  const [busy, setBusy] = useState(false);
  if (external.length === 0) {
    return <span className="text-xs text-muted-foreground">{t('noAgent')}</span>;
  }
  return (
    <select
      ref={selectRef}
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

export default function ReadyQueueTable({ items }: { items: EnrichedReadyQueueItem[] }) {
  const t = useTranslations('devIntel.ready');
  const ws = useWorkspaceSlug();
  const router = useRouter();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedIssueId, setCopiedIssueId] = useState<number | null>(null);
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const delegateRefs = useRef<Array<HTMLSelectElement | null>>([]);

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (items.length === 0) return 0;
      return Math.min(prev, items.length - 1);
    });
  }, [items.length]);

  const handleCopyClaim = useCallback(async (item: EnrichedReadyQueueItem) => {
    if (!item.claimCommand) return;
    await copyText(item.claimCommand);
    setCopiedIssueId(item.issueId);
    setTimeout(() => setCopiedIssueId((prev) => (prev === item.issueId ? null : prev)), 1500);
  }, []);

  useEffect(() => {
    if (items.length === 0) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key;
      if (key === 'j' || key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex((prev) => {
          const next = Math.min(items.length - 1, prev + 1);
          rowRefs.current[next]?.scrollIntoView({ block: 'nearest' });
          return next;
        });
      } else if (key === 'k' || key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex((prev) => {
          const next = Math.max(0, prev - 1);
          rowRefs.current[next]?.scrollIntoView({ block: 'nearest' });
          return next;
        });
      } else if (key === 'Enter') {
        const current = items[selectedIndex];
        if (!current) return;
        event.preventDefault();
        router.push(issuePath(ws, current.projectRef, current.sequenceNumber));
      } else if (key === 'c') {
        const current = items[selectedIndex];
        if (!current?.claimCommand) return;
        event.preventDefault();
        void handleCopyClaim(current);
      } else if (key === 'd') {
        const picker = delegateRefs.current[selectedIndex];
        if (!picker) return;
        event.preventDefault();
        picker.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, selectedIndex, router, ws, handleCopyClaim]);

  if (items.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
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
            {items.map((item, index) => {
              const isSelected = index === selectedIndex;
              const deadline = deadlinePill(item.projectDeadlineAt);
              const reasons = item.rankReasons ?? [];
              return (
                <tr
                  key={item.issueId}
                  ref={(el) => {
                    rowRefs.current[index] = el;
                  }}
                  onClick={() => setSelectedIndex(index)}
                  aria-selected={isSelected}
                  className={`border-t border-divider transition-colors ${
                    isSelected ? 'bg-accent/50' : 'hover:bg-muted/30'
                  }`}
                >
                  <td className="py-2 pe-3">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                      <span>{item.title}</span>
                      {item.projectPriority != null && (
                        <span
                          className={`inline-flex h-5 items-center rounded-full border px-1.5 text-[10px] font-medium ${PRIORITY_STYLE[item.projectPriority] ?? PRIORITY_STYLE[2]}`}
                        >
                          P{item.projectPriority}
                        </span>
                      )}
                      {deadline && (
                        <span
                          className={`inline-flex h-5 items-center rounded-full border px-1.5 text-[10px] font-medium ${deadline.tone}`}
                        >
                          {deadline.text}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {item.identifier}
                      {item.beadId ? ` · ${item.beadId}` : ''}
                      {` · ${item.projectName}`}
                    </div>
                    {reasons.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {reasons.map((reason) => (
                          <Badge key={reason} variant="outline" className="px-1.5 py-0 text-[10px]">
                            {reason}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="py-2 pe-3 tabular-nums font-medium">{item.parts.score.toFixed(2)}</td>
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
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleCopyClaim(item);
                          }}
                        >
                          {copiedIssueId === item.issueId ? t('copied') : t('copyClaim')}
                        </Button>
                      )}
                      <DelegatePicker
                        item={item}
                        selectRef={(el) => {
                          delegateRefs.current[index] = el;
                        }}
                      />
                      <Button type="button" size="sm" variant="ghost" asChild>
                        <Link href={issuePath(ws, item.projectRef, item.sequenceNumber)}>
                          {t('open')}
                        </Link>
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Keyboard: <kbd className="rounded border px-1">j</kbd>/<kbd className="rounded border px-1">k</kbd> move ·{' '}
        <kbd className="rounded border px-1">Enter</kbd> open ·{' '}
        <kbd className="rounded border px-1">c</kbd> copy claim ·{' '}
        <kbd className="rounded border px-1">d</kbd> delegate
      </p>
    </div>
  );
}
