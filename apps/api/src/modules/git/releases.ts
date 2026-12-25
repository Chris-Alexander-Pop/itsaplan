import {
  db,
  gitManagedRepository,
  gitProviderConnection,
  issue,
  issueDevelopmentLink,
  project,
  projectColumn,
  team,
} from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { decryptSecret } from '@repo/crypto';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { assertPermission, readableProjectIds, type AuthUser } from '#shared/access';
import { HttpError } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { projectRef } from '#modules/teams/ref';
import { recordAuditEvent } from '#modules/audit-log/service';
import type { GitProvider, ProviderConnectionInput } from './connections-provider';
import {
  assertSupportedReleasesProvider,
  createProviderRelease,
  fetchCompareCommits,
  fetchDefaultBranch,
  fetchReleases,
  isSupportedReleasesProvider,
  type ProviderCommitSummary,
  type ProviderRelease,
} from './releases-provider';

export type SemverBump = 'patch' | 'minor' | 'major';

export interface ParsedSemver {
  prefix: string;
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export interface ReleaseCommitItem {
  sha: string;
  message: string;
  author?: string;
  date?: string;
}

export interface ReleaseIssueItem {
  id?: number;
  identifier: string;
  title: string;
  type?: string | null;
  beadId?: string | null;
  projectRef?: string;
  sequenceNumber?: number;
  updatedAt?: string;
}

export interface ReleasePrItem {
  number: number;
  title: string;
  url?: string | null;
}

export interface GenerateReleaseNotesInput {
  tagName: string;
  previousTag?: string | null;
  commits: ReleaseCommitItem[];
  closedIssues?: ReleaseIssueItem[];
  mergedPrs?: ReleasePrItem[];
}

export interface WorkspaceReleaseOverviewItem {
  repositoryId: number;
  repositoryFullName: string;
  webUrl: string;
  provider: GitProvider;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  defaultBranch: string;
  latestRelease: ProviderRelease | null;
  unreleasedCommitCount: number;
  unreleasedClosedIssueCount: number;
  suggestedNextTag: string;
  suggestedBump: SemverBump;
  readyToRelease: boolean;
  error: string | null;
}

export interface WorkspaceReleasesOverviewResult {
  repositories: WorkspaceReleaseOverviewItem[];
  fetchedAt: string;
}

export interface RepositoryReleaseDetailResult {
  repository: {
    repositoryId: number;
    repositoryFullName: string;
    webUrl: string;
    provider: GitProvider;
    projectId: number;
    projectKey: string;
    projectRef: string;
    projectName: string;
    defaultBranch: string;
  };
  releases: ProviderRelease[];
  latestRelease: ProviderRelease | null;
  unreleasedCommits: ProviderCommitSummary[];
  aheadBy: number;
  closedIssues: ReleaseIssueItem[];
  mergedPrs: ReleasePrItem[];
  suggestedNextTag: string;
  suggestedBump: SemverBump;
  draftNotes: string;
  fetchedAt: string;
}

export interface DraftReleaseNotesInput {
  tagName?: string;
  targetBranch?: string;
}

export interface PublishReleaseInput {
  tagName: string;
  name: string;
  body: string;
  targetCommitish?: string;
  draft?: boolean;
  prerelease?: boolean;
}

interface ManagedRepoRow {
  repositoryId: number;
  projectId: number;
  projectKey: string;
  projectName: string;
  teamId: number;
  teamSlug: string | null;
  provider: GitProvider;
  baseUrl: string;
  workspace: string | null;
  ciphertext: string;
  iv: string;
  authTag: string;
  fullName: string;
  webUrl: string;
}

const SEMVER_RE = /^(v?)(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const BREAKING_HEADER_RE = /^[a-zA-Z]+(?:\([^)]+\))?!:/;
const BREAKING_BODY_RE = /BREAKING[\s-]CHANGE/i;
const FEAT_COMMIT_RE = /^(?:feat|feature)(?:\([^)]+\))?:/i;
const FIX_COMMIT_RE = /^(?:fix|bugfix|hotfix|perf)(?:\([^)]+\))?:/i;
const CHORE_COMMIT_RE = /^(?:chore|docs|style|refactor|test|tests|build|ci|revert)(?:\([^)]+\))?:/i;
const PR_NUMBER_RE = /\(#(\d+)\)|\bPR\s*#?(\d+)\b/i;

export function parseSemver(tag: string | null | undefined): ParsedSemver | null {
  if (!tag) return null;
  const match = SEMVER_RE.exec(tag.trim());
  if (!match) return null;
  return {
    prefix: match[1] ?? '',
    major: Number(match[2]),
    minor: Number(match[3]),
    patch: Number(match[4]),
    prerelease: match[5] ?? null,
  };
}

export function formatSemver(parsed: ParsedSemver): string {
  const base = `${parsed.prefix}${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease ? `${base}-${parsed.prerelease}` : base;
}

export function bumpSemver(tag: string | null | undefined, bump: SemverBump): string {
  const parsed = parseSemver(tag);
  if (!parsed) return 'v0.1.0';
  if (bump === 'major') {
    return `${parsed.prefix}${parsed.major + 1}.0.0`;
  }
  if (bump === 'minor') {
    return `${parsed.prefix}${parsed.major}.${parsed.minor + 1}.0`;
  }
  return `${parsed.prefix}${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

function isBreakingCommit(message: string): boolean {
  return BREAKING_HEADER_RE.test(message.trim()) || BREAKING_BODY_RE.test(message);
}

function isFeatureCommit(message: string): boolean {
  return FEAT_COMMIT_RE.test(message.trim());
}

function isFixCommit(message: string): boolean {
  return FIX_COMMIT_RE.test(message.trim());
}

function isChoreCommit(message: string): boolean {
  return CHORE_COMMIT_RE.test(message.trim());
}

export function detectBumpKind(
  commits: Pick<ReleaseCommitItem, 'message'>[],
  issues: Pick<ReleaseIssueItem, 'title' | 'type'>[] = [],
): SemverBump {
  const hasBreakingCommit = commits.some((c) => isBreakingCommit(c.message));
  const hasBreakingIssue = issues.some((i) => BREAKING_BODY_RE.test(i.title));
  if (hasBreakingCommit || hasBreakingIssue) return 'major';

  const hasFeatureCommit = commits.some((c) => isFeatureCommit(c.message));
  const hasFeatureIssue = issues.some((i) => {
    const type = i.type?.toLowerCase() ?? '';
    return type === 'feature' || type === 'enhancement' || FEAT_COMMIT_RE.test(i.title);
  });
  if (hasFeatureCommit || hasFeatureIssue) return 'minor';

  return 'patch';
}

export function suggestNextSemver(
  latestTag: string | null | undefined,
  commits: Pick<ReleaseCommitItem, 'message'>[] = [],
  issues: Pick<ReleaseIssueItem, 'title' | 'type'>[] = [],
): string {
  const parsed = parseSemver(latestTag);
  if (!parsed) return 'v0.1.0';
  const bump = detectBumpKind(commits, issues);
  return bumpSemver(latestTag, bump);
}

function formatIssueRef(item: ReleaseIssueItem): string {
  const refs = [item.identifier];
  if (item.beadId && item.beadId !== item.identifier) refs.push(item.beadId);
  return `(${refs.join(', ')})`;
}

function formatCommitBullet(commit: ReleaseCommitItem): string {
  const shortSha = commit.sha.slice(0, 7);
  const title = commit.message.trim().replace(/\s+/g, ' ');
  const prMatch = PR_NUMBER_RE.exec(title);
  const prNote = prMatch ? '' : '';
  const authorNote = commit.author ? ` — ${commit.author}` : '';
  return `- ${title}${prNote} (\`${shortSha}\`)${authorNote}`;
}

export function generateReleaseNotes({
  tagName,
  previousTag,
  commits,
  closedIssues = [],
  mergedPrs = [],
}: GenerateReleaseNotesInput): string {
  const features: string[] = [];
  const fixes: string[] = [];
  const chores: string[] = [];
  const otherCommits: string[] = [];

  for (const commit of commits) {
    const msg = commit.message.trim();
    if (!msg) continue;
    if (isBreakingCommit(msg)) {
      features.push(`${formatCommitBullet(commit)} **[BREAKING]**`);
    } else if (isFeatureCommit(msg)) {
      features.push(formatCommitBullet(commit));
    } else if (isFixCommit(msg)) {
      fixes.push(formatCommitBullet(commit));
    } else if (isChoreCommit(msg)) {
      chores.push(formatCommitBullet(commit));
    } else {
      otherCommits.push(formatCommitBullet(commit));
    }
  }

  for (const item of closedIssues) {
    const line = `- ${item.title.trim()} ${formatIssueRef(item)}`;
    const type = item.type?.toLowerCase() ?? '';
    if (type === 'bug' || FIX_COMMIT_RE.test(item.title)) {
      fixes.push(line);
    } else if (type === 'feature' || type === 'enhancement' || FEAT_COMMIT_RE.test(item.title)) {
      features.push(line);
    } else {
      chores.push(line);
    }
  }

  for (const pr of mergedPrs) {
    const prRef = pr.url ? `[#${pr.number}](${pr.url})` : `#${pr.number}`;
    const line = `- ${pr.title.trim()} (${prRef})`;
    if (isFeatureCommit(pr.title)) {
      features.push(line);
    } else if (isFixCommit(pr.title)) {
      fixes.push(line);
    } else if (isChoreCommit(pr.title)) {
      chores.push(line);
    } else {
      otherCommits.push(line);
    }
  }

  const sections: string[] = [];
  const header = previousTag
    ? `# Release ${tagName}\n\nChanges since \`${previousTag}\`.`
    : `# Release ${tagName}`;
  sections.push(header);

  if (features.length > 0) {
    sections.push(`## Features\n\n${features.join('\n')}`);
  }
  if (fixes.length > 0) {
    sections.push(`## Bug Fixes\n\n${fixes.join('\n')}`);
  }
  if (chores.length > 0) {
    sections.push(`## Chores & Maintenance\n\n${chores.join('\n')}`);
  }
  if (otherCommits.length > 0) {
    sections.push(`## Commits\n\n${otherCommits.join('\n')}`);
  }

  if (features.length === 0 && fixes.length === 0 && chores.length === 0 && otherCommits.length === 0) {
    sections.push('No notable changes recorded for this release.');
  }

  return `${sections.join('\n\n')}\n`;
}

function connectionOf(row: ManagedRepoRow): ProviderConnectionInput {
  return {
    provider: row.provider,
    baseUrl: row.baseUrl,
    token: decryptSecret({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
    }),
    workspace: row.workspace,
  };
}

function refOf(row: Pick<ManagedRepoRow, 'teamId' | 'teamSlug' | 'projectKey'>): string {
  return projectRef({ id: row.teamId, slug: row.teamSlug }, row.projectKey);
}

async function requireWorkspace(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }
}

async function listWorkspaceManagedRepos(
  workspaceId: number,
  userId: string,
): Promise<ManagedRepoRow[]> {
  await requireWorkspace(workspaceId, userId);
  const readable = await readableProjectIds(userId, [['work_items', 'read']]);
  if (readable.length === 0) return [];

  const rows = await db
    .select({
      repositoryId: gitManagedRepository.id,
      projectId: project.id,
      projectKey: project.key,
      projectName: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
      provider: gitProviderConnection.provider,
      baseUrl: gitProviderConnection.baseUrl,
      workspace: gitProviderConnection.workspace,
      ciphertext: gitProviderConnection.ciphertext,
      iv: gitProviderConnection.iv,
      authTag: gitProviderConnection.authTag,
      fullName: gitManagedRepository.fullName,
      webUrl: gitManagedRepository.webUrl,
    })
    .from(gitManagedRepository)
    .innerJoin(
      gitProviderConnection,
      eq(gitManagedRepository.connectionId, gitProviderConnection.id),
    )
    .innerJoin(project, eq(gitManagedRepository.projectId, project.id))
    .innerJoin(team, eq(team.id, project.teamId))
    .where(
      and(
        eq(team.workspaceId, workspaceId),
        eq(gitManagedRepository.status, 'connected'),
        inArray(project.id, readable),
      ),
    );

  return rows.map((row) => ({ ...row, provider: row.provider as GitProvider }));
}

async function findWorkspaceManagedRepo(
  workspaceId: number,
  user: AuthUser,
  repositoryId: number,
  action: 'read' | 'edit',
): Promise<ManagedRepoRow> {
  await requireWorkspace(workspaceId, user.id);
  const [row] = await db
    .select({
      repositoryId: gitManagedRepository.id,
      projectId: project.id,
      projectKey: project.key,
      projectName: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
      provider: gitProviderConnection.provider,
      baseUrl: gitProviderConnection.baseUrl,
      workspace: gitProviderConnection.workspace,
      ciphertext: gitProviderConnection.ciphertext,
      iv: gitProviderConnection.iv,
      authTag: gitProviderConnection.authTag,
      fullName: gitManagedRepository.fullName,
      webUrl: gitManagedRepository.webUrl,
    })
    .from(gitManagedRepository)
    .innerJoin(
      gitProviderConnection,
      eq(gitManagedRepository.connectionId, gitProviderConnection.id),
    )
    .innerJoin(project, eq(gitManagedRepository.projectId, project.id))
    .innerJoin(team, eq(team.id, project.teamId))
    .where(
      and(
        eq(gitManagedRepository.id, repositoryId),
        eq(team.workspaceId, workspaceId),
        eq(gitManagedRepository.status, 'connected'),
      ),
    )
    .limit(1);

  if (!row) throw new HttpError(404, 'Connected repository not found in this workspace');
  await assertPermission(row.projectId, user, 'work_items', action);
  return { ...row, provider: row.provider as GitProvider };
}

async function loadClosedIssuesSince(
  row: ManagedRepoRow,
  sinceDate: Date | null,
): Promise<ReleaseIssueItem[]> {
  const conditions = [
    eq(issue.projectId, row.projectId),
    eq(projectColumn.stateType, 'completed'),
    isNull(issue.archivedAt),
  ];
  if (sinceDate) {
    conditions.push(gt(issue.updatedAt, sinceDate));
  }

  const rows = await db
    .select({
      id: issue.id,
      sequenceNumber: issue.sequenceNumber,
      title: issue.title,
      updatedAt: issue.updatedAt,
      beadId: beadsIssueLinks.beadId,
      beadType: beadsIssueLinks.rawBeadType,
    })
    .from(issue)
    .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
    .leftJoin(beadsIssueLinks, eq(beadsIssueLinks.issueId, issue.id))
    .where(and(...conditions))
    .orderBy(desc(issue.updatedAt))
    .limit(50);

  const pRef = refOf(row);
  return rows.map((item) => ({
    id: item.id,
    identifier: `${row.projectKey}-${item.sequenceNumber}`,
    title: item.title,
    type: item.beadType,
    beadId: item.beadId,
    projectRef: pRef,
    sequenceNumber: item.sequenceNumber,
    updatedAt: item.updatedAt.toISOString(),
  }));
}

async function loadMergedPrsSince(
  row: ManagedRepoRow,
  sinceDate: Date | null,
): Promise<ReleasePrItem[]> {
  const conditions = [
    eq(issue.projectId, row.projectId),
    eq(issueDevelopmentLink.kind, 'pull_request'),
    eq(issueDevelopmentLink.repository, row.fullName),
    eq(issueDevelopmentLink.state, 'merged'),
  ];
  if (sinceDate) {
    conditions.push(gt(issueDevelopmentLink.updatedAt, sinceDate));
  }

  const rows = await db
    .select({
      number: issueDevelopmentLink.number,
      title: issueDevelopmentLink.title,
      url: issueDevelopmentLink.url,
    })
    .from(issueDevelopmentLink)
    .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
    .where(and(...conditions))
    .orderBy(desc(issueDevelopmentLink.updatedAt))
    .limit(50);

  const seen = new Set<number>();
  const result: ReleasePrItem[] = [];
  for (const item of rows) {
    if (typeof item.number !== 'number' || seen.has(item.number)) continue;
    seen.add(item.number);
    result.push({
      number: item.number,
      title: item.title,
      url: item.url,
    });
  }
  return result;
}

function latestPublishedRelease(releases: ProviderRelease[]): ProviderRelease | null {
  return releases.find((r) => !r.draft) ?? releases[0] ?? null;
}

function parseReleaseSince(release: ProviderRelease | null): Date | null {
  if (!release) return null;
  const raw = release.publishedAt ?? release.createdAt;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms);
}

const FANOUT_CONCURRENCY = 5;

async function mapBounded<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function listWorkspaceReleasesOverview(
  workspaceId: number,
  userId: string,
): Promise<WorkspaceReleasesOverviewResult> {
  const repos = await listWorkspaceManagedRepos(workspaceId, userId);

  const items = await mapBounded(repos, FANOUT_CONCURRENCY, async (row) => {
    const baseItem = {
      repositoryId: row.repositoryId,
      repositoryFullName: row.fullName,
      webUrl: row.webUrl,
      provider: row.provider,
      projectId: row.projectId,
      projectKey: row.projectKey,
      projectRef: refOf(row),
      projectName: row.projectName,
    };

    if (!isSupportedReleasesProvider(row.provider)) {
      return {
        ...baseItem,
        defaultBranch: 'main',
        latestRelease: null,
        unreleasedCommitCount: 0,
        unreleasedClosedIssueCount: 0,
        suggestedNextTag: 'v0.1.0',
        suggestedBump: 'minor' as SemverBump,
        readyToRelease: false,
        error: `Release management is not yet supported for ${row.provider}.`,
      };
    }

    try {
      const connection = connectionOf(row);
      const [releases, defaultBranch] = await Promise.all([
        fetchReleases(connection, row.fullName),
        fetchDefaultBranch(connection, row.fullName),
      ]);
      const latest = latestPublishedRelease(releases);
      const sinceDate = parseReleaseSince(latest);
      const [compare, closedIssues] = await Promise.all([
        fetchCompareCommits(connection, row.fullName, latest?.tagName ?? null, defaultBranch),
        loadClosedIssuesSince(row, sinceDate),
      ]);
      const suggestedBump = latest ? detectBumpKind(compare.commits, closedIssues) : 'minor';
      const suggestedNextTag = latest
        ? suggestNextSemver(latest.tagName, compare.commits, closedIssues)
        : 'v0.1.0';
      const readyToRelease = compare.aheadBy > 0 || closedIssues.length > 0;

      return {
        ...baseItem,
        defaultBranch,
        latestRelease: latest,
        unreleasedCommitCount: compare.aheadBy,
        unreleasedClosedIssueCount: closedIssues.length,
        suggestedNextTag,
        suggestedBump,
        readyToRelease,
        error: null,
      };
    } catch (err) {
      return {
        ...baseItem,
        defaultBranch: 'main',
        latestRelease: null,
        unreleasedCommitCount: 0,
        unreleasedClosedIssueCount: 0,
        suggestedNextTag: 'v0.1.0',
        suggestedBump: 'minor' as SemverBump,
        readyToRelease: false,
        error: err instanceof Error ? err.message : 'Failed to load releases',
      };
    }
  });

  return {
    repositories: items,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getRepositoryReleaseDetail(
  workspaceId: number,
  repositoryId: number,
  user: AuthUser,
): Promise<RepositoryReleaseDetailResult> {
  const row = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'read');
  assertSupportedReleasesProvider(row.provider);
  const connection = connectionOf(row);

  const [releases, defaultBranch] = await Promise.all([
    fetchReleases(connection, row.fullName),
    fetchDefaultBranch(connection, row.fullName),
  ]);
  const latest = latestPublishedRelease(releases);
  const sinceDate = parseReleaseSince(latest);

  const [compare, closedIssues, mergedPrs] = await Promise.all([
    fetchCompareCommits(connection, row.fullName, latest?.tagName ?? null, defaultBranch),
    loadClosedIssuesSince(row, sinceDate),
    loadMergedPrsSince(row, sinceDate),
  ]);

  const suggestedBump = latest ? detectBumpKind(compare.commits, closedIssues) : 'minor';
  const suggestedNextTag = latest
    ? suggestNextSemver(latest.tagName, compare.commits, closedIssues)
    : 'v0.1.0';
  const draftNotes = generateReleaseNotes({
    tagName: suggestedNextTag,
    previousTag: latest?.tagName ?? null,
    commits: compare.commits,
    closedIssues,
    mergedPrs,
  });

  return {
    repository: {
      repositoryId: row.repositoryId,
      repositoryFullName: row.fullName,
      webUrl: row.webUrl,
      provider: row.provider,
      projectId: row.projectId,
      projectKey: row.projectKey,
      projectRef: refOf(row),
      projectName: row.projectName,
      defaultBranch,
    },
    releases,
    latestRelease: latest,
    unreleasedCommits: compare.commits,
    aheadBy: compare.aheadBy,
    closedIssues,
    mergedPrs,
    suggestedNextTag,
    suggestedBump,
    draftNotes,
    fetchedAt: new Date().toISOString(),
  };
}

export async function draftRepositoryReleaseNotes(
  workspaceId: number,
  repositoryId: number,
  user: AuthUser,
  input: DraftReleaseNotesInput = {},
): Promise<{ tagName: string; previousTag: string | null; markdown: string }> {
  const row = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'read');
  assertSupportedReleasesProvider(row.provider);
  const connection = connectionOf(row);

  const [releases, defaultBranch] = await Promise.all([
    fetchReleases(connection, row.fullName),
    fetchDefaultBranch(connection, row.fullName),
  ]);
  const latest = latestPublishedRelease(releases);
  const sinceDate = parseReleaseSince(latest);
  const targetBranch = input.targetBranch?.trim() || defaultBranch;

  const [compare, closedIssues, mergedPrs] = await Promise.all([
    fetchCompareCommits(connection, row.fullName, latest?.tagName ?? null, targetBranch),
    loadClosedIssuesSince(row, sinceDate),
    loadMergedPrsSince(row, sinceDate),
  ]);

  const tagName =
    input.tagName?.trim() ||
    (latest ? suggestNextSemver(latest.tagName, compare.commits, closedIssues) : 'v0.1.0');

  const markdown = generateReleaseNotes({
    tagName,
    previousTag: latest?.tagName ?? null,
    commits: compare.commits,
    closedIssues,
    mergedPrs,
  });

  return {
    tagName,
    previousTag: latest?.tagName ?? null,
    markdown,
  };
}

export async function publishRepositoryRelease(
  workspaceId: number,
  repositoryId: number,
  user: AuthUser,
  input: PublishReleaseInput,
): Promise<ProviderRelease> {
  const row = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'edit');
  assertSupportedReleasesProvider(row.provider);
  const connection = connectionOf(row);

  const release = await createProviderRelease(connection, row.fullName, {
    tagName: input.tagName,
    name: input.name,
    body: input.body,
    targetCommitish: input.targetCommitish,
    draft: input.draft,
    prerelease: input.prerelease,
  });

  await recordAuditEvent({
    workspaceId,
    actorUserId: user.id,
    actorName: user.email ?? null,
    actorKind: 'human',
    action: 'release.published',
    resourceType: 'release',
    resourceId: `${row.repositoryId}:${release.tagName}`,
    summary: `Published release ${release.tagName} for ${row.fullName}`,
    metadata: {
      repositoryId: row.repositoryId,
      repositoryFullName: row.fullName,
      provider: row.provider,
      tagName: release.tagName,
      name: release.name,
      draft: release.draft,
      prerelease: release.prerelease,
      htmlUrl: release.htmlUrl,
    },
  });

  return release;
}
