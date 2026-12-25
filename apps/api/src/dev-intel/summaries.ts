import {
  agentRun,
  db,
  integrationCredential,
  issue,
  issueDevelopmentLink,
  issueStatus,
  project,
  team,
} from '@repo/db';
import { beadsIssueLinks, repoTelemetryEvents } from '@repo/db/dev-intel';
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm';
import { assertPermission, readableProjectIds } from '#shared/access';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { projectRef } from '#modules/teams/ref';
import { getCredentialSecret } from '#modules/agents/integrations/service';
import { AI_PROVIDERS } from '#modules/agents/integrations/llm-providers';
import { getProviderConfig } from '@mastra/core/llm';
import { readyQueue } from './metrics';
import { getWorkspaceProjectMeta, saveProjectSummary, type ProjectMetaDTO } from './project-meta';

const SEVEN_DAYS_MS = 7 * 86_400_000;
const MAX_SUBJECTS = 5;
const MAX_CLOSED = 5;
const MAX_PRS = 5;
const MAX_NEXT_TASKS = 3;
const LLM_TIMEOUT_MS = 8_000;

export type RepoSummaryCommitDigest = {
  count: number;
  insertions: number;
  deletions: number;
  topSubjects: string[];
};

export type RepoSummaryClosedItem = {
  issueId: number;
  identifier: string;
  title: string;
  beadId: string | null;
  closedAt: string;
};

export type RepoSummaryPrItem = {
  number: number | null;
  title: string;
  state: string;
  url: string | null;
  sourceBranch: string | null;
  updatedAt: string;
};

export type RepoSummaryAgentRun = {
  id: number;
  status: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type RepoSummaryNextTask = {
  issueId: number;
  identifier: string;
  title: string;
  projectRef: string;
  sequenceNumber: number;
  beadId: string | null;
  claimCommand: string | null;
  score: number;
  rankReasons: string[];
};

export type RepoSummary = {
  projectId: number;
  projectName: string;
  projectRef: string;
  sourceKey: string;
  generatedAt: string;
  generationMode: 'deterministic' | 'llm';
  latestWorkText: string;
  whatsNextText: string;
  commits7d: RepoSummaryCommitDigest;
  recentlyClosed: {
    count: number;
    items: RepoSummaryClosedItem[];
  };
  prs: {
    openCount: number;
    mergedCount7d: number;
    items: RepoSummaryPrItem[];
  };
  lastAgentRun: RepoSummaryAgentRun | null;
  nextTasks: RepoSummaryNextTask[];
};

export type RepoSummaryCommitInput = {
  occurredAt: Date;
  summary: string | null;
  insertions: number | null;
  deletions: number | null;
};

export type RepoSummaryClosedInput = {
  issueId: number;
  identifier: string;
  title: string;
  beadId: string | null;
  closedAt: Date;
};

export type RepoSummaryPrInput = {
  number: number | null;
  title: string;
  state: string;
  url: string | null;
  sourceBranch: string | null;
  updatedAt: Date;
};

export type RepoSummaryAgentRunInput = {
  id: number;
  status: string;
  lastError: string | null;
  createdAt: Date;
  finishedAt: Date | null;
};

export type RepoSummaryInput = {
  projectId: number;
  projectName: string;
  projectRef: string;
  commits: RepoSummaryCommitInput[];
  closedIssues: RepoSummaryClosedInput[];
  prs: RepoSummaryPrInput[];
  lastAgentRun: RepoSummaryAgentRunInput | null;
  nextTasks: RepoSummaryNextTask[];
  now?: Date;
};

export type RepoSummaryWithMeta = {
  projectId: number;
  projectRef: string;
  projectName: string;
  teamId: number;
  priority: number;
  deadlineAt: string | null;
  groupName: string | null;
  tags: string[];
  isPinned: boolean;
  summary: RepoSummary;
};

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return count === 1 ? singular : pluralWord;
}

