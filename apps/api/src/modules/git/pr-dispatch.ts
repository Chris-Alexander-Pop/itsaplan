import { aiAgent, db, team, user } from '@repo/db';
import { ciWorkflowRuns } from '@repo/db/dev-intel';
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import { assertPermission, type AuthUser } from '#shared/access';
import { HttpError } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { enqueueAgentRun } from '#modules/agents/core/run-queue';
import { runOrigin } from '#modules/agents/core/run-initiator';
import { isTriggerableBy } from '#modules/agents/core/service';
import { harnessModelsOf, normalizeModelId } from '#modules/agents/core/run-model';
import {
  getAgentExecutionDefault,
  getAgentExecutionDefaultsMap,
  setRunExecutionMode,
  type ExecutionMode,
} from '#modules/agents/runner/execution-mode';
import { getWorkspacePullRequestDetail } from './pulls-service';
import type {
  PullRequestComment,
  PullRequestDetail,
  PullRequestReview,
} from './pulls-provider';

export type PrDispatchMode = 'review' | 'fix';

export type RunnerPresenceState = 'push' | 'online' | 'offline' | 'never' | null;

export const DEFAULT_MAX_DIFF_CHARS = 12_000;
export const DEFAULT_MAX_DESCRIPTION_CHARS = 2_500;
export const DEFAULT_MAX_CI_EXCERPT_CHARS = 2_000;
export const DEFAULT_MAX_COMMENTS = 20;

export interface PrDispatchPromptOptions {
  maxDiffChars?: number;
  maxDescriptionChars?: number;
  maxExcerptChars?: number;
  maxComments?: number;
  extraInstructions?: string | null;
}

export interface FailedCiRunContext {
  workflowName: string;
  externalRunId?: string | null;
  status?: string;
  branch?: string | null;
  commitSha?: string | null;
  htmlUrl?: string | null;
  errorExcerpt?: string | null;
}

export interface DispatchPrInput {
  agentId: number;
  model?: string | null;
  executionMode?: ExecutionMode;
  harness?: string | null;
  extraInstructions?: string | null;
}

export interface DispatchPrResult {
  runId: number;
  agentId: number;
  projectId: number;
  projectRef: string;
  mode: PrDispatchMode;
  executionMode: ExecutionMode;
  harness: string | null;
  prNumber: number;
}

export interface DispatchAgentOption {
  id: number;
  teamId: number;
  teamName: string;
  username: string;
  name: string;
  kind: 'external' | 'internal';
  model: string | null;
  harnessModels: string[];
  executionMode: ExecutionMode;
  harness: string | null;
  runnerState: RunnerPresenceState;
}

export function truncateText(
  input: string,
  maxChars: number,
  label = 'content',
): { text: string; truncated: boolean } {
  if (maxChars <= 0) return { text: '', truncated: input.length > 0 };
  if (input.length <= maxChars) return { text: input, truncated: false };
  const omitted = input.length - maxChars;
  return {
    text: `${input.slice(0, maxChars)}\n... [${label} truncated: ${omitted} more characters omitted]`,
    truncated: true,
  };
}

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 12) : 'unknown';
}

function formatChangedFilesSummary(prDetail: PullRequestDetail): string {
  if (prDetail.files.length === 0) return '_No file list available._';
  return prDetail.files
    .map((file) => {
      const renamePart =
        file.status === 'renamed' && file.previousFilename ? ` (from \`${file.previousFilename}\`)` : '';
      return `- \`${file.filename}\`${renamePart} [${file.status}] (+${file.additions} / -${file.deletions})`;
    })
    .join('\n');
}

