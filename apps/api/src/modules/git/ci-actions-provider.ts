import { HttpError } from '#shared/lib';
import { pinnedFetch } from '#shared/net';
import {
  providerErrorMessage,
  type GitProvider,
  type ProviderConnectionInput,
} from './connections-provider';
import { PROVIDER_LABEL, pipelineStatus, type PipelineStatus } from './providers';

export type CiActionsProvider = 'github' | 'gitea' | 'forgejo';
export type CiRunStatus = PipelineStatus;

export interface NormalizedWorkflowRun {
  externalRunId: string;
  workflowName: string;
  branch: string | null;
  commitSha: string | null;
  prNumber: number | null;
  status: CiRunStatus;
  htmlUrl: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
}

export type CiActionsHttpFetcher = (
  url: string,
  init: { method?: string; headers: Headers; body?: string; timeoutMs: number },
) => Promise<Response>;

export interface CiActionsProviderOptions {
  fetcher?: CiActionsHttpFetcher;
}

export interface FetchWorkflowRunsOptions extends CiActionsProviderOptions {
  branch?: string;
  status?: string;
  perPage?: number;
}

export interface WorkflowActionResult {
  ok: true;
  status: number;
}

const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_EXCERPT_LINES = 40;
const DEFAULT_EXCERPT_CHARS = 4_000;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function httpUrl(value: unknown): string | null {
  const candidate = text(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function dateValue(value: unknown): Date | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed);
}

function integerValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function repoPath(fullName: string): string {
  const parts = fullName.split('/');
  if (parts.length !== 2 || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new HttpError(400, 'Invalid repository name');
  }
  return `/repos/${parts.map(encodeURIComponent).join('/')}`;
}

export function isSupportedCiActionsProvider(provider: string): provider is CiActionsProvider {
  return provider === 'github' || provider === 'gitea' || provider === 'forgejo';
}

export function assertSupportedCiActionsProvider(
  provider: GitProvider,
): asserts provider is CiActionsProvider {
  if (!isSupportedCiActionsProvider(provider)) {
    const label = PROVIDER_LABEL[provider] ?? provider;
    throw new HttpError(
      400,
      `CI/Actions supports GitHub, Gitea, and Forgejo (${label} is not yet supported).`,
    );
  }
}

function apiBase(provider: CiActionsProvider, baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (provider === 'github') {
    return trimmed === 'https://github.com' ? 'https://api.github.com' : `${trimmed}/api/v3`;
  }
  return `${trimmed}/api/v1`;
}

function authHeaders(provider: CiActionsProvider, token: string): Headers {
  const headers = new Headers({ accept: 'application/json' });
  if (provider === 'github') {
    headers.set('authorization', `Bearer ${token}`);
    headers.set('accept', 'application/vnd.github+json');
    headers.set('x-github-api-version', '2022-11-28');
  } else {
    headers.set('authorization', `token ${token}`);
  }
  return headers;
}

const defaultFetcher: CiActionsHttpFetcher = (url, init) => pinnedFetch(url, init);

