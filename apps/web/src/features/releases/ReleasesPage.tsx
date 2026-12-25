'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  EyeIcon,
  GitBranchIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  RocketIcon,
  SparklesIcon,
  TagIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  bumpTagVersion,
  useDraftReleaseNotesMutation,
  usePublishReleaseMutation,
  useReleasesOverviewQuery,
  useRepositoryReleaseDetailQuery,
  type ProviderRelease,
  type SemverBump,
  type WorkspaceReleaseOverviewItem,
} from './releases.service';

const BUMP_OPTIONS: { key: SemverBump; label: string }[] = [
  { key: 'patch', label: 'Patch' },
  { key: 'minor', label: 'Minor' },
  { key: 'major', label: 'Major' },
];

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return '—';
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function MarkdownPreview({ source }: { source: string }) {
  const lines = source.split('\n');
  return (
    <div className="min-h-[260px] space-y-1.5 rounded-md border bg-muted/20 p-4 text-sm leading-relaxed">
      {lines.length === 0 || !source.trim() ? (
        <p className="text-muted-foreground italic">No release notes yet.</p>
      ) : (
        lines.map((line, index) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={index} className="h-2" />;
          if (trimmed.startsWith('### ')) {
            return (
              <h3 key={index} className="pt-2 text-sm font-semibold">
                {trimmed.slice(4)}
              </h3>
            );
          }
          if (trimmed.startsWith('## ')) {
            return (
              <h2 key={index} className="border-b pb-1 pt-3 text-base font-semibold">
                {trimmed.slice(3)}
              </h2>
            );
          }
          if (trimmed.startsWith('# ')) {
            return (
              <h1 key={index} className="pb-1 text-lg font-bold">
                {trimmed.slice(2)}
              </h1>
            );
          }
          if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
            return (
              <div key={index} className="flex gap-2 pl-2">
                <span className="text-muted-foreground">•</span>
                <span className="break-words">{trimmed.slice(2)}</span>
              </div>
            );
          }
          return (
            <p key={index} className="text-foreground/90">
              {trimmed}
            </p>
          );
        })
      )}
    </div>
  );
}