function buildDiffExcerpt(prDetail: PullRequestDetail, maxDiffChars: number): string {
  const patchedFiles = prDetail.files.filter((file) => file.patch && file.patch.trim().length > 0);
  if (patchedFiles.length === 0) {
    return '_No unified diff patches returned by the provider; inspect the branch diff directly in your checkout._';
  }

  const sections: string[] = [];
  let usedChars = 0;
  let omittedFiles = 0;
  let truncated = false;

  for (let i = 0; i < patchedFiles.length; i++) {
    const file = patchedFiles[i]!;
    const header = `--- ${file.filename} (${file.status}, +${file.additions}/-${file.deletions}) ---\n`;
    const section = `${header}${file.patch!}\n`;
    const remaining = maxDiffChars - usedChars;

    if (remaining <= 0) {
      omittedFiles = patchedFiles.length - i;
      truncated = true;
      break;
    }

    if (section.length <= remaining) {
      sections.push(section);
      usedChars += section.length;
    } else {
      const bodyBudget = Math.max(0, remaining - header.length);
      if (bodyBudget > 0) {
        sections.push(`${header}${file.patch!.slice(0, bodyBudget)}\n`);
      }
      omittedFiles = patchedFiles.length - i - (bodyBudget > 0 ? 1 : 0);
      truncated = true;
      break;
    }
  }

  let output = `\`\`\`diff\n${sections.join('\n').trimEnd()}\n\`\`\``;
  if (truncated) {
    const extraNote =
      omittedFiles > 0 ? ` (${omittedFiles} additional file patch${omittedFiles === 1 ? '' : 'es'} omitted)` : '';
    output += `\n\n_Diff excerpt truncated at ${maxDiffChars} characters${extraNote}. Run \`git diff ${prDetail.pullRequest.baseBranch}...${prDetail.pullRequest.headBranch}\` in the checkout for the full diff._`;
  }
  return output;
}

function appendExtraInstructions(sections: string[], extraInstructions: string | null | undefined): void {
  const extra = extraInstructions?.trim();
  if (!extra) return;
  sections.push('## Additional Instructions', extra);
}

/**
 * Builds a structured PR review prompt for an AI/external agent.
 */
export function buildPrReviewPrompt(
  prDetail: PullRequestDetail,
  opts: PrDispatchPromptOptions = {},
): string {
  const pr = prDetail.pullRequest;
  const maxDiffChars = opts.maxDiffChars ?? DEFAULT_MAX_DIFF_CHARS;
  const maxDescriptionChars = opts.maxDescriptionChars ?? DEFAULT_MAX_DESCRIPTION_CHARS;

  const metaLines = [
    `- **Repository:** \`${pr.repositoryFullName}\``,
    `- **Pull Request:** #${pr.number} — ${pr.title}`,
    `- **Branches:** \`${pr.headBranch}\` -> \`${pr.baseBranch}\``,
    `- **Head SHA:** \`${shortSha(pr.headSha)}\``,
    `- **Author:** @${pr.author.login}`,
    `- **Diff stats:** ${pr.changedFiles} file${pr.changedFiles === 1 ? '' : 's'} changed (+${pr.additions} / -${pr.deletions})`,
    `- **CI status:** ${pr.ciStatus}`,
    `- **Review state:** ${pr.reviewDecision}`,
    pr.htmlUrl ? `- **URL:** ${pr.htmlUrl}` : null,
  ].filter((line): line is string => line !== null);

  const sections: string[] = [
    `# Code Review Task: ${pr.repositoryFullName} PR #${pr.number}`,
    '',
    'Review the pull request below by inspecting the local checkout and the diff excerpt.',
    '',
    '## Pull Request Metadata',
    metaLines.join('\n'),
  ];

  if (pr.body.trim()) {
    const desc = truncateText(pr.body.trim(), maxDescriptionChars, 'PR description');
    sections.push('', '## Description', desc.text);
  }

  sections.push('', '## Changed Files', formatChangedFilesSummary(prDetail));
  sections.push('', '## Diff Excerpt', buildDiffExcerpt(prDetail, maxDiffChars));

  sections.push(
    '',
    '## Review Rubric',
    'Evaluate the changes thoroughly for:',
    '1. **Bugs & Correctness:** Logic errors, broken invariants, race conditions, null/undefined handling, regressions.',
    '2. **Security:** Auth/permission gaps, injection risks, secret exposure, unsafe input handling, SSRF/XSS.',
    '3. **Edge Cases:** Boundary values, empty states, error paths, partial failures, idempotency.',
    '4. **Tests & Verification:** Missing or brittle tests, untested failure paths, type/lint issues.',
    '',
    '## Instructions & Expected Output',
    `- Check out or inspect \`${pr.headBranch}\` (commit \`${shortSha(pr.headSha)}\`) against \`${pr.baseBranch}\` to verify surrounding context not shown in the excerpt.`,
    '- Do **not** push changes or merge the PR.',
    '- Return a structured review containing:',
    '  1. **Verdict:** Exactly one of `APPROVE`, `REQUEST_CHANGES`, or `COMMENT`.',
    '  2. **Summary:** 2-4 sentences summarizing overall risk and quality.',
    '  3. **Actionable Feedback:** Specific findings ordered by severity, citing `path:line`, explaining the issue, and proposing a concrete fix.',
    '  4. **Test / Follow-up Notes:** Gaps in test coverage or verification you recommend.',
  );

  appendExtraInstructions(sections, opts.extraInstructions);
  return sections.join('\n').trim();
}

