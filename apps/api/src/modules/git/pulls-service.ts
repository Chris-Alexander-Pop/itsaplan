import {
  db,
  gitManagedRepository,
  gitProviderConnection,
  issue,
  issueDevelopmentLink,
  project,
  team,
} from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { decryptSecret } from '@repo/crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { assertPermission, readableProjectIds, type AuthUser } from '#shared/access';
import { HttpError } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { projectRef } from '#modules/teams/ref';
import type { GitProvider, ProviderConnectionInput } from './connections-provider';
import {
  assertSupportedPullsProvider,
  fetchOpenPullRequests,
  fetchPullRequestDetail,
  mergePullRequest,
  submitPullRequestReview,
  type MergePullRequestInput,
  type MergePullRequestResult,
  type PullRequestCiStatus,
  type PullRequestDetail,
  type SubmitPullRequestReviewInput,
  type SubmitPullRequestReviewResult,
  type WorkspacePullRequest,
} from './pulls-provider';
import { PROVIDER_LABEL } from './providers';

export interface LinkedIssueRef {
  issueId: number;
  identifier: string;
  title: string;
  projectId: number;
  projectRef: string;
  sequenceNumber: number;
  beadId: string | null;
  beadStatus: string | null;
}

export interface EnrichedPullRequest extends WorkspacePullRequest {
  repositoryId: number;
  projectId: number;
  projectRef: string;
  projectName: string;
  linkedIssues: LinkedIssueRef[];
}

export interface PullRequestRepoError {
  repositoryId: number;
  repositoryFullName: string;
  provider: string;
  error: string;
}

export interface WorkspacePullRequestsResult {
  pullRequests: EnrichedPullRequest[];
  errors: PullRequestRepoError[];
  fetchedAt: string;
}

export interface EnrichedPullRequestDetail extends Omit<PullRequestDetail, 'pullRequest'> {
  pullRequest: EnrichedPullRequest;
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
}

const FANOUT_CONCURRENCY = 5;

async function requireWorkspace(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }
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

function providerMatches(linkProvider: string, repoProvider: string): boolean {
  if (linkProvider === repoProvider) return true;
  // Forgejo connections can be saved as gitea and vice versa (resolveLinkProvider).
  const isGiteaFamily = (p: string) => p === 'gitea' || p === 'forgejo';
  return isGiteaFamily(linkProvider) && isGiteaFamily(repoProvider);
}

function pipelineToCiStatus(status: string | null): PullRequestCiStatus | null {
  if (status === 'success') return 'success';
  if (status === 'failed') return 'failure';
  if (status === 'running') return 'running';
  if (status === 'pending') return 'pending';
  return null;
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

interface LinkMatch {
  provider: string;
  repository: string;
  number: number;
  pipelineStatus: string | null;
  issueRef: LinkedIssueRef;
}

async function loadLinkedIssues(projectIds: number[]): Promise<LinkMatch[]> {
  if (projectIds.length === 0) return [];
  const rows = await db
    .select({
      provider: issueDevelopmentLink.provider,
      repository: issueDevelopmentLink.repository,
      number: issueDevelopmentLink.number,
      pipelineStatus: issueDevelopmentLink.pipelineStatus,
      issueId: issue.id,
      sequenceNumber: issue.sequenceNumber,
      title: issue.title,
      projectId: project.id,
      projectKey: project.key,
      teamId: project.teamId,
      teamSlug: team.slug,
      beadId: beadsIssueLinks.beadId,
      beadStatus: beadsIssueLinks.rawBeadStatus,
    })
    .from(issueDevelopmentLink)
    .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
    .innerJoin(project, eq(project.id, issue.projectId))
    .innerJoin(team, eq(team.id, project.teamId))
    .leftJoin(beadsIssueLinks, eq(beadsIssueLinks.issueId, issue.id))
    .where(and(eq(issueDevelopmentLink.kind, 'pull_request'), inArray(project.id, projectIds)));

  return rows.flatMap((row) => {
    if (typeof row.number !== 'number') return [];
    const pRef = projectRef({ id: row.teamId, slug: row.teamSlug }, row.projectKey);
    return [
      {
        provider: row.provider,
        repository: row.repository.toLowerCase(),
        number: row.number,
        pipelineStatus: row.pipelineStatus,
        issueRef: {
          issueId: row.issueId,
          identifier: `${row.projectKey}-${row.sequenceNumber}`,
          title: row.title,
          projectId: row.projectId,
          projectRef: pRef,
          sequenceNumber: row.sequenceNumber,
          beadId: row.beadId ?? null,
          beadStatus: row.beadStatus ?? null,
        },
      },
    ];
  });
}

function enrichPullRequest(
  pr: WorkspacePullRequest,
  repo: ManagedRepoRow,
  links: LinkMatch[],
): EnrichedPullRequest {
  const repoLower = repo.fullName.toLowerCase();
  const matched = links.filter(
    (link) =>
      link.repository === repoLower &&
      link.number === pr.number &&
      providerMatches(link.provider, repo.provider),
  );
  const seenIssues = new Set<number>();
  const linkedIssues: LinkedIssueRef[] = [];
  let ciStatus = pr.ciStatus;
  for (const match of matched) {
    if (!seenIssues.has(match.issueRef.issueId)) {
      seenIssues.add(match.issueRef.issueId);
      linkedIssues.push(match.issueRef);
    }
    if (ciStatus === 'unknown') {
      const fromPipeline = pipelineToCiStatus(match.pipelineStatus);
      if (fromPipeline) ciStatus = fromPipeline;
    }
  }
  return {
    ...pr,
    ciStatus,
    repositoryId: repo.repositoryId,
    projectId: repo.projectId,
    projectRef: refOf(repo),
    projectName: repo.projectName,
    linkedIssues,
  };
}

async function runBounded<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++]!;
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

