'use client';

import { Fragment, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ScrollText,
  Search,
  Server,
  User,
  X,
} from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  type AuditActorKind,
  type AuditLogEntry,
  downloadAuditExport,
  useAuditLogsQuery,
} from './auditLog.service';

const PAGE_SIZE = 50;

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function ActorBadge({ kind }: { kind: AuditActorKind }) {
  if (kind === 'agent') {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300"
      >
        <Bot className="size-3" />
        Agent
      </Badge>
    );
  }
  if (kind === 'system') {
    return (
      <Badge
        variant="outline"
        className="gap-1 border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300"
      >
        <Server className="size-3" />
        System
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1">
      <User className="size-3" />
      Human
    </Badge>
  );
}

function hasMetadata(entry: AuditLogEntry): boolean {
  return entry.metadata != null && Object.keys(entry.metadata).length > 0;
}

export default function WorkspaceAuditLogPage({ workspaceId }: { workspaceId: number }) {
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<string>('all');
  const [resourceType, setResourceType] = useState<string>('all');
  const [actorKind, setActorKind] = useState<AuditActorKind | 'all'>('all');
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const { data, isLoading, isFetching, error } = useAuditLogsQuery(workspaceId, {
    action: action === 'all' ? undefined : action,
    resourceType: resourceType === 'all' ? undefined : resourceType,
    actorKind,
    q: search || undefined,
    limit: PAGE_SIZE,
    offset,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const actions = data?.facets.actions ?? [];
  const resourceTypes = data?.facets.resourceTypes ?? [];
  const hasActiveFilters =
    search.trim().length > 0 || action !== 'all' || resourceType !== 'all' || actorKind !== 'all';

  const startIndex = total === 0 ? 0 : offset + 1;
  const endIndex = Math.min(offset + items.length, total);

  function resetFilters() {
    setSearch('');
    setAction('all');
    setResourceType('all');
    setActorKind('all');
    setOffset(0);
  }

  return (
    <SectionPageView
      title="Audit Log"
      description="Inspect actions taken by team members, agents, and automated systems across this workspace."
      wide
      actions={
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={items.length === 0}
            onClick={() => downloadAuditExport(items, 'csv', workspaceId)}
          >
            <Download className="size-3.5" />
            Export CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={items.length === 0}
            onClick={() => downloadAuditExport(items, 'json', workspaceId)}
          >
            <Download className="size-3.5" />
            Export JSON
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-card p-3 shadow-sm">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
              placeholder="Search summary, actor, action, resource ID…"
              className="pl-8"
              aria-label="Search audit log"
            />
          </div>

          <Select
            value={action}
            onValueChange={(value) => {
              setAction(value);
              setOffset(0);
            }}
          >
            <SelectTrigger className="w-[180px]" aria-label="Filter by action">
              <SelectValue placeholder="All actions" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All actions</SelectItem>
              {actions.map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={resourceType}
            onValueChange={(value) => {
              setResourceType(value);
              setOffset(0);
            }}
          >
            <SelectTrigger className="w-[180px]" aria-label="Filter by resource type">
              <SelectValue placeholder="All resources" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All resources</SelectItem>
              {resourceTypes.map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={actorKind}
            onValueChange={(value) => {
              setActorKind(value as AuditActorKind | 'all');
              setOffset(0);
            }}
          >
            <SelectTrigger className="w-[140px]" aria-label="Filter by actor kind">
              <SelectValue placeholder="All actors" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All actors</SelectItem>
              <SelectItem value="human">Human</SelectItem>
              <SelectItem value="agent">Agent</SelectItem>
              <SelectItem value="system">System</SelectItem>
            </SelectContent>
          </Select>

          {hasActiveFilters && (
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              <X className="size-3.5" />
              Clear
            </Button>
          )}
        </div>

        {isLoading ? (
          <div className="space-y-2 rounded-xl bg-card p-4 shadow-sm">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
            Failed to load workspace audit log.
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-16 text-center">
            <ScrollText className="mb-3 size-8 text-muted-foreground" />
            <h3 className="text-sm font-semibold">
              {hasActiveFilters ? 'No matching audit events' : 'No audit events yet'}
            </h3>
            <p className="mt-1 max-w-sm text-xs text-muted-foreground">
              {hasActiveFilters
                ? 'Try widening your search query or clearing one of the active filters.'
                : 'Workspace mutations, agent runs, and system actions will appear here as they happen.'}
            </p>
            {hasActiveFilters && (
              <Button variant="outline" size="sm" className="mt-4" onClick={resetFilters}>
                Reset filters
              </Button>
            )}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl bg-card shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border/60 bg-muted/40 text-xs font-medium text-muted-foreground">
                  <tr>
                    <th className="w-8 px-3 py-2.5" aria-label="Expand metadata" />
                    <th className="px-3 py-2.5">When</th>
                    <th className="px-3 py-2.5">Actor</th>
                    <th className="px-3 py-2.5">Action</th>
                    <th className="px-3 py-2.5">Resource</th>
                    <th className="px-3 py-2.5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {items.map((entry) => {
                    const expanded = expandedId === entry.id;
                    const expandable = hasMetadata(entry);
                    return (
                      <Fragment key={entry.id}>
                        <tr
                          className={
                            expandable
                              ? 'cursor-pointer transition-colors hover:bg-muted/30'
                              : 'transition-colors hover:bg-muted/20'
                          }
                          onClick={() => {
                            if (expandable) setExpandedId(expanded ? null : entry.id);
                          }}
                        >
                          <td className="px-3 py-2.5 text-muted-foreground">
                            {expandable ? (
                              expanded ? (
                                <ChevronDown className="size-4" />
                              ) : (
                                <ChevronRight className="size-4" />
                              )
                            ) : null}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted-foreground tabular-nums">
                            {formatTimestamp(entry.occurredAt)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <ActorBadge kind={entry.actorKind} />
                              <span className="truncate text-xs font-medium">
                                {entry.actorName || entry.actorUserId || '—'}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant="secondary" className="font-mono text-[11px]">
                              {entry.action}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-xs">
                            <span className="font-medium">{entry.resourceType}</span>
                            {entry.resourceId && (
                              <span className="ml-1 font-mono text-muted-foreground">
                                #{entry.resourceId}
                              </span>
                            )}
                          </td>
                          <td className="max-w-[360px] truncate px-3 py-2.5 text-xs text-muted-foreground">
                            {entry.summary || '—'}
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="bg-muted/20">
                            <td colSpan={6} className="px-6 py-3">
                              <div className="space-y-1.5">
                                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                  Event Metadata
                                </p>
                                <pre className="max-h-72 overflow-auto rounded-lg border border-border/60 bg-background p-3 font-mono text-xs leading-relaxed">
                                  {JSON.stringify(entry.metadata, null, 2)}
                                </pre>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                Showing {startIndex}–{endIndex} of {total}
                {isFetching ? ' (updating…)' : ''}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  <ChevronLeft className="size-3.5" />
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  Next
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </SectionPageView>
  );
}