function ReleaseTimelineItem({ release }: { release: ProviderRelease }) {
  return (
    <div className="relative flex flex-col gap-2 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <TagIcon className="size-4 text-primary" />
          <span className="font-mono text-sm font-semibold">{release.tagName}</span>
          {release.name !== release.tagName && (
            <span className="text-sm text-muted-foreground">{release.name}</span>
          )}
          {release.draft && <Badge variant="secondary">Draft</Badge>}
          {release.prerelease && <Badge variant="outline">Pre-release</Badge>}
        </div>
        <a
          href={release.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          View on provider
          <ExternalLinkIcon className="size-3" />
        </a>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>{formatDate(release.publishedAt ?? release.createdAt)}</span>
        {release.author && <span>by {release.author.login}</span>}
        {release.targetCommitish && (
          <span className="inline-flex items-center gap-1 font-mono">
            <GitBranchIcon className="size-3" />
            {release.targetCommitish}
          </span>
        )}
      </div>

      {release.body.trim() && (
        <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-sans text-xs text-foreground/90">
          {release.body}
        </pre>
      )}
    </div>
  );
}

function RepoOverviewCard({
  item,
  selected,
  onSelect,
}: {
  item: WorkspaceReleaseOverviewItem;
  selected: boolean;
  onSelect: () => void;
}) {
  const unreleasedTotal = item.unreleasedCommitCount + item.unreleasedClosedIssueCount;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col gap-2 rounded-lg border p-3.5 text-left transition-colors',
        selected
          ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
          : 'border-border bg-card hover:bg-muted/40',
        item.readyToRelease && !selected && 'border-emerald-500/40',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{item.repositoryFullName}</div>
          <div className="text-xs text-muted-foreground">
            {item.projectName} · {item.provider}
          </div>
        </div>
        {item.readyToRelease && (
          <Badge className="shrink-0 border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
            Ready to Release
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="outline" className="font-mono">
          {item.latestRelease?.tagName ?? 'No releases'}
        </Badge>
        {unreleasedTotal > 0 && (
          <Badge variant="secondary">
            {item.unreleasedCommitCount} commits · {item.unreleasedClosedIssueCount} issues
          </Badge>
        )}
      </div>

      {item.error && (
        <div className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertTriangleIcon className="size-3.5 shrink-0" />
          <span className="truncate">{item.error}</span>
        </div>
      )}
    </button>
  );
}

export default function ReleasesPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;

  const overviewQuery = useReleasesOverviewQuery(workspaceId);
  const repos = overviewQuery.data?.repositories ?? [];

  const [selectedRepoId, setSelectedRepoId] = useState<number | null>(null);

  useEffect(() => {
    if (repos.length === 0) return;
    if (selectedRepoId == null || !repos.some((r) => r.repositoryId === selectedRepoId)) {
      const firstReady = repos.find((r) => r.readyToRelease && !r.error);
      setSelectedRepoId((firstReady ?? repos[0]!).repositoryId);
    }
  }, [repos, selectedRepoId]);

  const detailQuery = useRepositoryReleaseDetailQuery(workspaceId, selectedRepoId);
  const draftMutation = useDraftReleaseNotesMutation(workspaceId, selectedRepoId);
  const publishMutation = usePublishReleaseMutation(workspaceId, selectedRepoId);

  const [tagName, setTagName] = useState('');
  const [releaseTitle, setReleaseTitle] = useState('');
  const [targetBranch, setTargetBranch] = useState('main');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(false);
  const [prerelease, setPrerelease] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);

  const detail = detailQuery.data;

  useEffect(() => {
    if (!detail) return;
    setTagName(detail.suggestedNextTag);
    setReleaseTitle(detail.suggestedNextTag);
    setTargetBranch(detail.repository.defaultBranch || 'main');
    setBody(detail.draftNotes);
    setDraft(false);
    setPrerelease(false);
    setPreviewMode(false);
  }, [detail?.repository.repositoryId, detail?.suggestedNextTag, detail?.draftNotes]);

  const handleBump = (bump: SemverBump) => {
    const baseTag = detail?.latestRelease?.tagName ?? null;
    const next = bumpTagVersion(baseTag, bump);
    setTagName(next);
    setReleaseTitle(next);
  };

  const handleAutoGenerate = () => {
    draftMutation.mutate(
      { tagName: tagName.trim() || undefined, targetBranch: targetBranch.trim() || undefined },
      {
        onSuccess: (result) => {
          setBody(result.markdown);
          if (!tagName.trim()) {
            setTagName(result.tagName);
            setReleaseTitle(result.tagName);
          }
          toast.success('Changelog generated');
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : 'Failed to generate changelog');
        },
      },
    );
  };

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTag = tagName.trim();
    if (!trimmedTag) {
      toast.error('Enter a release tag name (e.g. v1.0.0)');
      return;
    }
    publishMutation.mutate(
      {
        tagName: trimmedTag,
        name: releaseTitle.trim() || trimmedTag,
        body,
        targetCommitish: targetBranch.trim() || undefined,
        draft,
        prerelease,
      },
      {
        onSuccess: (created) => {
          toast.success(`Published release ${created.tagName}`);
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : 'Failed to publish release');
        },
      },
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <RocketIcon className="size-6 text-primary" />
            Releases
          </h1>
          <p className="text-sm text-muted-foreground">
            Track unreleased changes, generate changelogs, and publish tags to GitHub or Forgejo.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void overviewQuery.refetch();
            if (selectedRepoId != null) void detailQuery.refetch();
          }}
          disabled={overviewQuery.isFetching || detailQuery.isFetching}
        >
          <RefreshCwIcon
            className={cn(
              'mr-1.5 size-4',
              (overviewQuery.isFetching || detailQuery.isFetching) && 'animate-spin',
            )}
          />
          Refresh
        </Button>
      </div>

      {overviewQuery.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : repos.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No connected repositories</CardTitle>
            <CardDescription>
              Connect a GitHub, Gitea, or Forgejo repository to a project in this workspace to
              manage releases and publish tags.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {repos.map((item) => (
              <RepoOverviewCard
                key={item.repositoryId}
                item={item}
                selected={item.repositoryId === selectedRepoId}
                onSelect={() => setSelectedRepoId(item.repositoryId)}
              />
            ))}
          </div>

          {detailQuery.isLoading ? (
            <div className="grid gap-6 lg:grid-cols-5">
              <Skeleton className="h-[480px] lg:col-span-3" />
              <Skeleton className="h-[480px] lg:col-span-2" />
            </div>
          ) : detailQuery.isError ? (
            <Card className="border-destructive/40">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base text-destructive">
                  <AlertTriangleIcon className="size-4" />
                  Could not load repository releases
                </CardTitle>
                <CardDescription>
                  {detailQuery.error instanceof Error
                    ? detailQuery.error.message
                    : 'An unexpected error occurred.'}
                </CardDescription>
              </CardHeader>
            </Card>
          ) : detail ? (
            <div className="grid gap-6 lg:grid-cols-5">
              <Card className="lg:col-span-3">
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-lg">Compose Release</CardTitle>
                      <CardDescription>
                        {detail.repository.repositoryFullName} · {detail.aheadBy} unreleased commits
                        · {detail.closedIssues.length} closed issues
                      </CardDescription>
                    </div>
                    <Badge variant="outline" className="font-mono">
                      Latest: {detail.latestRelease?.tagName ?? 'none'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handlePublish} className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="release-tag">Tag version</Label>
                        <Input
                          id="release-tag"
                          value={tagName}
                          onChange={(e) => setTagName(e.target.value)}
                          placeholder="v1.0.0"
                          className="font-mono"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {BUMP_OPTIONS.map((option) => (
                            <Button
                              key={option.key}
                              type="button"
                              variant={detail.suggestedBump === option.key ? 'default' : 'outline'}
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => handleBump(option.key)}
                            >
                              {option.label}
                            </Button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="release-branch">Target branch</Label>
                        <Input
                          id="release-branch"
                          value={targetBranch}
                          onChange={(e) => setTargetBranch(e.target.value)}
                          placeholder="main"
                          className="font-mono"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="release-title">Release title</Label>
                      <Input
                        id="release-title"
                        value={releaseTitle}
                        onChange={(e) => setReleaseTitle(e.target.value)}
                        placeholder="v1.0.0"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Label htmlFor="release-notes">Release notes (Markdown)</Label>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={handleAutoGenerate}
                            disabled={draftMutation.isPending}
                          >
                            {draftMutation.isPending ? (
                              <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
                            ) : (
                              <SparklesIcon className="mr-1.5 size-3.5" />
                            )}
                            Auto-Generate Changelog
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => setPreviewMode((prev) => !prev)}
                          >
                            {previewMode ? (
                              <>
                                <PencilIcon className="mr-1.5 size-3.5" />
                                Edit
                              </>
                            ) : (
                              <>
                                <EyeIcon className="mr-1.5 size-3.5" />
                                Preview
                              </>
                            )}
                          </Button>
                        </div>
                      </div>

                      {previewMode ? (
                        <MarkdownPreview source={body} />
                      ) : (
                        <Textarea
                          id="release-notes"
                          value={body}
                          onChange={(e) => setBody(e.target.value)}
                          rows={12}
                          className="font-mono text-xs leading-relaxed"
                          placeholder="## Features..."
                        />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-4">
                      <div className="flex flex-wrap items-center gap-6">
                        <label className="flex cursor-pointer items-center gap-2 text-sm">
                          <Switch checked={draft} onCheckedChange={setDraft} />
                          Draft
                        </label>
                        <label className="flex cursor-pointer items-center gap-2 text-sm">
                          <Switch checked={prerelease} onCheckedChange={setPrerelease} />
                          Prerelease
                        </label>
                      </div>
                      <Button type="submit" disabled={publishMutation.isPending}>
                        {publishMutation.isPending ? (
                          <Loader2Icon className="mr-1.5 size-4 animate-spin" />
                        ) : (
                          <RocketIcon className="mr-1.5 size-4" />
                        )}
                        Publish Release
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              <div className="flex flex-col gap-4 lg:col-span-2">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">Release History</CardTitle>
                    <CardDescription>
                      {detail.releases.length === 0
                        ? 'No releases published yet.'
                        : `${detail.releases.length} published or draft releases`}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {detail.releases.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        Publish your first tag using the composer on the left.
                      </p>
                    ) : (
                      detail.releases.map((release) => (
                        <ReleaseTimelineItem key={release.id} release={release} />
                      ))
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