function extractActiveChangeRequestReviews(reviews: PullRequestReview[]): PullRequestReview[] {
  // Latest decisive review per author determines whether their change request is still active.
  const latestDecisive = new Map<string, PullRequestReview>();
  for (const review of reviews) {
    if (
      review.state === 'APPROVED' ||
      review.state === 'CHANGES_REQUESTED' ||
      review.state === 'DISMISSED'
    ) {
      const prev = latestDecisive.get(review.author.login);
      if (!prev || Date.parse(review.submittedAt) >= Date.parse(prev.submittedAt)) {
        latestDecisive.set(review.author.login, review);
      }
    }
  }
  return [...latestDecisive.values()].filter((review) => review.state === 'CHANGES_REQUESTED');
}

function extractActionableComments(
  comments: PullRequestComment[],
  maxComments: number,
): PullRequestComment[] {
  const nonEmpty = comments.filter((comment) => comment.body.trim().length > 0);
  // Prioritize inline review comments over general issue comments, keeping chronological order.
  const inline = nonEmpty.filter((comment) => comment.kind === 'review_comment');
  const general = nonEmpty.filter((comment) => comment.kind === 'issue_comment');
  return [...inline, ...general].slice(0, maxComments);
}

/**
 * Selects only workflows whose most recent recorded run is in the 'failed' state.
 */
export function selectLatestFailedCiRuns<
  T extends { workflowName: string; status: string },
>(runs: T[]): T[] {
  const seen = new Set<string>();
  const failed: T[] = [];
  for (const run of runs) {
    const key = run.workflowName.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (run.status === 'failed') {
      failed.push(run);
    }
  }
  return failed;
}

/**
 * Builds a focused CI & review fix-up prompt for an AI/external agent.
 */
