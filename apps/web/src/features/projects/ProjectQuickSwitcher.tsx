'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ActivityIcon,
  BookOpenIcon,
  FolderIcon,
  GitPullRequestIcon,
  LayoutGridIcon,
  PinIcon,
  PlayCircleIcon,
  SearchIcon,
} from 'lucide-react';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { documentsPath, homeSectionPath, projectPath } from '@/utils/paths';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { cn } from '@/lib/utils';
import { usePortfolioProjects, type PortfolioProject } from './boardDefaults.service';

export type ProjectJumpTab = 'board' | 'prs' | 'actions' | 'docs' | 'summary';

const JUMP_TABS: {
  id: ProjectJumpTab;
  label: string;
  suffixes: string[];
  icon: typeof LayoutGridIcon;
}[] = [
  { id: 'board', label: 'Board', suffixes: ['board', 'b'], icon: LayoutGridIcon },
  { id: 'prs', label: 'PRs', suffixes: ['prs', 'pr', 'pulls'], icon: GitPullRequestIcon },
  { id: 'actions', label: 'Actions', suffixes: ['actions', 'ci', 'a'], icon: PlayCircleIcon },
  { id: 'docs', label: 'Docs', suffixes: ['docs', 'doc', 'd'], icon: BookOpenIcon },
  { id: 'summary', label: 'Summary', suffixes: ['summary', 'sum', 's'], icon: ActivityIcon },
];

export interface ProjectQuickSwitcherProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
  triggerLabel?: string;
  enableShortcut?: boolean;
  className?: string;
}

function projectJumpUrl(ws: string, ref: string, tab: ProjectJumpTab): string {
  switch (tab) {
    case 'prs':
      return `${homeSectionPath(ws, 'pull-requests')}?project=${encodeURIComponent(ref)}`;
    case 'actions':
      return `${homeSectionPath(ws, 'actions')}?project=${encodeURIComponent(ref)}`;
    case 'docs':
      return documentsPath(ws, ref);
    case 'summary':
      return `${homeSectionPath(ws, 'dev-intel')}?project=${encodeURIComponent(ref)}`;
    default:
      return projectPath(ws, ref);
  }
}