function firstLine(value: string | null | undefined): string {
  if (!value) return '';
  return value.split('\n')[0]?.trim() ?? '';
}

function computeSourceKey(input: RepoSummaryInput): string {
  const latestCommit = input.commits
    .map((c) => c.occurredAt.getTime())
    .reduce((max, t) => (t > max ? t : max), 0);
  const latestClosed = input.closedIssues
    .map((c) => c.closedAt.getTime())
    .reduce((max, t) => (t > max ? t : max), 0);
  const latestPr = input.prs
    .map((p) => p.updatedAt.getTime())
    .reduce((max, t) => (t > max ? t : max), 0);
  const latestRun = input.lastAgentRun
    ? (input.lastAgentRun.finishedAt ?? input.lastAgentRun.createdAt).getTime()
    : 0;
  const topTaskSig = [...input.nextTasks]
    .sort((a, b) => b.score - a.score || a.issueId - b.issueId)
    .slice(0, MAX_NEXT_TASKS)
    .map((task) => `${task.issueId}:${task.score.toFixed(1)}`)
    .join(',');
  return `v1|c:${input.commits.length}@${latestCommit}|i:${input.closedIssues.length}@${latestClosed}|p:${input.prs.length}@${latestPr}|r:${input.lastAgentRun?.id ?? 0}:${input.lastAgentRun?.status ?? 'none'}@${latestRun}|n:${topTaskSig}`;
}

export function buildDeterministicRepoSummary(input: RepoSummaryInput): RepoSummary {
  const now = input.now ?? new Date();
  const cutoffMs = now.getTime() - SEVEN_DAYS_MS;

  const recentCommits = [...input.commits]
    .filter((c) => c.occurredAt.getTime() >= cutoffMs)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());

  let insertions = 0;
  let deletions = 0;
  const topSubjects: string[] = [];
  for (const commit of recentCommits) {
    insertions += commit.insertions ?? 0;
    deletions += commit.deletions ?? 0;
    const subject = firstLine(commit.summary);
    if (subject && topSubjects.length < MAX_SUBJECTS && !topSubjects.includes(subject)) {
      topSubjects.push(subject);
    }
  }

  const recentClosed = [...input.closedIssues]
    .filter((item) => item.closedAt.getTime() >= cutoffMs)
    .sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime());

  const sortedPrs = [...input.prs].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const openPrCount = sortedPrs.filter((pr) => pr.state === 'open').length;
  const mergedPrCount7d = sortedPrs.filter(
    (pr) => pr.state === 'merged' && pr.updatedAt.getTime() >= cutoffMs,
  ).length;

  const rankedNextTasks = [...input.nextTasks]
    .sort((a, b) => b.score - a.score || a.issueId - b.issueId)
    .slice(0, MAX_NEXT_TASKS);

  const workParts: string[] = [];
  if (recentCommits.length > 0) {
    const delta =
      insertions > 0 || deletions > 0 ? ` (+${insertions}/-${deletions})` : '';
    workParts.push(`${recentCommits.length} ${plural(recentCommits.length, 'commit')}${delta}`);
  }
  if (recentClosed.length > 0) {
    workParts.push(`${recentClosed.length} closed ${plural(recentClosed.length, 'issue')}`);
  }
  if (mergedPrCount7d > 0 || openPrCount > 0) {
    const prFragments: string[] = [];
    if (mergedPrCount7d > 0) prFragments.push(`${mergedPrCount7d} merged`);
    if (openPrCount > 0) prFragments.push(`${openPrCount} open`);
    workParts.push(`${prFragments.join(', ')} PR${mergedPrCount7d + openPrCount === 1 ? '' : 's'}`);
  }

  let latestWorkText =
    workParts.length > 0
      ? `Last 7d: ${workParts.join(', ')}.`
      : 'No commits, closed issues, or PR activity recorded in the last 7 days.';

  if (topSubjects.length > 0) {
    latestWorkText += ` Latest: ${topSubjects.slice(0, 2).join('; ')}.`;
  }
  if (input.lastAgentRun) {
    latestWorkText += ` Last agent run: ${input.lastAgentRun.status}.`;
  }

  let whatsNextText: string;
  if (rankedNextTasks.length === 0) {
    whatsNextText = 'No unblocked ready tasks queued right now.';
  } else {
    const top = rankedNextTasks[0]!;
    const reason = top.rankReasons[0] ? ` (${top.rankReasons[0]})` : '';
    const extraCount = input.nextTasks.length - 1;
    const more = extraCount > 0 ? ` ${extraCount} more unblocked.` : '';
    whatsNextText = `Next up: ${top.identifier} ${top.title}${reason}.${more}`;
  }

  return {
    projectId: input.projectId,
    projectName: input.projectName,
    projectRef: input.projectRef,
    sourceKey: computeSourceKey(input),
    generatedAt: now.toISOString(),
    generationMode: 'deterministic',
    latestWorkText,
    whatsNextText,
    commits7d: {
      count: recentCommits.length,
      insertions,
      deletions,
      topSubjects,
    },
    recentlyClosed: {
      count: recentClosed.length,
      items: recentClosed.slice(0, MAX_CLOSED).map((item) => ({
        issueId: item.issueId,
        identifier: item.identifier,
        title: item.title,
        beadId: item.beadId,
        closedAt: iso(item.closedAt),
      })),
    },
    prs: {
      openCount: openPrCount,
      mergedCount7d: mergedPrCount7d,
      items: sortedPrs.slice(0, MAX_PRS).map((pr) => ({
        number: pr.number,
        title: pr.title,
        state: pr.state,
        url: pr.url,
        sourceBranch: pr.sourceBranch,
        updatedAt: iso(pr.updatedAt),
      })),
    },
    lastAgentRun: input.lastAgentRun
      ? {
          id: input.lastAgentRun.id,
          status: input.lastAgentRun.status,
          error: input.lastAgentRun.lastError ? input.lastAgentRun.lastError.slice(0, 240) : null,
          createdAt: iso(input.lastAgentRun.createdAt),
          finishedAt: input.lastAgentRun.finishedAt ? iso(input.lastAgentRun.finishedAt) : null,
        }
      : null,
    nextTasks: rankedNextTasks,
  };
}