export function buildPrFixPrompt(
  prDetail: PullRequestDetail,
  failedCiRuns: FailedCiRunContext[] = [],
  opts: PrDispatchPromptOptions = {},
): string {
  const pr = prDetail.pullRequest;
  const maxExcerptChars = opts.maxExcerptChars ?? DEFAULT_MAX_CI_EXCERPT_CHARS;
  const maxComments = opts.maxComments ?? DEFAULT_MAX_COMMENTS;

  const metaLines = [
    `- **Repository:** \`${pr.repositoryFullName}\``,
    `- **Pull Request:** #${pr.number} — ${pr.title}`,
    `- **Branch to update:** \`${pr.headBranch}\` (targets \`${pr.baseBranch}\`)`,
    `- **Head SHA:** \`${shortSha(pr.headSha)}\``,
    `- **CI status:** ${pr.ciStatus}`,
    `- **Review state:** ${pr.reviewDecision}`,
    pr.htmlUrl ? `- **URL:** ${pr.htmlUrl}` : null,
  ].filter((line): line is string => line !== null);

  const sections: string[] = [
    `# PR Fix-Up Task: ${pr.repositoryFullName} PR #${pr.number}`,
    '',
    `Fix the unresolved review feedback and/or failing CI checks for PR #${pr.number} on branch \`${pr.headBranch}\`.`,
    '',
    '## Pull Request Metadata',
    metaLines.join('\n'),
  ];

  // Failing CI runs (enriched from ciWorkflowRuns + any failing PR checks not covered).
  const seenWorkflows = new Set<string>();
  const ciBlocks: string[] = [];

  for (const run of failedCiRuns) {
    const name = run.workflowName.trim() || 'CI workflow';
    seenWorkflows.add(name.toLowerCase());
    const headerParts = [`### ${name}`];
    const details: string[] = [];
    if (run.externalRunId) details.push(`Run #${run.externalRunId}`);
    if (run.commitSha) details.push(`commit \`${shortSha(run.commitSha)}\``);
    if (run.htmlUrl) details.push(`[logs](${run.htmlUrl})`);
    if (details.length > 0) headerParts.push(details.join(' · '));

    const excerpt = run.errorExcerpt?.trim();
    if (excerpt) {
      const truncated = truncateText(excerpt, maxExcerptChars, 'CI error excerpt');
      ciBlocks.push(`${headerParts.join('\n')}\n\n\`\`\`text\n${truncated.text}\n\`\`\``);
    } else {
      ciBlocks.push(`${headerParts.join('\n')}\n\n_No log excerpt captured; rerun locally or inspect the link above._`);
    }
  }

  for (const check of prDetail.checks) {
    if (check.status !== 'failure') continue;
    if (seenWorkflows.has(check.name.trim().toLowerCase())) continue;
    seenWorkflows.add(check.name.trim().toLowerCase());
    const conclusion = check.conclusion ? ` (${check.conclusion})` : '';
    const link = check.url ? ` — [details](${check.url})` : '';
    ciBlocks.push(`- **${check.name}**${conclusion}${link}`);
  }

  if (ciBlocks.length > 0) {
    sections.push('', '## Failing CI Checks', ciBlocks.join('\n\n'));
  }

  // Unresolved REQUEST_CHANGES reviews.
  const activeChangeRequests = extractActiveChangeRequestReviews(prDetail.reviews);
  if (activeChangeRequests.length > 0) {
    const reviewLines = activeChangeRequests.map((review) => {
      const body = review.body.trim()
        ? truncateText(review.body.trim(), maxExcerptChars, 'review body').text
        : '_No summary text provided._';
      return `### @${review.author.login} (CHANGES_REQUESTED)\n${body}`;
    });
    sections.push('', '## Unresolved Change Requests', reviewLines.join('\n\n'));
  }

  // Actionable review / PR comments.
  const actionableComments = extractActionableComments(prDetail.comments, maxComments);
  if (actionableComments.length > 0) {
    const commentLines = actionableComments.map((comment) => {
      const location = comment.path
        ? ` on \`${comment.path}${comment.line != null ? `:${comment.line}` : ''}\``
        : '';
      const body = truncateText(comment.body.trim(), 1_000, 'comment').text;
      return `- **@${comment.author.login}**${location}:\n  ${body.replace(/\n/g, '\n  ')}`;
    });
    sections.push('', '## Review Comments', commentLines.join('\n'));
  }

  if (
    ciBlocks.length === 0 &&
    activeChangeRequests.length === 0 &&
    actionableComments.length === 0
  ) {
    sections.push(
      '',
      '## Context',
      '_No failing CI runs or explicit change requests were captured automatically. Inspect the branch, run tests, and review the PR thread before making targeted fixes._',
    );
  }

  sections.push(
    '',
    '## Required Workflow',
    `1. Check out \`${pr.headBranch}\` and pull the latest commits.`,
    '2. Investigate each failing CI check and review item listed above.',
    '3. Apply minimal, targeted fixes that resolve the root causes without unrelated refactoring.',
    '4. Run the relevant tests, typechecks, and linters locally to confirm everything passes.',
    `5. Commit your changes with a clear message referencing PR #${pr.number} and push updates to \`${pr.headBranch}\`.`,
    '6. Summarize what you fixed, verification commands run, and any remaining questions or blockers.',
  );

  appendExtraInstructions(sections, opts.extraInstructions);
  return sections.join('\n').trim();
}