function parseQueryAndTab(raw: string): { text: string; tab: ProjectJumpTab } {
  const match = /^(.*?)\s*[/#>]\s*([a-z]+)\s*$/i.exec(raw);
  if (match) {
    const token = match[2]!.toLowerCase();
    const matched = JUMP_TABS.find(
      (entry) => entry.id === token || entry.suffixes.includes(token),
    );
    if (matched) {
      return { text: match[1]!.trim(), tab: matched.id };
    }
  }
  return { text: raw.trim(), tab: 'board' };
}

function fuzzyScore(project: PortfolioProject, needle: string): number {
  if (!needle) return project.isPinned ? 1000 : 100;
  const q = needle.toLowerCase();
  const fields = [project.name, project.ref, project.key, project.groupName ?? '', project.teamName];

  let best = 0;
  for (let fi = 0; fi < fields.length; fi++) {
    const target = fields[fi]!.toLowerCase();
    if (!target) continue;
    const weight = fi === 0 ? 1.5 : fi === 1 || fi === 2 ? 1.3 : 1.0;

    if (target === q) {
      best = Math.max(best, 500 * weight);
      continue;
    }
    if (target.startsWith(q)) {
      best = Math.max(best, 300 * weight);
      continue;
    }
    const idx = target.indexOf(q);
    if (idx !== -1) {
      best = Math.max(best, (200 - Math.min(idx, 50)) * weight);
      continue;
    }
    // Subsequence fuzzy match
    let qi = 0;
    let streak = 0;
    let score = 0;
    for (let ti = 0; ti < target.length && qi < q.length; ti++) {
      if (target[ti] === q[qi]) {
        streak += 1;
        score += 10 + streak * 4;
        qi += 1;
      } else {
        streak = 0;
      }
    }
    if (qi === q.length) {
      best = Math.max(best, score * weight);
    }
  }

  return best > 0 && project.isPinned ? best + 25 : best;
}

export function ProjectQuickSwitcher({
  open: controlledOpen,
  onOpenChange,
  showTrigger = true,
  triggerLabel = 'Switch project',
  enableShortcut = true,
  className,
}: ProjectQuickSwitcherProps) {
  const router = useRouter();
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const workspaceSlug = workspace?.slug ?? '';

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  const [query, setQuery] = useState('');
  const portfolio = usePortfolioProjects(workspaceId, workspaceSlug);

  useEffect(() => {
    if (!enableShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setOpen(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableShortcut, open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const { text: searchText, tab: activeTab } = useMemo(() => parseQueryAndTab(query), [query]);

  const groupedResults = useMemo(() => {
    const scored = portfolio.projects
      .filter((proj) => !proj.archivedAt)
      .map((project) => ({ project, score: fuzzyScore(project, searchText) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.project.name.localeCompare(b.project.name);
      });

    const pinned: PortfolioProject[] = [];
    const groups = new Map<string, PortfolioProject[]>();
    const ungrouped: PortfolioProject[] = [];

    for (const { project } of scored) {
      if (project.isPinned) {
        pinned.push(project);
      } else if (project.groupName) {
        const list = groups.get(project.groupName) ?? [];
        list.push(project);
        groups.set(project.groupName, list);
      } else {
        ungrouped.push(project);
      }
    }

    const out: { heading: string; isPinned?: boolean; items: PortfolioProject[] }[] = [];
    if (pinned.length > 0) {
      out.push({ heading: 'Pinned', isPinned: true, items: pinned });
    }
    for (const name of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
      out.push({ heading: name, items: groups.get(name)! });
    }
    if (ungrouped.length > 0) {
      out.push({ heading: 'Projects', items: ungrouped });
    }
    return out;
  }, [portfolio.projects, searchText]);

  const jumpTo = (project: PortfolioProject, tab: ProjectJumpTab = activeTab) => {
    const ws = workspaceSlug || project.workspaceSlug;
    setOpen(false);
    router.push(projectJumpUrl(ws, project.ref, tab));
  };

  return (
    <>
      {showTrigger && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setOpen(true)}
          className={cn('gap-2 text-xs text-muted-foreground', className)}
        >
          <SearchIcon className="size-3.5" />
          <span>{triggerLabel}</span>
          <kbd className="hidden rounded border bg-muted px-1 py-0.5 font-mono text-[10px] sm:inline">
            ⌘⇧P
          </kbd>
        </Button>
      )}

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Switch project"
        description="Fuzzy-search projects and jump straight to Board, PRs, Actions, Docs, or Summary."
        shouldFilter={false}
        className="sm:max-w-xl"
      >
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="Search projects… (add /prs, /actions, /docs, /summary)"
        />
        {activeTab !== 'board' && (
          <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>Enter jumps to:</span>
            <Badge variant="default" className="px-1.5 py-0 text-[10px]">
              {JUMP_TABS.find((t) => t.id === activeTab)?.label}
            </Badge>
          </div>
        )}
        <CommandList className="max-h-[420px]">
          <CommandEmpty>No matching projects found.</CommandEmpty>
          {groupedResults.map((group) => (
            <CommandGroup
              key={group.heading}
              heading={group.heading}
            >
              {group.items.map((project) => (
                <CommandItem
                  key={project.id}
                  value={`${project.id}-${project.ref}-${project.name}`}
                  onSelect={() => jumpTo(project, activeTab)}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {project.isPinned ? (
                      <PinIcon className="size-3.5 shrink-0 text-amber-500" />
                    ) : (
                      <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{project.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                          {project.ref}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {JUMP_TABS.map((tab) => {
                      const Icon = tab.icon;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            jumpTo(project, tab.id);
                          }}
                          title={`${tab.label} (${project.name})`}
                          className={cn(
                            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                            activeTab === tab.id
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                          )}
                        >
                          <Icon className="size-2.5" />
                          <span className="hidden sm:inline">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
        <div className="flex items-center justify-between border-t bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>Tip: type &ldquo;api /prs&rdquo; or &ldquo;web /docs&rdquo; to jump straight to a tab</span>
          <span>⌘⇧P</span>
        </div>
      </CommandDialog>
    </>
  );
}
