'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArchiveIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  GitPullRequestIcon,
  LayoutGridIcon,
  Loader2Icon,
  PinIcon,
  PinOffIcon,
  PlayCircleIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TagIcon,
  XIcon,
  BookOpenIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { documentsPath, homeSectionPath, projectPath } from '@/utils/paths';
import {
  useBulkUpdateProjectMetaMutation,
  useUpdateProjectMetaMutation,
  type BulkProjectMetaPatch,
} from '@/features/dev-intel/commandCenter.service';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { DefaultBoardViewDialog } from './DefaultBoardViewDialog';
import { ProjectQuickSwitcher } from './ProjectQuickSwitcher';
import { usePortfolioProjects, type PortfolioProject } from './boardDefaults.service';

type SortKey = 'priority' | 'deadline' | 'name';

const PRIORITY_META: Record<number, { label: string; badgeClass: string }> = {
  0: {
    label: 'P0',
    badgeClass: 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300',
  },
  1: {
    label: 'P1',
    badgeClass: 'border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300',
  },
  2: {
    label: 'P2',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  3: {
    label: 'P3',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  4: {
    label: 'P4',
    badgeClass: 'border-border bg-muted text-muted-foreground',
  },
};

type VirtualRow =
  | {
      kind: 'header';
      sectionKey: string;
      title: string;
      count: number;
      icon: 'pinned' | 'group' | 'ungrouped' | 'archived';
      projectIds: number[];
    }
  | {
      kind: 'project';
      sectionKey: string;
      project: PortfolioProject;
    };

function formatDeadline(isoDate: string | null): { label: string; overdue: boolean } | null {
  if (!isoDate) return null;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(parsed);
  due.setHours(0, 0, 0, 0);
  const overdue = due.getTime() < today.getTime();
  return {
    label: parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
    overdue,
  };
}

function compareProjects(a: PortfolioProject, b: PortfolioProject, sortBy: SortKey): number {
  if (sortBy === 'priority') {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.deadlineAt && b.deadlineAt) {
      const diff = Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt);
      if (diff !== 0) return diff;
    } else if (a.deadlineAt || b.deadlineAt) {
      return a.deadlineAt ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  }
  if (sortBy === 'deadline') {
    if (a.deadlineAt && b.deadlineAt) {
      const diff = Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt);
      if (diff !== 0) return diff;
    } else if (a.deadlineAt || b.deadlineAt) {
      return a.deadlineAt ? -1 : 1;
    }
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.name.localeCompare(b.name);
  }
  return a.name.localeCompare(b.name);
}

