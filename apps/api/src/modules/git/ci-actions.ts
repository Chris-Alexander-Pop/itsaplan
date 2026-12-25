import {
  aiAgent,
  db,
  gitManagedRepository,
  gitProviderConnection,
  issue,
  project,
  projectColumn,
  team,
} from '@repo/db';
import { ciAutoIssueRules, ciWorkflowRuns } from '@repo/db/dev-intel';
import { decryptSecret } from '@repo/crypto';
import { and, asc, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { assertPermission, readableProjectIds, type AuthUser } from '#shared/access';
import { HttpError } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { findProjectByRef, getProjectById } from '#modules/projects/service';
import { projectRef } from '#modules/teams/ref';
import { isProjectAgent } from '#modules/agents/core/service';
import { createIssue } from '#modules/issues/service';
import { createComment, type ActivityActor } from '#modules/issues/activity';
import { firstColumnId } from './service';
import type { GitProvider, ProviderConnectionInput } from './connections-provider';
import {
  GIT_PROVIDER_KEYS,
  PROVIDER_LABEL,
  type GitProviderKey,
  type PipelineEvent,
} from './providers';
import {
  assertSupportedCiActionsProvider,
  cancelWorkflow,
  fetchFailedJobExcerpt,
  fetchWorkflowRuns,
  isSupportedCiActionsProvider,
  rerunWorkflow,
  type CiRunStatus,
} from './ci-actions-provider';

const FANOUT_CONCURRENCY = 5;
const MAX_EXCERPT_FETCHES_PER_REPO = 5;
const CLOSED_STATE_TYPES = ['completed', 'canceled'];
const KNOWN_PROVIDERS = new Set<string>(GIT_PROVIDER_KEYS);

export interface WorkflowRunInput {
  workspaceId: number;
  projectId: number;
  provider: string;
  repository: string;
  externalRunId: string;
  workflowName: string;
  branch?: string | null;
  commitSha?: string | null;
  prNumber?: number | null;
  status: CiRunStatus;
  htmlUrl?: string | null;
  errorExcerpt?: string | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
}

export interface CiAutoIssueRuleRecord {
  id: number;
  workspaceId: number;
  projectId: number;
  workflowPattern: string;
  branchPattern: string;
  enabled: boolean;
  autoDelegateAgentId: number | null;
  priority: number;
}

export interface CiWorkflowRunRecord {
  id: number;
  workspaceId: number;
  projectId: number;
  provider: string;
  repository: string;
  externalRunId: string;
  workflowName: string;
  branch: string | null;
  commitSha: string | null;
  prNumber: number | null;
  status: string;
  htmlUrl: string | null;
  errorExcerpt: string | null;
  linkedIssueId: number | null;
  startedAt: Date | null;
  completedAt: Date | null;
  updatedAt: Date;
}

export interface RecordWorkflowRunResult {
  run: CiWorkflowRunRecord;
  issueAction: 'none' | 'created' | 'commented';
  issueId: number | null;
}

export interface CiActionRepoError {
  repositoryId: number;
  repositoryFullName: string;
  provider: string;
  error: string;
}

export interface SyncWorkspaceWorkflowRunsResult {
  syncedRuns: number;
  createdIssues: number;
  commentedIssues: number;
  errors: CiActionRepoError[];
  syncedAt: string;
}

export interface CiWorkflowRunView {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  provider: string;
  repository: string;
  externalRunId: string;
  workflowName: string;
  branch: string | null;
  commitSha: string | null;
  prNumber: number | null;
  status: string;
  htmlUrl: string | null;
  errorExcerpt: string | null;
  linkedIssueId: number | null;
  linkedIssueIdentifier: string | null;
  linkedIssueTitle: string | null;
  linkedIssueProjectRef: string | null;
  linkedIssueSequenceNumber: number | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface CiAutoIssueRuleView {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string;
  projectRef: string;
  projectName: string;
  teamId: number;
  workflowPattern: string;
  branchPattern: string;
  enabled: boolean;
  autoDelegateAgentId: number | null;
  autoDelegateAgentUsername: string | null;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineWebhookEventInput extends PipelineEvent {
  externalRunId?: string | null;
  workflowName?: string | null;
  branch?: string | null;
  errorExcerpt?: string | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches a value against a rule pattern supporting:
 * - `*` wildcards (matches any sequence of characters)
 * - exact string matches
 * - comma-separated lists of patterns (OR semantics)
 */
export function matchesRulePattern(pattern: string, value: string | null | undefined): boolean {
  const tokens = pattern
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0) return false;
  const candidate = value?.trim() ?? '';
  for (const token of tokens) {
    if (token === '*') return true;
    if (!candidate) continue;
    const regex = new RegExp(`^${token.split('*').map(escapeRegExp).join('.*')}$`);
    if (regex.test(candidate)) return true;
  }
  return false;
}

/**
 * Selects the highest-priority enabled auto-issue rule matching the workflow and branch.
 */
export function findMatchingAutoIssueRule<T extends CiAutoIssueRuleRecord>(
  rules: T[],
  workflowName: string,
  branch: string | null | undefined,
): T | null {
  const matches = rules
    .filter(
      (rule) =>
        rule.enabled &&
        matchesRulePattern(rule.workflowPattern, workflowName) &&
        matchesRulePattern(rule.branchPattern, branch),
    )
    .sort((a, b) => a.priority - b.priority || a.id - b.id);
  return matches[0] ?? null;
}

/**
 * Pure deduplication decision helper: append a comment when an open linked issue
 * already exists for the same (projectId, workflowName, branch); otherwise create one.
 */
export function shouldCreateNewIssueForFailure(
  existingOpenIssueId: number | null | undefined,
): { action: 'comment'; issueId: number } | { action: 'create' } {
  if (existingOpenIssueId != null && Number.isInteger(existingOpenIssueId)) {
    return { action: 'comment', issueId: existingOpenIssueId };
  }
  return { action: 'create' };
}

export function priorityNumberToIssuePriority(
  priority: number,
): 'urgent' | 'high' | 'medium' | 'low' {
  if (priority <= 0) return 'urgent';
  if (priority === 1) return 'high';
  if (priority === 2) return 'medium';
  return 'low';
}

function shortSha(sha: string | null | undefined): string | null {
  return sha ? sha.slice(0, 8) : null;
}

export function formatFailureIssueTitle(run: Pick<WorkflowRunInput, 'workflowName' | 'branch'>): string {
  const branchLabel = run.branch ? ` on ${run.branch}` : '';
  return `CI failed: ${run.workflowName}${branchLabel}`;
}

export function formatFailureIssueBody(
  run: Pick<
    WorkflowRunInput,
    'repository' | 'workflowName' | 'branch' | 'commitSha' | 'prNumber' | 'htmlUrl' | 'provider'
  >,
  excerpt: string | null,
): string {
  const lines = [
    `Workflow **${run.workflowName}** failed in \`${run.repository}\`.`,
    '',
    `- **Provider:** ${providerLabel(run.provider)}`,
    run.branch ? `- **Branch:** \`${run.branch}\`` : null,
    run.commitSha ? `- **Commit:** \`${shortSha(run.commitSha)}\`` : null,
    run.prNumber ? `- **Pull request:** #${run.prNumber}` : null,
    run.htmlUrl ? `- **Run link:** [View workflow run](${run.htmlUrl})` : null,
  ].filter((line): line is string => line !== null);

  if (excerpt?.trim()) {
    lines.push('', '### Error excerpt', '', '```text', excerpt.trim(), '```');
  }
  return lines.join('\n');
}

export function formatFailureCommentBody(
  run: Pick<WorkflowRunInput, 'workflowName' | 'branch' | 'commitSha' | 'htmlUrl' | 'externalRunId'>,
  excerpt: string | null,
): string {
  const sha = shortSha(run.commitSha);
  const parts = [`Another failure occurred for **${run.workflowName}**`];
  if (run.branch) parts.push(`on \`${run.branch}\``);
  if (sha) parts.push(`(commit \`${sha}\`)`);
  const header = parts.join(' ');
  const link = run.htmlUrl ? `\n\n[View workflow run #${run.externalRunId}](${run.htmlUrl})` : '';
  const logBlock = excerpt?.trim() ? `\n\n\`\`\`text\n${excerpt.trim()}\n\`\`\`` : '';
  return `${header}.${link}${logBlock}`;
}

function providerLabel(provider: string): string {
  return KNOWN_PROVIDERS.has(provider) ? PROVIDER_LABEL[provider as GitProviderKey] : provider;
}

function actorForProvider(provider: string): ActivityActor {
  if (KNOWN_PROVIDERS.has(provider)) {
    const key = provider as GitProviderKey;
    return { system: PROVIDER_LABEL[key], source: key };
  }
  return { system: provider || 'CI' };
}

async function findOpenLinkedIssueId(
  projectId: number,
  workflowName: string,
  branch: string | null,
): Promise<number | null> {
  const branchCondition =
    branch === null ? isNull(ciWorkflowRuns.branch) : eq(ciWorkflowRuns.branch, branch);
  const [existing] = await db
    .select({ issueId: issue.id })
    .from(ciWorkflowRuns)
    .innerJoin(issue, eq(issue.id, ciWorkflowRuns.linkedIssueId))
    .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
    .where(
      and(
        eq(ciWorkflowRuns.projectId, projectId),
        eq(ciWorkflowRuns.workflowName, workflowName),
        branchCondition,
        isNull(issue.archivedAt),
        notInArray(projectColumn.stateType, CLOSED_STATE_TYPES),
      ),
    )
    .orderBy(desc(ciWorkflowRuns.updatedAt))
    .limit(1);

  return existing?.issueId ?? null;
}

async function resolveDelegateUserId(
  projectId: number,
  agentId: number | null,
): Promise<string | null> {
  if (agentId == null) return null;
  const [agent] = await db
    .select({ userId: aiAgent.userId })
    .from(aiAgent)
    .where(eq(aiAgent.id, agentId))
    .limit(1);
  if (!agent) return null;
  return (await isProjectAgent(projectId, agent.userId)) ? agent.userId : null;
}

export async function recordWorkflowRunAndEvaluateRules(
  runInput: WorkflowRunInput,
): Promise<RecordWorkflowRunResult> {
  const branch = runInput.branch?.trim() || null;
  const commitSha = runInput.commitSha?.trim() || null;
  const htmlUrl = runInput.htmlUrl?.trim() || null;
  const excerpt = runInput.errorExcerpt?.trim() || null;
  const now = new Date();

  const [existing] = await db
    .select()
    .from(ciWorkflowRuns)
    .where(
      and(
        eq(ciWorkflowRuns.projectId, runInput.projectId),
        eq(ciWorkflowRuns.provider, runInput.provider),
        eq(ciWorkflowRuns.repository, runInput.repository),
        eq(ciWorkflowRuns.externalRunId, runInput.externalRunId),
      ),
    )
    .limit(1);

  const [upserted] = await db
    .insert(ciWorkflowRuns)
    .values({
      workspaceId: runInput.workspaceId,
      projectId: runInput.projectId,
      provider: runInput.provider,
      repository: runInput.repository,
      externalRunId: runInput.externalRunId,
      workflowName: runInput.workflowName,
      branch,
      commitSha,
      prNumber: runInput.prNumber ?? null,
      status: runInput.status,
      htmlUrl,
      errorExcerpt: excerpt,
      startedAt: runInput.startedAt ?? null,
      completedAt: runInput.completedAt ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        ciWorkflowRuns.projectId,
        ciWorkflowRuns.provider,
        ciWorkflowRuns.repository,
        ciWorkflowRuns.externalRunId,
      ],
      set: {
        workflowName: runInput.workflowName,
        branch: branch ?? existing?.branch ?? null,
        commitSha: commitSha ?? existing?.commitSha ?? null,
        prNumber: runInput.prNumber ?? existing?.prNumber ?? null,
        status: runInput.status,
        htmlUrl: htmlUrl ?? existing?.htmlUrl ?? null,
        errorExcerpt: excerpt ?? existing?.errorExcerpt ?? null,
        startedAt: runInput.startedAt ?? existing?.startedAt ?? null,
        completedAt: runInput.completedAt ?? existing?.completedAt ?? null,
        updatedAt: now,
      },
    })
    .returning();

  const run = upserted!;

  if (runInput.status !== 'failed' || run.linkedIssueId != null) {
    return { run, issueAction: 'none', issueId: run.linkedIssueId };
  }

  const rules = await db
    .select()
    .from(ciAutoIssueRules)
    .where(
      and(eq(ciAutoIssueRules.projectId, runInput.projectId), eq(ciAutoIssueRules.enabled, true)),
    );

  const matchedRule = findMatchingAutoIssueRule(rules, run.workflowName, run.branch);
  if (!matchedRule) {
    return { run, issueAction: 'none', issueId: null };
  }

  const existingOpenIssueId = await findOpenLinkedIssueId(
    run.projectId,
    run.workflowName,
    run.branch,
  );
  const decision = shouldCreateNewIssueForFailure(existingOpenIssueId);
  const effectiveExcerpt = excerpt ?? run.errorExcerpt ?? null;

  if (decision.action === 'comment') {
    await createComment({
      issueId: decision.issueId,
      body: formatFailureCommentBody(run, effectiveExcerpt),
      authorName: providerLabel(run.provider),
      authorSource: KNOWN_PROVIDERS.has(run.provider) ? (run.provider as GitProviderKey) : undefined,
    });
    const [linked] = await db
      .update(ciWorkflowRuns)
      .set({ linkedIssueId: decision.issueId, updatedAt: new Date() })
      .where(eq(ciWorkflowRuns.id, run.id))
      .returning();
    return { run: linked ?? run, issueAction: 'commented', issueId: decision.issueId };
  }

  const projectRow = await getProjectById(run.projectId);
  if (!projectRow) {
    return { run, issueAction: 'none', issueId: null };
  }

  const columnId =
    (await firstColumnId(run.projectId, 'unstarted')) ??
    (await firstColumnId(run.projectId, 'backlog')) ??
    (await firstColumnId(run.projectId));
  if (columnId == null) {
    return { run, issueAction: 'none', issueId: null };
  }

  const delegateUserId = await resolveDelegateUserId(run.projectId, matchedRule.autoDelegateAgentId);
  const created = await createIssue(
    projectRow,
    {
      columnId,
      title: formatFailureIssueTitle(run),
      description: formatFailureIssueBody(run, effectiveExcerpt),
      priority: priorityNumberToIssuePriority(matchedRule.priority),
      delegateUserId,
    },
    actorForProvider(run.provider),
    { skipWipLimit: true },
  );

  const [linked] = await db
    .update(ciWorkflowRuns)
    .set({ linkedIssueId: created.id, updatedAt: new Date() })
    .where(eq(ciWorkflowRuns.id, run.id))
    .returning();

  return { run: linked ?? run, issueAction: 'created', issueId: created.id };
}

function deriveExternalRunId(event: PipelineWebhookEventInput): string {
  if (event.externalRunId?.trim()) return event.externalRunId.trim();
  if (event.url) {
    const match = /\/(?:runs|pipelines|jobs)\/([^/?#]+)/i.exec(event.url);
    if (match?.[1]) return match[1];
  }
  if (event.headSha) return event.headSha;
  if (event.pullRequestNumber != null) return `pr-${event.pullRequestNumber}-${Date.now()}`;
  return `webhook-${Date.now()}`;
}

export async function ingestPipelineWebhookEvent(
  projectId: number,
  workspaceId: number,
  provider: string,
  repository: string,
  event: PipelineWebhookEventInput,
): Promise<RecordWorkflowRunResult> {
  const now = new Date();
  const isTerminal =
    event.status === 'success' ||
    event.status === 'failed' ||
    event.status === 'canceled' ||
    event.status === 'skipped';

  return recordWorkflowRunAndEvaluateRules({
    workspaceId,
    projectId,
    provider,
    repository,
    externalRunId: deriveExternalRunId(event),
    workflowName: event.workflowName?.trim() || 'CI Pipeline',
    branch: event.branch ?? null,
    commitSha: event.headSha ?? null,
    prNumber: event.pullRequestNumber ?? null,
    status: event.status,
    htmlUrl: event.url ?? null,
    errorExcerpt: event.errorExcerpt ?? null,
    startedAt: event.startedAt ?? null,
    completedAt: event.completedAt ?? (isTerminal ? now : null),
  });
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

async function runBounded<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++]!;
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

export async function syncWorkspaceWorkflowRuns(
  workspaceId: number,
  userId: string,
): Promise<SyncWorkspaceWorkflowRunsResult> {
  const repos = (await listWorkspaceManagedRepos(workspaceId, userId)).filter((repo) =>
    isSupportedCiActionsProvider(repo.provider),
  );

  let syncedRuns = 0;
  let createdIssues = 0;
  let commentedIssues = 0;
  const errors: CiActionRepoError[] = [];

  await runBounded(repos, FANOUT_CONCURRENCY, async (repo) => {
    try {
      const connection = connectionOf(repo);
      const runs = await fetchWorkflowRuns(connection, repo.fullName, { perPage: 20 });

      const existingRows =
        runs.length > 0
          ? await db
              .select({
                externalRunId: ciWorkflowRuns.externalRunId,
                errorExcerpt: ciWorkflowRuns.errorExcerpt,
              })
              .from(ciWorkflowRuns)
              .where(
                and(
                  eq(ciWorkflowRuns.projectId, repo.projectId),
                  eq(ciWorkflowRuns.provider, repo.provider),
                  eq(ciWorkflowRuns.repository, repo.fullName),
                  inArray(
                    ciWorkflowRuns.externalRunId,
                    runs.map((r) => r.externalRunId),
                  ),
                ),
              )
          : [];
      const existingByRunId = new Map(existingRows.map((row) => [row.externalRunId, row]));

      let excerptFetches = 0;
      for (const run of runs) {
        let errorExcerpt: string | null = null;
        const alreadyHasExcerpt = Boolean(existingByRunId.get(run.externalRunId)?.errorExcerpt);
        if (
          run.status === 'failed' &&
          !alreadyHasExcerpt &&
          excerptFetches < MAX_EXCERPT_FETCHES_PER_REPO
        ) {
          excerptFetches += 1;
          errorExcerpt = await fetchFailedJobExcerpt(
            connection,
            repo.fullName,
            run.externalRunId,
          ).catch(() => null);
        }

        const result = await recordWorkflowRunAndEvaluateRules({
          workspaceId,
          projectId: repo.projectId,
          provider: repo.provider,
          repository: repo.fullName,
          externalRunId: run.externalRunId,
          workflowName: run.workflowName,
          branch: run.branch,
          commitSha: run.commitSha,
          prNumber: run.prNumber,
          status: run.status,
          htmlUrl: run.htmlUrl,
          errorExcerpt,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
        });
        syncedRuns += 1;
        if (result.issueAction === 'created') createdIssues += 1;
        if (result.issueAction === 'commented') commentedIssues += 1;
      }
    } catch (err) {
      const label = providerLabel(repo.provider);
      errors.push({
        repositoryId: repo.repositoryId,
        repositoryFullName: repo.fullName,
        provider: repo.provider,
        error: err instanceof Error ? err.message : `Failed to sync CI runs from ${label}`,
      });
    }
  });

  return {
    syncedRuns,
    createdIssues,
    commentedIssues,
    errors,
    syncedAt: new Date().toISOString(),
  };
}

export interface ListCiWorkflowRunsFilters {
  projectId?: number;
  status?: string;
  branch?: string;
  repository?: string;
  limit?: number;
}

export async function listWorkspaceWorkflowRuns(
  workspaceId: number,
  userId: string,
  filters: ListCiWorkflowRunsFilters = {},
): Promise<{ runs: CiWorkflowRunView[]; repositories: string[] }> {
  await requireWorkspace(workspaceId, userId);
  const readable = await readableProjectIds(userId, [['work_items', 'read']]);
  if (readable.length === 0) return { runs: [], repositories: [] };

  const conditions = [
    eq(ciWorkflowRuns.workspaceId, workspaceId),
    inArray(ciWorkflowRuns.projectId, readable),
  ];
  if (filters.projectId != null) conditions.push(eq(ciWorkflowRuns.projectId, filters.projectId));
  if (filters.status && filters.status !== 'all') {
    conditions.push(eq(ciWorkflowRuns.status, filters.status));
  }
  if (filters.branch?.trim()) conditions.push(eq(ciWorkflowRuns.branch, filters.branch.trim()));
  if (filters.repository && filters.repository !== 'all') {
    conditions.push(eq(ciWorkflowRuns.repository, filters.repository));
  }

  const limit = Math.max(1, Math.min(filters.limit ?? 100, 200));

  const [rows, repoRows] = await Promise.all([
    db
      .select({
        run: ciWorkflowRuns,
        projectKey: project.key,
        projectName: project.name,
        teamId: project.teamId,
        teamSlug: team.slug,
        linkedIssueSequenceNumber: issue.sequenceNumber,
        linkedIssueTitle: issue.title,
      })
      .from(ciWorkflowRuns)
      .innerJoin(project, eq(project.id, ciWorkflowRuns.projectId))
      .innerJoin(team, eq(team.id, project.teamId))
      .leftJoin(issue, eq(issue.id, ciWorkflowRuns.linkedIssueId))
      .where(and(...conditions))
      .orderBy(desc(ciWorkflowRuns.startedAt), desc(ciWorkflowRuns.updatedAt))
      .limit(limit),
    db
      .selectDistinct({ repository: ciWorkflowRuns.repository })
      .from(ciWorkflowRuns)
      .where(
        and(
          eq(ciWorkflowRuns.workspaceId, workspaceId),
          inArray(ciWorkflowRuns.projectId, readable),
        ),
      )
      .orderBy(asc(ciWorkflowRuns.repository)),
  ]);

  const runs: CiWorkflowRunView[] = rows.map((row) => {
    const pRef = projectRef({ id: row.teamId, slug: row.teamSlug }, row.projectKey);
    return {
      id: row.run.id,
      workspaceId: row.run.workspaceId,
      projectId: row.run.projectId,
      projectKey: row.projectKey,
      projectRef: pRef,
      projectName: row.projectName,
      provider: row.run.provider,
      repository: row.run.repository,
      externalRunId: row.run.externalRunId,
      workflowName: row.run.workflowName,
      branch: row.run.branch,
      commitSha: row.run.commitSha,
      prNumber: row.run.prNumber,
      status: row.run.status,
      htmlUrl: row.run.htmlUrl,
      errorExcerpt: row.run.errorExcerpt,
      linkedIssueId: row.run.linkedIssueId,
      linkedIssueIdentifier:
        row.linkedIssueSequenceNumber != null
          ? `${row.projectKey}-${row.linkedIssueSequenceNumber}`
          : null,
      linkedIssueTitle: row.linkedIssueTitle ?? null,
      linkedIssueProjectRef: row.linkedIssueSequenceNumber != null ? pRef : null,
      linkedIssueSequenceNumber: row.linkedIssueSequenceNumber ?? null,
      startedAt: row.run.startedAt ? row.run.startedAt.toISOString() : null,
      completedAt: row.run.completedAt ? row.run.completedAt.toISOString() : null,
      updatedAt: row.run.updatedAt.toISOString(),
    };
  });

  return {
    runs,
    repositories: repoRows.map((r) => r.repository),
  };
}

async function resolveRunAndConnection(
  workspaceId: number,
  user: AuthUser,
  runId: number,
): Promise<{ run: CiWorkflowRunRecord; connection: ProviderConnectionInput }> {
  await requireWorkspace(workspaceId, user.id);
  const [run] = await db
    .select()
    .from(ciWorkflowRuns)
    .where(and(eq(ciWorkflowRuns.id, runId), eq(ciWorkflowRuns.workspaceId, workspaceId)))
    .limit(1);

  if (!run) throw new HttpError(404, 'Workflow run not found');
  await assertPermission(run.projectId, user, 'work_items', 'edit');

  const [repoRow] = await db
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
        eq(gitManagedRepository.projectId, run.projectId),
        eq(gitManagedRepository.fullName, run.repository),
        eq(gitManagedRepository.status, 'connected'),
      ),
    )
    .limit(1);

  if (!repoRow) {
    throw new HttpError(404, 'Connected repository for this workflow run was not found');
  }

  const provider = repoRow.provider as GitProvider;
  assertSupportedCiActionsProvider(provider);
  return {
    run,
    connection: connectionOf({ ...repoRow, provider }),
  };
}

export async function rerunWorkspaceWorkflowRun(
  workspaceId: number,
  user: AuthUser,
  runId: number,
): Promise<{ ok: true; runId: number; status: string }> {
  const { run, connection } = await resolveRunAndConnection(workspaceId, user, runId);
  await rerunWorkflow(connection, run.repository, run.externalRunId);
  await db
    .update(ciWorkflowRuns)
    .set({ status: 'pending', completedAt: null, updatedAt: new Date() })
    .where(eq(ciWorkflowRuns.id, run.id));
  return { ok: true, runId: run.id, status: 'pending' };
}

export async function cancelWorkspaceWorkflowRun(
  workspaceId: number,
  user: AuthUser,
  runId: number,
): Promise<{ ok: true; runId: number; status: string }> {
  const { run, connection } = await resolveRunAndConnection(workspaceId, user, runId);
  await cancelWorkflow(connection, run.repository, run.externalRunId);
  await db
    .update(ciWorkflowRuns)
    .set({ status: 'canceled', completedAt: new Date(), updatedAt: new Date() })
    .where(eq(ciWorkflowRuns.id, run.id));
  return { ok: true, runId: run.id, status: 'canceled' };
}

export async function listWorkspaceAutoIssueRules(
  workspaceId: number,
  userId: string,
): Promise<CiAutoIssueRuleView[]> {
  await requireWorkspace(workspaceId, userId);
  const readable = await readableProjectIds(userId, [['work_items', 'read']]);
  if (readable.length === 0) return [];

  const rows = await db
    .select({
      rule: ciAutoIssueRules,
      projectKey: project.key,
      projectName: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
      agentUsername: aiAgent.username,
    })
    .from(ciAutoIssueRules)
    .innerJoin(project, eq(project.id, ciAutoIssueRules.projectId))
    .innerJoin(team, eq(team.id, project.teamId))
    .leftJoin(aiAgent, eq(aiAgent.id, ciAutoIssueRules.autoDelegateAgentId))
    .where(
      and(
        eq(ciAutoIssueRules.workspaceId, workspaceId),
        inArray(ciAutoIssueRules.projectId, readable),
      ),
    )
    .orderBy(asc(project.key), asc(ciAutoIssueRules.priority), asc(ciAutoIssueRules.id));

  return rows.map((row) => ({
    id: row.rule.id,
    workspaceId: row.rule.workspaceId,
    projectId: row.rule.projectId,
    projectKey: row.projectKey,
    projectRef: projectRef({ id: row.teamId, slug: row.teamSlug }, row.projectKey),
    projectName: row.projectName,
    teamId: row.teamId,
    workflowPattern: row.rule.workflowPattern,
    branchPattern: row.rule.branchPattern,
    enabled: row.rule.enabled,
    autoDelegateAgentId: row.rule.autoDelegateAgentId,
    autoDelegateAgentUsername: row.agentUsername ?? null,
    priority: row.rule.priority,
    createdAt: row.rule.createdAt.toISOString(),
    updatedAt: row.rule.updatedAt.toISOString(),
  }));
}

export interface CreateAutoIssueRuleInput {
  workflowPattern?: string;
  branchPattern?: string;
  enabled?: boolean;
  autoDelegateAgentId?: number | null;
  priority?: number;
}

async function assertValidRuleAgent(projectId: number, agentId: number | null | undefined) {
  if (agentId == null) return;
  const [agent] = await db
    .select({ id: aiAgent.id, userId: aiAgent.userId })
    .from(aiAgent)
    .where(eq(aiAgent.id, agentId))
    .limit(1);
  if (!agent) throw new HttpError(400, 'Selected auto-delegate agent was not found');
  if (!(await isProjectAgent(projectId, agent.userId))) {
    throw new HttpError(400, 'Auto-delegate agent must belong to this project');
  }
}

export async function createAutoIssueRule(
  projectKey: string,
  user: AuthUser,
  input: CreateAutoIssueRuleInput,
): Promise<CiAutoIssueRuleView> {
  const found = await findProjectByRef(projectKey, user.id);
  if (!found) throw new HttpError(404, 'Project not found');
  await assertPermission(found.project.id, user, 'work_items', 'edit');
  await assertValidRuleAgent(found.project.id, input.autoDelegateAgentId);

  const workflowPattern = input.workflowPattern?.trim() || '*';
  const branchPattern = input.branchPattern?.trim() || 'main';
  const priority = input.priority ?? 1;
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
    throw new HttpError(400, 'Priority must be an integer between 0 and 4');
  }

  const [created] = await db
    .insert(ciAutoIssueRules)
    .values({
      workspaceId: found.project.workspaceId,
      projectId: found.project.id,
      workflowPattern,
      branchPattern,
      enabled: input.enabled ?? true,
      autoDelegateAgentId: input.autoDelegateAgentId ?? null,
      priority,
    })
    .returning();

  const [agent] =
    created!.autoDelegateAgentId != null
      ? await db
          .select({ username: aiAgent.username })
          .from(aiAgent)
          .where(eq(aiAgent.id, created!.autoDelegateAgentId))
          .limit(1)
      : [];

  return {
    id: created!.id,
    workspaceId: created!.workspaceId,
    projectId: created!.projectId,
    projectKey: found.project.key,
    projectRef: found.project.ref,
    projectName: found.project.name,
    teamId: found.project.teamId,
    workflowPattern: created!.workflowPattern,
    branchPattern: created!.branchPattern,
    enabled: created!.enabled,
    autoDelegateAgentId: created!.autoDelegateAgentId,
    autoDelegateAgentUsername: agent?.username ?? null,
    priority: created!.priority,
    createdAt: created!.createdAt.toISOString(),
    updatedAt: created!.updatedAt.toISOString(),
  };
}

export interface UpdateAutoIssueRuleInput {
  workflowPattern?: string;
  branchPattern?: string;
  enabled?: boolean;
  autoDelegateAgentId?: number | null;
  priority?: number;
}

export async function updateAutoIssueRule(
  ruleId: number,
  user: AuthUser,
  patch: UpdateAutoIssueRuleInput,
): Promise<CiAutoIssueRuleView> {
  const [existing] = await db
    .select({
      rule: ciAutoIssueRules,
      projectKey: project.key,
      projectName: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
    })
    .from(ciAutoIssueRules)
    .innerJoin(project, eq(project.id, ciAutoIssueRules.projectId))
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(ciAutoIssueRules.id, ruleId))
    .limit(1);

  if (!existing) throw new HttpError(404, 'Auto-issue rule not found');
  await assertPermission(existing.rule.projectId, user, 'work_items', 'edit');

  if (patch.autoDelegateAgentId !== undefined) {
    await assertValidRuleAgent(existing.rule.projectId, patch.autoDelegateAgentId);
  }
  if (
    patch.priority !== undefined &&
    (!Number.isInteger(patch.priority) || patch.priority < 0 || patch.priority > 4)
  ) {
    throw new HttpError(400, 'Priority must be an integer between 0 and 4');
  }

  const [updated] = await db
    .update(ciAutoIssueRules)
    .set({
      workflowPattern:
        patch.workflowPattern !== undefined
          ? patch.workflowPattern.trim() || '*'
          : existing.rule.workflowPattern,
      branchPattern:
        patch.branchPattern !== undefined
          ? patch.branchPattern.trim() || '*'
          : existing.rule.branchPattern,
      enabled: patch.enabled ?? existing.rule.enabled,
      autoDelegateAgentId:
        patch.autoDelegateAgentId !== undefined
          ? patch.autoDelegateAgentId
          : existing.rule.autoDelegateAgentId,
      priority: patch.priority ?? existing.rule.priority,
      updatedAt: new Date(),
    })
    .where(eq(ciAutoIssueRules.id, ruleId))
    .returning();

  const [agent] =
    updated!.autoDelegateAgentId != null
      ? await db
          .select({ username: aiAgent.username })
          .from(aiAgent)
          .where(eq(aiAgent.id, updated!.autoDelegateAgentId))
          .limit(1)
      : [];

  return {
    id: updated!.id,
    workspaceId: updated!.workspaceId,
    projectId: updated!.projectId,
    projectKey: existing.projectKey,
    projectRef: projectRef({ id: existing.teamId, slug: existing.teamSlug }, existing.projectKey),
    projectName: existing.projectName,
    teamId: existing.teamId,
    workflowPattern: updated!.workflowPattern,
    branchPattern: updated!.branchPattern,
    enabled: updated!.enabled,
    autoDelegateAgentId: updated!.autoDelegateAgentId,
    autoDelegateAgentUsername: agent?.username ?? null,
    priority: updated!.priority,
    createdAt: updated!.createdAt.toISOString(),
    updatedAt: updated!.updatedAt.toISOString(),
  };
}

export async function deleteAutoIssueRule(
  ruleId: number,
  user: AuthUser,
): Promise<{ ok: true; id: number }> {
  const [existing] = await db
    .select({ id: ciAutoIssueRules.id, projectId: ciAutoIssueRules.projectId })
    .from(ciAutoIssueRules)
    .where(eq(ciAutoIssueRules.id, ruleId))
    .limit(1);

  if (!existing) throw new HttpError(404, 'Auto-issue rule not found');
  await assertPermission(existing.projectId, user, 'work_items', 'edit');

  await db.delete(ciAutoIssueRules).where(eq(ciAutoIssueRules.id, ruleId));
  return { ok: true, id: ruleId };
}