async function request(
  connection: ProviderConnectionInput,
  path: string,
  init: {
    method?: string;
    body?: string;
    accept?: string;
    allowStatuses?: number[];
  } = {},
  options: CiActionsProviderOptions = {},
): Promise<Response> {
  assertSupportedCiActionsProvider(connection.provider);
  const fetcher = options.fetcher ?? defaultFetcher;
  const headers = authHeaders(connection.provider, connection.token);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  if (init.accept) headers.set('accept', init.accept);

  let response: Response;
  try {
    response = await fetcher(`${apiBase(connection.provider, connection.baseUrl)}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      502,
      `${PROVIDER_LABEL[connection.provider]} could not be reached. Check the provider URL and network access.`,
    );
  }

  if (response.ok || init.allowStatuses?.includes(response.status)) {
    return response;
  }

  const parsed = record(
    await response
      .clone()
      .json()
      .catch(() => null),
  );
  const reasons = (Array.isArray(parsed?.errors) ? parsed.errors : []).map(
    (item: unknown) =>
      text(item) ??
      text(record(item)?.message) ??
      [record(item)?.resource, record(item)?.field, record(item)?.code].filter(text).join(' '),
  );
  const detail = [
    text(parsed?.message) ?? text(parsed?.error_description) ?? text(parsed?.error),
    ...reasons,
  ]
    .filter(Boolean)
    .join(': ');

  const actionable = [400, 401, 403, 404, 422].includes(response.status);
  throw new HttpError(
    actionable ? 400 : 502,
    providerErrorMessage(
      connection.provider,
      response.status,
      detail,
      response.headers.get('x-ratelimit-remaining'),
    ),
  );
}

function normalizeRunStatus(rawStatus: string | null, rawConclusion: string | null): CiRunStatus {
  const normalizedStatus = rawStatus?.toLowerCase();
  const normalizedConclusion = rawConclusion?.toLowerCase();
  if (normalizedConclusion) {
    const mappedConclusion = pipelineStatus(normalizedConclusion);
    if (mappedConclusion) return mappedConclusion;
  }
  if (normalizedStatus === 'completed') {
    return 'success';
  }
  if (normalizedStatus) {
    const mappedStatus = pipelineStatus(normalizedStatus);
    if (mappedStatus) return mappedStatus;
  }
  return 'pending';
}

function extractPrNumber(row: Record<string, unknown>): number | null {
  const direct = integerValue(row.pr_number) ?? integerValue(row.pull_request_number);
  if (direct) return direct;
  const prs = row.pull_requests;
  if (Array.isArray(prs) && prs.length > 0) {
    const first = record(prs[0]);
    return integerValue(first?.number);
  }
  const ref = text(row.ref);
  if (ref) {
    const match = /^refs\/pull\/(\d+)\//.exec(ref);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

function stripRefsPrefix(branch: string | null): string | null {
  if (!branch) return null;
  if (branch.startsWith('refs/heads/')) return branch.slice('refs/heads/'.length);
  return branch;
}

export function normalizeWorkflowRun(
  provider: CiActionsProvider,
  value: unknown,
): NormalizedWorkflowRun | null {
  const row = record(value);
  if (!row) return null;

  const rawId = row.id ?? row.run_id;
  if (typeof rawId !== 'number' && typeof rawId !== 'string') return null;
  const externalRunId = String(rawId).trim();
  if (!externalRunId) return null;

  const workflowName =
    provider === 'github'
      ? (text(row.name) ?? text(row.display_title) ?? text(row.path) ?? 'Workflow')
      : (text(row.name) ??
        text(row.workflow_id) ??
        text(row.title) ??
        text(row.display_title) ??
        'Workflow');

  const rawBranch =
    text(row.head_branch) ??
    text(row.branch) ??
    text(record(row.head)?.ref) ??
    (provider !== 'github' ? stripRefsPrefix(text(row.ref)) : null);

  const commitSha =
    text(row.head_sha) ?? text(row.commit_sha) ?? text(row.sha) ?? text(record(row.head)?.sha);

  const rawStatus = text(row.status);
  const rawConclusion = text(row.conclusion);
  const status = normalizeRunStatus(rawStatus, rawConclusion);

  const startedAt =
    dateValue(row.run_started_at) ??
    dateValue(row.started_at) ??
    dateValue(row.started) ??
    dateValue(row.created_at) ??
    dateValue(row.created);

  const isTerminal =
    status === 'success' || status === 'failed' || status === 'canceled' || status === 'skipped';
  const completedAt = isTerminal
    ? (dateValue(row.completed_at) ??
      dateValue(row.stopped) ??
      dateValue(row.stopped_at) ??
      dateValue(row.updated_at) ??
      dateValue(row.updated))
    : null;

  return {
    externalRunId,
    workflowName,
    branch: rawBranch,
    commitSha,
    prNumber: extractPrNumber(row),
    status,
    htmlUrl: httpUrl(row.html_url) ?? httpUrl(row.url),
    startedAt,
    completedAt,
  };
}

export function extractLogExcerpt(
  rawLog: string,
  maxLines = DEFAULT_EXCERPT_LINES,
  maxChars = DEFAULT_EXCERPT_CHARS,
): string | null {
  if (!rawLog) return null;
  const cleaned = rawLog.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n');
  const lines = cleaned.split('\n');
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') {
    lines.pop();
  }
  if (lines.length === 0) return null;
  const tail = lines.slice(-maxLines).join('\n').trim();
  if (!tail) return null;
  if (tail.length <= maxChars) return tail;
  return tail.slice(tail.length - maxChars);
}

function isFailedStatus(rawStatus: string | null, rawConclusion: string | null): boolean {
  const mapped = normalizeRunStatus(rawStatus, rawConclusion);
  return mapped === 'failed';
}

export function summarizeFailedJobs(jobs: unknown[]): string | null {
  const lines: string[] = [];
  for (const rawJob of jobs) {
    const job = record(rawJob);
    if (!job) continue;
    const jobStatus = text(job.status);
    const jobConclusion = text(job.conclusion);
    if (!isFailedStatus(jobStatus, jobConclusion)) continue;
    const jobName = text(job.name) ?? 'Job';
    const outcome = jobConclusion ?? jobStatus ?? 'failed';
    lines.push(`Job failed: ${jobName} (${outcome})`);
    const steps = Array.isArray(job.steps) ? job.steps : [];
    for (const rawStep of steps) {
      const step = record(rawStep);
      if (!step) continue;
      if (isFailedStatus(text(step.status), text(step.conclusion))) {
        const stepName = text(step.name) ?? 'step';
        lines.push(`  - Step failed: ${stepName} (${text(step.conclusion) ?? text(step.status) ?? 'failed'})`);
      }
    }
  }
  if (lines.length === 0) return null;
  return extractLogExcerpt(lines.join('\n'));
}

export async function fetchWorkflowRuns(
  connection: ProviderConnectionInput,
  repoFullName: string,
  opts: FetchWorkflowRunsOptions = {},
): Promise<NormalizedWorkflowRun[]> {
  assertSupportedCiActionsProvider(connection.provider);
  const provider = connection.provider;
  const perPage = Math.max(1, Math.min(opts.perPage ?? 25, 100));
  const params = new URLSearchParams();
  if (provider === 'github') {
    params.set('per_page', String(perPage));
  } else {
    params.set('limit', String(perPage));
  }
  if (opts.branch?.trim()) params.set('branch', opts.branch.trim());
  if (opts.status?.trim()) params.set('status', opts.status.trim());

  const response = await request(
    connection,
    `${repoPath(repoFullName)}/actions/runs?${params}`,
    {},
    opts,
  );
  const body: unknown = await response.json();
  const obj = record(body);
  const rawRuns = Array.isArray(body)
    ? body
    : Array.isArray(obj?.workflow_runs)
      ? obj.workflow_runs
      : Array.isArray(obj?.entries)
        ? obj.entries
        : null;

  if (!rawRuns) {
    throw new HttpError(502, `${PROVIDER_LABEL[provider]} returned an invalid workflow runs list`);
  }

  return rawRuns
    .map((item) => normalizeWorkflowRun(provider, item))
    .filter((run): run is NormalizedWorkflowRun => run !== null);
}

export async function fetchFailedJobExcerpt(
  connection: ProviderConnectionInput,
  repoFullName: string,
  runId: string,
  opts: CiActionsProviderOptions = {},
): Promise<string | null> {
  assertSupportedCiActionsProvider(connection.provider);
  const base = repoPath(repoFullName);
  const encodedRunId = encodeURIComponent(String(runId));
  const query = connection.provider === 'github' ? '?filter=latest&per_page=50' : '';

  const jobsRes = await request(
    connection,
    `${base}/actions/runs/${encodedRunId}/jobs${query}`,
    { allowStatuses: [403, 404, 422] },
    opts,
  );
  if (!jobsRes.ok) return null;

  const jobsBody: unknown = await jobsRes.json().catch(() => null);
  const jobsObj = record(jobsBody);
  const jobs = Array.isArray(jobsBody)
    ? jobsBody
    : Array.isArray(jobsObj?.jobs)
      ? jobsObj.jobs
      : [];

  const failedJob = jobs.find((rawJob) => {
    const job = record(rawJob);
    return job && isFailedStatus(text(job.status), text(job.conclusion));
  });

  if (failedJob) {
    const jobRecord = record(failedJob);
    const jobId = jobRecord?.id;
    if (typeof jobId === 'number' || typeof jobId === 'string') {
      const logRes = await request(
        connection,
        `${base}/actions/jobs/${encodeURIComponent(String(jobId))}/logs`,
        { accept: 'text/plain', allowStatuses: [301, 302, 403, 404, 410, 422] },
        opts,
      ).catch(() => null);
      if (logRes?.ok) {
        const rawLog = await logRes.text().catch(() => '');
        const excerpt = extractLogExcerpt(rawLog);
        if (excerpt) return excerpt;
      }
    }
  }

  return summarizeFailedJobs(jobs);
}

export async function rerunWorkflow(
  connection: ProviderConnectionInput,
  repoFullName: string,
  runId: string,
  opts: CiActionsProviderOptions = {},
): Promise<WorkflowActionResult> {
  assertSupportedCiActionsProvider(connection.provider);
  const encodedRunId = encodeURIComponent(String(runId));
  const response = await request(
    connection,
    `${repoPath(repoFullName)}/actions/runs/${encodedRunId}/rerun`,
    { method: 'POST' },
    opts,
  );
  return { ok: true, status: response.status };
}

export async function cancelWorkflow(
  connection: ProviderConnectionInput,
  repoFullName: string,
  runId: string,
  opts: CiActionsProviderOptions = {},
): Promise<WorkflowActionResult> {
  assertSupportedCiActionsProvider(connection.provider);
  const encodedRunId = encodeURIComponent(String(runId));
  const response = await request(
    connection,
    `${repoPath(repoFullName)}/actions/runs/${encodedRunId}/cancel`,
    { method: 'POST' },
    opts,
  );
  return { ok: true, status: response.status };
}