const runnerPresence = sql<RunnerPresenceState>`CASE
  WHEN ${aiAgent.kind} = 'internal' THEN NULL
  WHEN ${aiAgent.invocationUrl} IS NOT NULL THEN 'push'
  WHEN ${aiAgent.lastSeenAt} IS NULL THEN 'never'
  WHEN ${aiAgent.lastSeenAt} > now() - interval '90 seconds' THEN 'online'
  ELSE 'offline' END`;

function authUserOf(userOrId: AuthUser | string): AuthUser {
  return typeof userOrId === 'string' ? { id: userOrId } : userOrId;
}

async function requireWorkspace(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }
}

async function findWorkspaceAgent(workspaceId: number, agentId: number, actorUserId: string) {
  const [agent] = await db
    .select({
      id: aiAgent.id,
      teamId: aiAgent.teamId,
      kind: aiAgent.kind,
      runnerScope: aiAgent.runnerScope,
      ownerUserId: aiAgent.ownerUserId,
      username: aiAgent.username,
    })
    .from(aiAgent)
    .innerJoin(team, eq(team.id, aiAgent.teamId))
    .where(and(eq(aiAgent.id, agentId), eq(team.workspaceId, workspaceId)))
    .limit(1);

  if (!agent) {
    throw new HttpError(404, 'Agent not found in this workspace');
  }
  if (!isTriggerableBy(agent, actorUserId)) {
    throw new HttpError(403, 'This agent only takes tasks from its owner');
  }
  return agent;
}

/**
 * Lists available AI/external agents in the workspace for PR review/fix dispatch.
 */
export async function listWorkspaceDispatchAgents(
  workspaceId: number,
  userId: string,
): Promise<DispatchAgentOption[]> {
  await requireWorkspace(workspaceId, userId);

  const rows = await db
    .select({
      id: aiAgent.id,
      teamId: aiAgent.teamId,
      teamName: team.name,
      username: aiAgent.username,
      name: user.name,
      kind: aiAgent.kind,
      model: aiAgent.model,
      harnessModels: aiAgent.harnessModels,
      runnerScope: aiAgent.runnerScope,
      ownerUserId: aiAgent.ownerUserId,
      runnerState: runnerPresence,
    })
    .from(aiAgent)
    .innerJoin(team, eq(team.id, aiAgent.teamId))
    .innerJoin(user, eq(user.id, aiAgent.userId))
    .where(eq(team.workspaceId, workspaceId))
    .orderBy(asc(aiAgent.username), asc(aiAgent.id));

  const triggerable = rows.filter((row) => isTriggerableBy(row, userId));
  const defaults = await getAgentExecutionDefaultsMap(triggerable.map((row) => row.id));

  return triggerable.map((row) => {
    const executionDefault = defaults.get(row.id);
    return {
      id: row.id,
      teamId: row.teamId,
      teamName: row.teamName,
      username: row.username,
      name: row.name,
      kind: row.kind === 'external' ? 'external' : 'internal',
      model: normalizeModelId(row.model),
      harnessModels: harnessModelsOf(row.harnessModels),
      executionMode: executionDefault?.executionMode ?? 'headless',
      harness: executionDefault?.harness ?? null,
      runnerState: row.runnerState,
    };
  });
}