export async function listWorkspacePullRequests(
  workspaceId: number,
  userId: string,
): Promise<WorkspacePullRequestsResult> {
  const repos = await listWorkspaceManagedRepos(workspaceId, userId);
  const projectIds = [...new Set(repos.map((r) => r.projectId))];
  const [links] = await Promise.all([loadLinkedIssues(projectIds)]);

  const pullRequests: EnrichedPullRequest[] = [];
  const errors: PullRequestRepoError[] = [];

  await runBounded(repos, FANOUT_CONCURRENCY, async (repo) => {
    try {
      assertSupportedPullsProvider(repo.provider);
      const connection = connectionOf(repo);
      const remotePrs = await fetchOpenPullRequests(connection, repo.fullName);
      for (const pr of remotePrs) {
        pullRequests.push(enrichPullRequest(pr, repo, links));
      }
    } catch (err) {
      const label = PROVIDER_LABEL[repo.provider] ?? repo.provider;
      errors.push({
        repositoryId: repo.repositoryId,
        repositoryFullName: repo.fullName,
        provider: repo.provider,
        error:
          err instanceof Error
            ? err.message
            : `Failed to fetch open pull requests from ${label}`,
      });
    }
  });

  pullRequests.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  return {
    pullRequests,
    errors,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getWorkspacePullRequestDetail(
  workspaceId: number,
  user: AuthUser,
  repositoryId: number,
  prNumber: number,
): Promise<EnrichedPullRequestDetail> {
  const repo = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'read');
  assertSupportedPullsProvider(repo.provider);
  const connection = connectionOf(repo);

  const [detail, links] = await Promise.all([
    fetchPullRequestDetail(connection, repo.fullName, prNumber),
    loadLinkedIssues([repo.projectId]),
  ]);

  return {
    ...detail,
    pullRequest: enrichPullRequest(detail.pullRequest, repo, links),
  };
}

export async function reviewWorkspacePullRequest(
  workspaceId: number,
  user: AuthUser,
  repositoryId: number,
  prNumber: number,
  input: SubmitPullRequestReviewInput,
): Promise<SubmitPullRequestReviewResult> {
  const repo = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'edit');
  assertSupportedPullsProvider(repo.provider);
  const connection = connectionOf(repo);
  return submitPullRequestReview(connection, repo.fullName, prNumber, input);
}

export async function mergeWorkspacePullRequest(
  workspaceId: number,
  user: AuthUser,
  repositoryId: number,
  prNumber: number,
  input: MergePullRequestInput,
): Promise<MergePullRequestResult> {
  const repo = await findWorkspaceManagedRepo(workspaceId, user, repositoryId, 'edit');
  assertSupportedPullsProvider(repo.provider);
  const connection = connectionOf(repo);
  const result = await mergePullRequest(connection, repo.fullName, prNumber, input);

  // Best-effort local state update so linked issues reflect the merge immediately.
  if (result.merged) {
    await db
      .update(issueDevelopmentLink)
      .set({ state: 'merged', updatedAt: new Date() })
      .where(
        and(
          eq(issueDevelopmentLink.repository, repo.fullName),
          eq(issueDevelopmentLink.externalKey, `pull_request:${prNumber}`),
        ),
      )
      .catch(() => {});
  }

  return result;
}