function isCachedSummaryValid(raw: unknown, expectedSourceKey: string): raw is RepoSummary {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<RepoSummary>;
  return (
    candidate.sourceKey === expectedSourceKey &&
    typeof candidate.latestWorkText === 'string' &&
    typeof candidate.whatsNextText === 'string' &&
    (candidate.generationMode === 'deterministic' || candidate.generationMode === 'llm') &&
    typeof candidate.generatedAt === 'string' &&
    candidate.commits7d != null &&
    candidate.recentlyClosed != null &&
    candidate.prs != null &&
    Array.isArray(candidate.nextTasks)
  );
}

const AI_PROVIDER_KEYS = new Set(AI_PROVIDERS.map((p) => p.key));

async function synthesizeWithTeamLlm(teamId: number, summary: RepoSummary): Promise<string | null> {
  try {
    const creds = await db
      .select({
        id: integrationCredential.id,
        integrationKey: integrationCredential.integrationKey,
      })
      .from(integrationCredential)
      .where(eq(integrationCredential.teamId, teamId));

    const match = creds.find(
      (c) => AI_PROVIDER_KEYS.has(c.integrationKey) || c.integrationKey === 'openai-compatible',
    );
    if (!match) return null;

    const secret = await getCredentialSecret(match.id, teamId);
    const apiKey = secret?.config.apiKey ? String(secret.config.apiKey) : '';
    if (!apiKey) return null;

    const prompt = [
      `Write a concise 2-sentence engineering status summary for repository "${summary.projectName}".`,
      `Sentence 1: summarize the last 7 days of progress.`,
      `Sentence 2: recommend the highest-leverage next step.`,
      `Data:`,
      `- Commits (7d): ${summary.commits7d.count} (+${summary.commits7d.insertions}/-${summary.commits7d.deletions})`,
      summary.commits7d.topSubjects.length > 0
        ? `- Recent commits: ${summary.commits7d.topSubjects.join(' | ')}`
        : '- Recent commits: none',
      `- Closed issues (7d): ${summary.recentlyClosed.count}`,
      `- PRs: ${summary.prs.openCount} open, ${summary.prs.mergedCount7d} merged (7d)`,
      `- Last agent run: ${summary.lastAgentRun?.status ?? 'none'}`,
      summary.nextTasks.length > 0
        ? `- Top next task: ${summary.nextTasks[0]!.identifier} ${summary.nextTasks[0]!.title} (${summary.nextTasks[0]!.rankReasons.join(', ')})`
        : '- Top next task: none',
      `Return plain text only.`,
    ].join('\n');

    if (match.integrationKey === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-latest',
          max_tokens: 180,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      const text = data.content?.[0]?.text?.trim();
      return text || null;
    }

    const baseUrl =
      match.integrationKey === 'openai'
        ? 'https://api.openai.com/v1'
        : secret?.config.baseUrl
          ? String(secret.config.baseUrl).replace(/\/+$/, '')
          : getProviderConfig(match.integrationKey)?.url?.replace(/\/+$/, '');

    if (!baseUrl || baseUrl.includes('${')) return null;
    const model =
      match.integrationKey === 'openai'
        ? 'gpt-4o-mini'
        : secret?.config.model
          ? String(secret.config.model)
          : 'gpt-4o-mini';

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 180,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    return text || null;
  } catch {
    return null;
  }
}