export default function PortfolioManagerPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const workspaceSlug = workspace?.slug ?? '';
  const canEditWorkspace = workspace?.role === 'owner' || workspace?.role === 'admin';

  const portfolio = usePortfolioProjects(workspaceId, workspaceSlug);
  const updateMetaMutation = useUpdateProjectMetaMutation(workspaceId);
  const bulkUpdateMutation = useBulkUpdateProjectMetaMutation(workspaceId);

  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortKey>('priority');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({
    archived: true,
  });
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Bulk action bar draft values
  const [bulkPriority, setBulkPriority] = useState<string>('');
  const [bulkDeadline, setBulkDeadline] = useState<string>('');
  const [bulkGroup, setBulkGroup] = useState<string>('');
  const [bulkTags, setBulkTags] = useState<string>('');

  // Default board view dialog state
  const [defaultsDialogOpen, setDefaultsDialogOpen] = useState(false);
  const [defaultsTarget, setDefaultsTarget] = useState<{
    projectId?: number;
    projectName?: string;
    initialScope?: 'workspace' | 'user' | 'project';
  }>({});

  const filteredProjects = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return portfolio.projects
      .filter((proj) => {
        if (groupFilter === '__ungrouped__' && proj.groupName) return false;
        if (
          groupFilter !== 'all' &&
          groupFilter !== '__ungrouped__' &&
          proj.groupName !== groupFilter
        ) {
          return false;
        }
        if (priorityFilter !== 'all' && proj.priority !== Number(priorityFilter)) return false;
        if (tagFilter !== 'all' && !proj.tags.some((tag) => tag === tagFilter)) return false;
        if (needle) {
          const haystack = [
            proj.name,
            proj.ref,
            proj.key,
            proj.teamName,
            proj.groupName ?? '',
            ...proj.tags,
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        return true;
      })
      .sort((a, b) => compareProjects(a, b, sortBy));
  }, [portfolio.projects, search, groupFilter, priorityFilter, tagFilter, sortBy]);

  const rows = useMemo<VirtualRow[]>(() => {
    const pinned: PortfolioProject[] = [];
    const grouped = new Map<string, PortfolioProject[]>();
    const ungrouped: PortfolioProject[] = [];
    const archived: PortfolioProject[] = [];

    for (const proj of filteredProjects) {
      if (proj.archivedAt) {
        archived.push(proj);
        continue;
      }
      if (proj.isPinned) {
        pinned.push(proj);
        continue;
      }
      if (proj.groupName) {
        const list = grouped.get(proj.groupName) ?? [];
        list.push(proj);
        grouped.set(proj.groupName, list);
      } else {
        ungrouped.push(proj);
      }
    }

    const sections: Array<{
      key: string;
      title: string;
      icon: 'pinned' | 'group' | 'ungrouped' | 'archived';
      items: PortfolioProject[];
    }> = [];

    if (pinned.length > 0) {
      sections.push({ key: 'pinned', title: 'Pinned', icon: 'pinned', items: pinned });
    }
    const sortedGroupNames = [...grouped.keys()].sort((a, b) => a.localeCompare(b));
    for (const name of sortedGroupNames) {
      sections.push({
        key: `group:${name}`,
        title: name,
        icon: 'group',
        items: grouped.get(name)!,
      });
    }
    if (ungrouped.length > 0) {
      sections.push({
        key: 'ungrouped',
        title: 'Ungrouped',
        icon: 'ungrouped',
        items: ungrouped,
      });
    }
    if (archived.length > 0) {
      sections.push({
        key: 'archived',
        title: 'Archived',
        icon: 'archived',
        items: archived,
      });
    }

    const flat: VirtualRow[] = [];
    for (const section of sections) {
      flat.push({
        kind: 'header',
        sectionKey: section.key,
        title: section.title,
        count: section.items.length,
        icon: section.icon,
        projectIds: section.items.map((p) => p.id),
      });
      if (!collapsedSections[section.key]) {
        for (const project of section.items) {
          flat.push({ kind: 'project', sectionKey: section.key, project });
        }
      }
    }
    return flat;
  }, [filteredProjects, collapsedSections]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index]?.kind === 'header' ? 40 : 60),
    overscan: 12,
  });

  const allSectionKeys = useMemo(
    () => rows.filter((row) => row.kind === 'header').map((row) => row.sectionKey),
    [rows],
  );

  const selectedArray = useMemo(() => [...selectedIds], [selectedIds]);
  const allFilteredSelected =
    filteredProjects.length > 0 && filteredProjects.every((proj) => selectedIds.has(proj.id));

  const toggleSelect = (projectId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const toggleSelectSection = (ids: number[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredProjects.map((p) => p.id)));
    }
  };

  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const key of allSectionKeys) next[key] = true;
    setCollapsedSections(next);
  };

  const expandAll = () => {
    setCollapsedSections({});
  };

  const runBulkPatch = async (patch: Omit<BulkProjectMetaPatch, 'projectIds'>, label: string) => {
    if (selectedArray.length === 0) return;
    try {
      await bulkUpdateMutation.mutateAsync({
        projectId: selectedArray[0]!,
        body: { projectIds: selectedArray, ...patch },
      });
      toast.success(`Updated ${label} for ${selectedArray.length} project(s)`);
      portfolio.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bulk update failed');
    }
  };

  const applyBulkFields = async () => {
    const patch: Omit<BulkProjectMetaPatch, 'projectIds'> = {};
    const changed: string[] = [];

    if (bulkPriority !== '') {
      patch.priority = Number(bulkPriority);
      changed.push(`priority P${bulkPriority}`);
    }
    if (bulkDeadline !== '') {
      patch.deadlineAt = bulkDeadline === '__clear__' ? null : bulkDeadline;
      changed.push(bulkDeadline === '__clear__' ? 'cleared deadline' : 'deadline');
    }
    if (bulkGroup.trim() !== '') {
      patch.groupName = bulkGroup.trim() === '-' ? null : bulkGroup.trim();
      changed.push('group');
    }
    if (bulkTags.trim() !== '') {
      patch.tags =
        bulkTags.trim() === '-'
          ? []
          : bulkTags
              .split(',')
              .map((tag) => tag.trim())
              .filter(Boolean);
      changed.push('tags');
    }

    if (changed.length === 0) {
      toast.error('Choose at least one field to apply');
      return;
    }

    await runBulkPatch(patch, changed.join(', '));
    setBulkPriority('');
    setBulkDeadline('');
    setBulkGroup('');
    setBulkTags('');
  };

  const handleTogglePin = async (project: PortfolioProject) => {
    try {
      await updateMetaMutation.mutateAsync({
        projectId: project.id,
        patch: { isPinned: !project.isPinned },
      });
      portfolio.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update pin status');
    }
  };

  const openWorkspaceDefaults = () => {
    setDefaultsTarget({ initialScope: 'user' });
    setDefaultsDialogOpen(true);
  };

  const openProjectDefaults = (project: PortfolioProject) => {
    setDefaultsTarget({
      projectId: project.id,
      projectName: project.name,
      initialScope: 'project',
    });
    setDefaultsDialogOpen(true);
  };

  const activeFilterCount =
    (groupFilter !== 'all' ? 1 : 0) +
    (priorityFilter !== 'all' ? 1 : 0) +
    (tagFilter !== 'all' ? 1 : 0) +
    (search.trim() ? 1 : 0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold tracking-tight">Portfolio Manager</h1>
            <Badge variant="secondary" className="text-xs">
              {filteredProjects.length}
              {filteredProjects.length !== portfolio.projects.length
                ? ` / ${portfolio.projects.length}`
                : ''}{' '}
              projects
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Organize large multi-project workspaces with folders, priorities, deadlines, bulk
            updates, and default board views.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ProjectQuickSwitcher triggerLabel="Quick jump" />
          <Button variant="outline" size="sm" onClick={openWorkspaceDefaults}>
            <SlidersHorizontalIcon className="mr-1.5 size-3.5" />
            Default board view
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => portfolio.refetch()}
            disabled={portfolio.isFetching}
          >
            <RefreshCwIcon className={cn('size-3.5', portfolio.isFetching && 'animate-spin')} />
          </Button>
        </div>
      </header>

      {/* Filter & sort bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/20 px-6 py-2.5">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Filter by name, key, team, group, tag…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 pl-8 text-xs"
          />
        </div>

        <select
          aria-label="Filter by group"
          value={groupFilter}
          onChange={(e) => setGroupFilter(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/50"
        >
          <option value="all">All groups</option>
          <option value="__ungrouped__">Ungrouped</option>
          {portfolio.groups.map((group) => (
            <option key={group} value={group}>
              {group}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by priority"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/50"
        >
          <option value="all">All priorities</option>
          {[0, 1, 2, 3, 4].map((p) => (
            <option key={p} value={String(p)}>
              P{p}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by tag"
          value={tagFilter}
          onChange={(e) => setTagFilter(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/50"
        >
          <option value="all">All tags</option>
          {portfolio.allTags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>

        <select
          aria-label="Sort projects"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortKey)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/50"
        >
          <option value="priority">Sort: Priority</option>
          <option value="deadline">Sort: Deadline</option>
          <option value="name">Sort: Name</option>
        </select>

        {activeFilterCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => {
              setSearch('');
              setGroupFilter('all');
              setPriorityFilter('all');
              setTagFilter('all');
            }}
          >
            <XIcon className="mr-1 size-3" />
            Clear ({activeFilterCount})
          </Button>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={expandAll}>
            Expand all
          </Button>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={collapseAll}>
            Collapse all
          </Button>
        </div>
      </div>

      {/* Column header row */}
      <div className="flex shrink-0 items-center gap-3 border-b bg-muted/10 px-6 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <Checkbox
          checked={allFilteredSelected}
          onCheckedChange={toggleSelectAllFiltered}
          aria-label="Select all filtered projects"
        />
        <span className="min-w-0 flex-1">Project</span>
        <span className="hidden w-16 text-center sm:block">Priority</span>
        <span className="hidden w-32 md:block">Deadline</span>
        <span className="hidden w-40 lg:block">Tags</span>
        <span className="w-44 text-right">Quick links</span>
      </div>

      {/* Virtualized body */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-24">
        {portfolio.isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <Skeleton key={idx} className="h-12 w-full" />
            ))}
          </div>
        ) : portfolio.isError ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <p>Failed to load workspace projects.</p>
            <Button variant="outline" size="sm" onClick={() => portfolio.refetch()}>
              Retry
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <p>No projects match the current filters.</p>
          </div>
        ) : (
          <div
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const row = rows[virtualItem.index]!;
              return (
                <div
                  key={
                    row.kind === 'header'
                      ? `header:${row.sectionKey}`
                      : `project:${row.sectionKey}:${row.project.id}`
                  }
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualItem.size}px`,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {row.kind === 'header' ? (
                    <div className="flex h-full items-center gap-2 px-4 pt-2">
                      <Checkbox
                        checked={
                          row.projectIds.length > 0 &&
                          row.projectIds.every((id) => selectedIds.has(id))
                        }
                        onCheckedChange={() => toggleSelectSection(row.projectIds)}
                        aria-label={`Select all projects in ${row.title}`}
                      />
                      <button
                        type="button"
                        onClick={() => toggleSection(row.sectionKey)}
                        className="flex items-center gap-1.5 text-xs font-semibold text-foreground hover:text-primary"
                      >
                        {collapsedSections[row.sectionKey] ? (
                          <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                        ) : (
                          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                        )}
                        {row.icon === 'pinned' && <PinIcon className="size-3.5 text-amber-500" />}
                        {row.icon === 'group' && (
                          <FolderIcon className="size-3.5 text-muted-foreground" />
                        )}
                        {row.icon === 'archived' && (
                          <ArchiveIcon className="size-3.5 text-muted-foreground" />
                        )}
                        <span>{row.title}</span>
                        <Badge variant="outline" className="ml-1 px-1.5 py-0 text-[10px]">
                          {row.count}
                        </Badge>
                      </button>
                    </div>
                  ) : (
                    <PortfolioProjectRow
                      project={row.project}
                      workspaceSlug={workspaceSlug}
                      selected={selectedIds.has(row.project.id)}
                      onToggleSelect={() => toggleSelect(row.project.id)}
                      onTogglePin={() => handleTogglePin(row.project)}
                      onOpenDefaults={() => openProjectDefaults(row.project)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating bulk-action bar */}
      {selectedArray.length > 0 && (
        <div className="fixed right-6 bottom-5 left-6 z-40 mx-auto flex max-w-5xl flex-wrap items-center gap-2 rounded-lg border bg-card/95 p-3 shadow-xl backdrop-blur supports-[backdrop-filter]:bg-card/85">
          <div className="flex items-center gap-2 pr-2">
            <Badge>{selectedArray.length} selected</Badge>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedIds(new Set())}
            >
              Clear
            </Button>
          </div>

          <select
            aria-label="Bulk priority"
            value={bulkPriority}
            onChange={(e) => setBulkPriority(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="">Priority…</option>
            {[0, 1, 2, 3, 4].map((p) => (
              <option key={p} value={String(p)}>
                P{p}
              </option>
            ))}
          </select>

          <Input
            type="date"
            aria-label="Bulk deadline"
            value={bulkDeadline === '__clear__' ? '' : bulkDeadline}
            onChange={(e) => setBulkDeadline(e.target.value)}
            className="h-8 w-36 text-xs"
          />

          <Input
            list="portfolio-group-suggestions"
            placeholder="Group (- to clear)"
            value={bulkGroup}
            onChange={(e) => setBulkGroup(e.target.value)}
            className="h-8 w-36 text-xs"
          />
          <datalist id="portfolio-group-suggestions">
            {portfolio.groups.map((group) => (
              <option key={group} value={group} />
            ))}
          </datalist>

          <Input
            placeholder="Tags a,b (- to clear)"
            value={bulkTags}
            onChange={(e) => setBulkTags(e.target.value)}
            className="h-8 w-40 text-xs"
          />

          <Button
            size="sm"
            className="h-8 text-xs"
            disabled={bulkUpdateMutation.isPending}
            onClick={applyBulkFields}
          >
            {bulkUpdateMutation.isPending && (
              <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
            )}
            Apply
          </Button>

          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={bulkUpdateMutation.isPending}
              onClick={() => runBulkPatch({ isPinned: true }, 'pinned')}
            >
              <PinIcon className="mr-1 size-3" />
              Pin
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              disabled={bulkUpdateMutation.isPending}
              onClick={() => runBulkPatch({ isPinned: false }, 'unpinned')}
            >
              <PinOffIcon className="mr-1 size-3" />
              Unpin
            </Button>
          </div>
        </div>
      )}

      <DefaultBoardViewDialog
        open={defaultsDialogOpen}
        onOpenChange={setDefaultsDialogOpen}
        workspaceId={workspaceId}
        projectId={defaultsTarget.projectId}
        projectName={defaultsTarget.projectName}
        initialScope={defaultsTarget.initialScope}
        canEditWorkspace={canEditWorkspace}
      />
    </div>
  );
}

function PortfolioProjectRow({
  project,
  workspaceSlug,
  selected,
  onToggleSelect,
  onTogglePin,
  onOpenDefaults,
}: {
  project: PortfolioProject;
  workspaceSlug: string;
  selected: boolean;
  onToggleSelect: () => void;
  onTogglePin: () => void;
  onOpenDefaults: () => void;
}) {
  const priorityMeta = PRIORITY_META[project.priority] ?? PRIORITY_META[2]!;
  const deadline = formatDeadline(project.deadlineAt);
  const ws = workspaceSlug || project.workspaceSlug;

  return (
    <div
      className={cn(
        'mx-2 flex h-[54px] items-center gap-3 rounded-md border px-3 transition-colors',
        selected
          ? 'border-primary/50 bg-primary/5'
          : 'border-transparent bg-card/60 hover:border-border hover:bg-muted/40',
      )}
    >
      <Checkbox
        checked={selected}
        onCheckedChange={onToggleSelect}
        aria-label={`Select ${project.name}`}
      />

      <button
        type="button"
        onClick={onTogglePin}
        title={project.isPinned ? 'Unpin project' : 'Pin project'}
        className={cn(
          'shrink-0 rounded p-1 transition-colors',
          project.isPinned
            ? 'text-amber-500 hover:bg-amber-500/10'
            : 'text-muted-foreground/50 hover:bg-muted hover:text-foreground',
        )}
      >
        <PinIcon className="size-3.5" />
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Link
            href={projectPath(ws, project.ref)}
            className="truncate text-sm font-medium text-foreground hover:text-primary hover:underline"
          >
            {project.name}
          </Link>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {project.ref}
          </span>
          {project.openPrCount > 0 && (
            <Badge variant="outline" className="hidden px-1.5 py-0 text-[10px] sm:inline-flex">
              {project.openPrCount} PR{project.openPrCount === 1 ? '' : 's'}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">{project.teamName}</span>
          {project.groupName && (
            <span className="hidden items-center gap-1 sm:inline-flex">
              <FolderIcon className="size-2.5" />
              {project.groupName}
            </span>
          )}
          {project.commits7dCount > 0 && (
            <span className="hidden md:inline">{project.commits7dCount} commits (7d)</span>
          )}
        </div>
      </div>

      <div className="hidden w-16 justify-center sm:flex">
        <Badge variant="outline" className={cn('text-[11px] font-semibold', priorityMeta.badgeClass)}>
          {priorityMeta.label}
        </Badge>
      </div>

      <div className="hidden w-32 items-center gap-1 text-xs md:flex">
        {deadline ? (
          <span
            className={cn(
              'inline-flex items-center gap-1 truncate',
              deadline.overdue ? 'font-medium text-destructive' : 'text-muted-foreground',
            )}
          >
            <CalendarIcon className="size-3 shrink-0" />
            {deadline.label}
          </span>
        ) : (
          <span className="text-muted-foreground/40">—</span>
        )}
      </div>

      <div className="hidden w-40 items-center gap-1 overflow-hidden lg:flex">
        {project.tags.length > 0 ? (
          project.tags.slice(0, 2).map((tag) => (
            <Badge key={tag} variant="secondary" className="max-w-[74px] truncate px-1.5 py-0 text-[10px]">
              <TagIcon className="mr-0.5 size-2.5 shrink-0" />
              {tag}
            </Badge>
          ))
        ) : (
          <span className="text-xs text-muted-foreground/40">—</span>
        )}
        {project.tags.length > 2 && (
          <span className="text-[10px] text-muted-foreground">+{project.tags.length - 2}</span>
        )}
      </div>

      <div className="flex w-44 shrink-0 items-center justify-end gap-0.5">
        <Link
          href={projectPath(ws, project.ref)}
          title="Board"
          className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <LayoutGridIcon className="size-3.5" />
        </Link>
        <Link
          href={`${homeSectionPath(ws, 'pull-requests')}?project=${encodeURIComponent(project.ref)}`}
          title="Pull Requests"
          className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <GitPullRequestIcon className="size-3.5" />
        </Link>
        <Link
          href={`${homeSectionPath(ws, 'actions')}?project=${encodeURIComponent(project.ref)}`}
          title="CI Actions"
          className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <PlayCircleIcon className="size-3.5" />
        </Link>
        <Link
          href={documentsPath(ws, project.ref)}
          title="Docs"
          className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <BookOpenIcon className="size-3.5" />
        </Link>
        <button
          type="button"
          onClick={onOpenDefaults}
          title="Project default board view"
          className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <SlidersHorizontalIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