async function enqueuePrDispatchRun(input: {
  workspaceId: number;
  repositoryId: number;
  prNumber: number;
  user: AuthUser;
  mode: PrDispatchMode;
  dispatch: DispatchPrInput;
}): Promise<DispatchPrResult> {
  const { workspaceId, repositoryId, prNumber, user: authUser, mode, dispatch } = input;
  await requireWorkspace(workspaceId, authUser.id);

  const [detail, agent] = await Promise.all([
    getWorkspacePullRequestDetail(workspaceId, authUser, repositoryId, prNumber),
    findWorkspaceAgent(workspaceId, dispatch.agentId, authUser.id),
  ]);

  await assertPermission(detail.pullRequest.projectId, authUser, 'work_items', 'edit');

  let prompt: string;
  if (mode === 'review') {
    prompt = buildPrReviewPrompt(detail, { extraInstructions: dispatch.extraInstructions });
  } else {
    const branch = detail.pullRequest.headBranch?.trim() || null;
    const matchCondition = branch
      ? or(eq(ciWorkflowRuns.prNumber, prNumber), eq(ciWorkflowRuns.branch, branch))
      : eq(ciWorkflowRuns.prNumber, prNumber);

    const recentRuns = await db
      .select({
        workflowName: ciWorkflowRuns.workflowName,
        externalRunId: ciWorkflowRuns.externalRunId,
        status: ciWorkflowRuns.status,
        branch: ciWorkflowRuns.branch,
        commitSha: ciWorkflowRuns.commitSha,
        htmlUrl: ciWorkflowRuns.htmlUrl,
        errorExcerpt: ciWorkflowRuns.errorExcerpt,
      })
      .from(ciWorkflowRuns)
      .where(
        and(
          eq(ciWorkflowRuns.workspaceId, workspaceId),
          eq(ciWorkflowRuns.repository, detail.pullRequest.repositoryFullName),
          matchCondition,
        ),
      )
      .orderBy(desc(ciWorkflowRuns.updatedAt))
      .limit(25);

    const failedRuns = selectLatestFailedCiRuns(recentRuns);
    prompt = buildPrFixPrompt(detail, failedRuns, {
      extraInstructions: dispatch.extraInstructions,
    });
  }

  const origin = await runOrigin(authUser.id);
  const runId = await enqueueAgentRun({
    agentId: agent.id,
    projectId: detail.pullRequest.projectId,
    issueId: null,
    sourceActivityId: null,
    ...origin,
    prompt,
    trigger: 'manual',
    ...(dispatch.model !== undefined ? { model: dispatch.model } : {}),
  });

  const agentDefault = await getAgentExecutionDefault(agent.id);
  let executionMode: ExecutionMode = dispatch.executionMode ?? agentDefault?.executionMode ?? 'headless';
  let harness: string | null =
    dispatch.harness !== undefined ? (dispatch.harness?.trim() || null) : (agentDefault?.harness ?? null);

  if (dispatch.executionMode !== undefined || dispatch.harness !== undefined) {
    const saved = await setRunExecutionMode(
      runId,
      agent.id,
      executionMode,
      dispatch.harness,
    );
    executionMode = saved.executionMode;
    harness = saved.harness;
  }

  return {
    runId,
    agentId: agent.id,
    projectId: detail.pullRequest.projectId,
    projectRef: detail.pullRequest.projectRef,
    mode,
    executionMode,
    harness,
    prNumber,
  };
}

/**
 * Dispatches a PR review run to a workspace agent.
 */
export async function dispatchPrReview(
  workspaceId: number,
  repositoryId: number,
  prNumber: number,
  userOrId: AuthUser | string,
  input: DispatchPrInput,
): Promise<DispatchPrResult> {
  return enqueuePrDispatchRun({
    workspaceId,
    repositoryId,
    prNumber,
    user: authUserOf(userOrId),
    mode: 'review',
    dispatch: input,
  });
}

/**
 * Dispatches a CI/review fix-up run to a workspace agent.
 */
export async function dispatchPrFix(
  workspaceId: number,
  repositoryId: number,
  prNumber: number,
  userOrId: AuthUser | string,
  input: DispatchPrInput,
): Promise<DispatchPrResult> {
  return enqueuePrDispatchRun({
    workspaceId,
    repositoryId,
    prNumber,
    user: authUserOf(userOrId),
    mode: 'fix',
    dispatch: input,
  });
}