type ProjectRowLite = {
  id: number;
  key: string;
  name: string;
  teamId: number;
  workspaceId: number;
  ref: string;
};

async function loadInputsForProjects(
  workspaceId: number,
  userId: string,
  projects: ProjectRowLite[],
  now: Date,
): Promise<Map<number, RepoSummaryInput>> {
  const projectIds = projects.map((p) => p.id);
  const since = new Date(now.getTime() - SEVEN_DAYS_MS);
  const projectKeyById = new Map(projects.map((p) => [p.id, p.key]));

  const [commitRows, closedRows, prRows, runRows, readyResult] = await Promise.all([
    db
      .select({
        projectId: repoTelemetryEvents.projectId,
        occurredAt: repoTelemetryEvents.occurredAt,
        summary: repoTelemetryEvents.summary,
        insertions: repoTelemetryEvents.insertions,
        deletions: repoTelemetryEvents.deletions,
      })
      .from(repoTelemetryEvents)
      .where(
        and(
          inArray(repoTelemetryEvents.projectId, projectIds),
          eq(repoTelemetryEvents.eventType, 'commit'),
          gte(repoTelemetryEvents.occurredAt, since),
        ),
      )
      .orderBy(desc(repoTelemetryEvents.occurredAt)),
    db
      .select({
        projectId: issue.projectId,
        issueId: issue.id,
        sequenceNumber: issue.sequenceNumber,
        title: issue.title,
        closedAt: issueStatus.enteredAt,
        beadId: beadsIssueLinks.beadId,
      })
      .from(issueStatus)
      .innerJoin(issue, eq(issue.id, issueStatus.issueId))
      .leftJoin(beadsIssueLinks, eq(beadsIssueLinks.issueId, issue.id))
      .where(
        and(
          inArray(issue.projectId, projectIds),
          eq(issueStatus.stateType, 'completed'),
          isNull(issueStatus.leftAt),
          gte(issueStatus.enteredAt, since),
        ),
      )
      .orderBy(desc(issueStatus.enteredAt)),
    db
      .select({
        projectId: issue.projectId,
        number: issueDevelopmentLink.number,
        title: issueDevelopmentLink.title,
        state: issueDevelopmentLink.state,
        url: issueDevelopmentLink.url,
        sourceBranch: issueDevelopmentLink.sourceBranch,
        updatedAt: issueDevelopmentLink.updatedAt,
      })
      .from(issueDevelopmentLink)
      .innerJoin(issue, eq(issue.id, issueDevelopmentLink.issueId))
      .where(
        and(
          inArray(issue.projectId, projectIds),
          eq(issueDevelopmentLink.kind, 'pull_request'),
        ),
      )
      .orderBy(desc(issueDevelopmentLink.updatedAt)),
    db
      .select({
        id: agentRun.id,
        projectId: agentRun.projectId,
        status: agentRun.status,
        lastError: agentRun.lastError,
        createdAt: agentRun.createdAt,
        finishedAt: agentRun.finishedAt,
      })
      .from(agentRun)
      .where(inArray(agentRun.projectId, projectIds))
      .orderBy(desc(agentRun.createdAt), desc(agentRun.id)),
    readyQueue(workspaceId, userId, { projectIds }),
  ]);

  const commitsByProject = new Map<number, RepoSummaryCommitInput[]>();
  for (const row of commitRows) {
    const list = commitsByProject.get(row.projectId) ?? [];
    list.push({
      occurredAt: row.occurredAt,
      summary: row.summary,
      insertions: row.insertions,
      deletions: row.deletions,
    });
    commitsByProject.set(row.projectId, list);
  }

  const closedByProject = new Map<number, RepoSummaryClosedInput[]>();
  for (const row of closedRows) {
    const key = projectKeyById.get(row.projectId) ?? '';
    const list = closedByProject.get(row.projectId) ?? [];
    list.push({
      issueId: row.issueId,
      identifier: `${key}-${row.sequenceNumber}`,
      title: row.title,
      beadId: row.beadId ?? null,
      closedAt: row.closedAt,
    });
    closedByProject.set(row.projectId, list);
  }

  const prsByProject = new Map<number, RepoSummaryPrInput[]>();
  for (const row of prRows) {
    const list = prsByProject.get(row.projectId) ?? [];
    list.push({
      number: row.number,
      title: row.title,
      state: row.state,
      url: row.url,
      sourceBranch: row.sourceBranch,
      updatedAt: row.updatedAt,
    });
    prsByProject.set(row.projectId, list);
  }

  const latestRunByProject = new Map<number, RepoSummaryAgentRunInput>();
  for (const row of runRows) {
    if (!latestRunByProject.has(row.projectId)) {
      latestRunByProject.set(row.projectId, row);
    }
  }

  const nextByProject = new Map<number, RepoSummaryNextTask[]>();
  for (const item of readyResult.items) {
    const list = nextByProject.get(item.projectId) ?? [];
    list.push({
      issueId: item.issueId,
      identifier: item.identifier,
      title: item.title,
      projectRef: item.projectRef,
      sequenceNumber: item.sequenceNumber,
      beadId: item.beadId,
      claimCommand: item.claimCommand,
      score: item.parts.score,
      rankReasons: item.rankReasons,
    });
    nextByProject.set(item.projectId, list);
  }

  const map = new Map<number, RepoSummaryInput>();
  for (const p of projects) {
    map.set(p.id, {
      projectId: p.id,
      projectName: p.name,
      projectRef: p.ref,
      commits: commitsByProject.get(p.id) ?? [],
      closedIssues: closedByProject.get(p.id) ?? [],
      prs: prsByProject.get(p.id) ?? [],
      lastAgentRun: latestRunByProject.get(p.id) ?? null,
      nextTasks: nextByProject.get(p.id) ?? [],
      now,
    });
  }
  return map;
}

function attachMeta(p: ProjectRowLite, meta: ProjectMetaDTO | undefined, summary: RepoSummary): RepoSummaryWithMeta {
  return {
    projectId: p.id,
    projectRef: p.ref,
    projectName: p.name,
    teamId: p.teamId,
    priority: meta?.priority ?? 2,
    deadlineAt: meta?.deadlineAt ?? null,
    groupName: meta?.groupName ?? null,
    tags: meta?.tags ?? [],
    isPinned: meta?.isPinned ?? false,
    summary,
  };
}

export async function getWorkspaceRepoSummaries(
  workspaceId: number,
  userId: string,
): Promise<{ summaries: RepoSummaryWithMeta[] }> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You cannot read this workspace');
  }

  const readable = new Set(await readableProjectIds(userId, [['work_items', 'read']]));
  const rows = await db
    .select({
      id: project.id,
      key: project.key,
      name: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
      workspaceId: team.workspaceId,
    })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(team.workspaceId, workspaceId));

  const projects: ProjectRowLite[] = rows
    .filter((row) => readable.has(row.id))
    .map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      teamId: row.teamId,
      workspaceId: row.workspaceId,
      ref: projectRef({ id: row.teamId, slug: row.teamSlug }, row.key),
    }));

  if (projects.length === 0) return { summaries: [] };

  const now = new Date();
  const [metaByProject, inputsByProject] = await Promise.all([
    getWorkspaceProjectMeta(workspaceId),
    loadInputsForProjects(workspaceId, userId, projects, now),
  ]);

  const summaries: RepoSummaryWithMeta[] = [];
  for (const p of projects) {
    const meta = metaByProject.get(p.id);
    const input = inputsByProject.get(p.id)!;
    const expectedKey = computeSourceKey(input);
    let summary: RepoSummary;
    if (isCachedSummaryValid(meta?.latestSummary, expectedKey)) {
      summary = meta!.latestSummary;
    } else {
      summary = buildDeterministicRepoSummary(input);
      await saveProjectSummary(p.id, p.workspaceId, summary);
    }
    summaries.push(attachMeta(p, meta, summary));
  }

  summaries.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.deadlineAt !== b.deadlineAt) {
      if (!a.deadlineAt) return 1;
      if (!b.deadlineAt) return -1;
      return a.deadlineAt.localeCompare(b.deadlineAt);
    }
    return a.projectName.localeCompare(b.projectName);
  });

  return { summaries };
}

export async function refreshRepoSummary(
  projectId: number,
  userId: string,
  options: { useLlm?: boolean } = {},
): Promise<RepoSummaryWithMeta> {
  await assertPermission(projectId, { id: userId }, 'work_items', 'read');

  const [row] = await db
    .select({
      id: project.id,
      key: project.key,
      name: project.name,
      teamId: project.teamId,
      teamSlug: team.slug,
      workspaceId: team.workspaceId,
    })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(eq(project.id, projectId))
    .limit(1);

  if (!row) throw new HttpError(404, 'Project not found');

  const p: ProjectRowLite = {
    id: row.id,
    key: row.key,
    name: row.name,
    teamId: row.teamId,
    workspaceId: row.workspaceId,
    ref: projectRef({ id: row.teamId, slug: row.teamSlug }, row.key),
  };

  const now = new Date();
  const [metaByProject, inputsByProject] = await Promise.all([
    getWorkspaceProjectMeta(p.workspaceId),
    loadInputsForProjects(p.workspaceId, userId, [p], now),
  ]);

  let summary = buildDeterministicRepoSummary(inputsByProject.get(p.id)!);

  if (options.useLlm) {
    const narrative = await synthesizeWithTeamLlm(p.teamId, summary);
    if (narrative) {
      summary = {
        ...summary,
        latestWorkText: narrative,
        generationMode: 'llm',
      };
    }
  }

  await saveProjectSummary(p.id, p.workspaceId, summary);
  return attachMeta(p, metaByProject.get(p.id), summary);
}
