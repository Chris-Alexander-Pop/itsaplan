import { HttpError } from '#shared/lib';
import { pinnedFetch } from '#shared/net';
import {
  providerErrorMessage,
  type GitProvider,
  type ProviderConnectionInput,
} from './connections-provider';
import { PROVIDER_LABEL } from './providers';

export type PullRequestCiStatus = 'success' | 'failure' | 'pending' | 'running' | 'unknown';

export type PullRequestReviewDecision =
  | 'approved'
  | 'changes_requested'
  | 'review_required'
  | 'commented'
  | 'none';

export type PullRequestState = 'open' | 'closed' | 'merged';

export interface PullRequestAuthor {
  login: string;
  avatarUrl: string | null;
}

export interface PullRequestLabel {
  name: string;
  color: string | null;
}

export interface WorkspacePullRequest {
  repositoryFullName: string;
  provider: GitProvider;
  number: number;
  title: string;
  body: string;
  state: PullRequestState;
  draft: boolean;
  author: PullRequestAuthor;
  headBranch: string;
  baseBranch: string;
  headSha: string | null;
  htmlUrl: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeable: boolean | null;
  reviewDecision: PullRequestReviewDecision;
  ciStatus: PullRequestCiStatus;
  labels: PullRequestLabel[];
  createdAt: string;
  updatedAt: string;
}

export interface PullRequestFile {
  filename: string;
  previousFilename: string | null;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  patch: string | null;
}

export interface PullRequestReview {
  id: string;
  author: PullRequestAuthor;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  body: string;
  submittedAt: string;
  htmlUrl: string | null;
}

export interface PullRequestComment {
  id: string;
  author: PullRequestAuthor;
  body: string;
  path: string | null;
  line: number | null;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string | null;
  kind: 'issue_comment' | 'review_comment';
}

export interface PullRequestCheck {
  id: string;
  name: string;
  status: PullRequestCiStatus;
  conclusion: string | null;
  url: string | null;
  updatedAt: string | null;
}

export interface PullRequestDetail {
  pullRequest: WorkspacePullRequest;
  files: PullRequestFile[];
  reviews: PullRequestReview[];
  comments: PullRequestComment[];
  checks: PullRequestCheck[];
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface InlineReviewComment {
  path: string;
  line?: number;
  newLine?: number;
  oldLine?: number;
  side?: 'LEFT' | 'RIGHT';
  body: string;
}

export interface SubmitPullRequestReviewInput {
  event: ReviewEvent;
  body?: string;
  comments?: InlineReviewComment[];
  commitId?: string;
}

export interface SubmitPullRequestReviewResult {
  id: string | null;
  state: string | null;
  htmlUrl: string | null;
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface MergePullRequestInput {
  method: MergeMethod;
  commitTitle?: string;
  commitMessage?: string;
  sha?: string;
  deleteBranch?: boolean;
}

export interface MergePullRequestResult {
  merged: boolean;
  sha: string | null;
  message: string | null;
}

export type PullsHttpFetcher = (
  url: string,
  init: { method?: string; headers: Headers; body?: string; timeoutMs: number },
) => Promise<Response>;

export interface PullsProviderOptions {
  fetcher?: PullsHttpFetcher;
}

const REQUEST_TIMEOUT_MS = 15_000;
const LIST_STATUS_CONCURRENCY = 4;
const LIST_STATUS_CAP = 20;
const MAX_GITEA_REVIEW_PAGES = 10;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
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

function isoText(value: unknown, fallback = new Date(0).toISOString()): string {
  const raw = text(value);
  if (!raw || Number.isNaN(Date.parse(raw))) return fallback;
  return new Date(raw).toISOString();
}

function labelColor(value: unknown): string | null {
  const hex = text(value)?.replace(/^#/, '');
  return hex && /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toLowerCase()}` : null;
}

function repoPath(fullName: string): string {
  const parts = fullName.split('/');
  if (parts.length !== 2 || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new HttpError(400, 'Invalid repository name');
  }
  return `/repos/${parts.map(encodeURIComponent).join('/')}`;
}

function apiBase(provider: GitProvider, baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (provider === 'github') {
    return trimmed === 'https://github.com' ? 'https://api.github.com' : `${trimmed}/api/v3`;
  }
  if (provider === 'gitea' || provider === 'forgejo') {
    return `${trimmed}/api/v1`;
  }
  throw new HttpError(
    400,
    `${PROVIDER_LABEL[provider] ?? provider} pull request inbox is not yet supported`,
  );
}

function isSupportedPullsProvider(
  provider: GitProvider,
): provider is 'github' | 'gitea' | 'forgejo' {
  return provider === 'github' || provider === 'gitea' || provider === 'forgejo';
}

export function assertSupportedPullsProvider(
  provider: GitProvider,
): asserts provider is 'github' | 'gitea' | 'forgejo' {
  if (!isSupportedPullsProvider(provider)) {
    const label = PROVIDER_LABEL[provider] ?? provider;
    throw new HttpError(
      400,
      `Pull request inbox supports GitHub, Gitea, and Forgejo (${label} is not yet supported).`,
    );
  }
}

function authHeaders(provider: 'github' | 'gitea' | 'forgejo', token: string): Headers {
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

const defaultFetcher: PullsHttpFetcher = (url, init) => pinnedFetch(url, init);

async function request(
  connection: ProviderConnectionInput,
  path: string,
  init: {
    method?: string;
    body?: string;
    accept?: string;
    allowStatuses?: number[];
  } = {},
  options: PullsProviderOptions = {},
): Promise<Response> {
  assertSupportedPullsProvider(connection.provider);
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

  if (response.status === 409) {
    throw new HttpError(
      409,
      detail
        ? `${PROVIDER_LABEL[connection.provider]} conflict: ${detail}`
        : `${PROVIDER_LABEL[connection.provider]} could not complete the request due to a conflict.`,
    );
  }
  if (response.status === 405) {
    throw new HttpError(
      409,
      detail
        ? `${PROVIDER_LABEL[connection.provider]} refused the action: ${detail}`
        : `${PROVIDER_LABEL[connection.provider]} refused the action. The pull request may not be mergeable.`,
    );
  }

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

function unquoteDiffPath(path: string): string {
  if (!path.startsWith('"')) return path;
  try {
    return JSON.parse(path) as string;
  } catch {
    return path.slice(1, -1);
  }
}

function stripDiffPrefix(path: string, prefix: 'a/' | 'b/'): string {
  const value = unquoteDiffPath(path);
  return value.startsWith(prefix) ? value.slice(2) : value;
}

function diffHeaderPath(header: string): string {
  if (header.startsWith('"')) {
    return stripDiffPrefix(header.slice(0, header.indexOf('" ') + 1), 'a/');
  }
  return header.slice(2, 2 + (header.length - 5) / 2);
}

export function splitUnifiedDiff(diff: string): PullRequestFile[] {
  if (!diff.trim()) return [];
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .map((section) => {
      const lines = section.replace(/\n$/, '').split('\n');
      let oldPath: string | null = null;
      let newPath: string | null = null;
      let status: PullRequestFile['status'] = 'modified';
      let start = lines.findIndex((line) => line.startsWith('@@'));
      if (start < 0) start = lines.length;
      for (const line of lines.slice(1, start)) {
        if (line.startsWith('new file mode')) status = 'added';
        else if (line.startsWith('deleted file mode')) status = 'removed';
        else if (line.startsWith('rename from ')) {
          status = 'renamed';
          oldPath = unquoteDiffPath(line.slice(12));
        } else if (line.startsWith('rename to ')) {
          newPath = unquoteDiffPath(line.slice(10));
        } else if (line.startsWith('--- ') && line !== '--- /dev/null') {
          oldPath = stripDiffPrefix(line.slice(4), 'a/');
        } else if (line.startsWith('+++ ') && line !== '+++ /dev/null') {
          newPath = stripDiffPrefix(line.slice(4), 'b/');
        }
      }
      const hunks = lines.slice(start);
      const filename = newPath ?? oldPath ?? diffHeaderPath(lines[0] ?? '');
      return {
        filename,
        previousFilename: status === 'renamed' ? oldPath : null,
        status,
        additions: hunks.filter((line) => line.startsWith('+') && !line.startsWith('+++')).length,
        deletions: hunks.filter((line) => line.startsWith('-') && !line.startsWith('---')).length,
        patch: hunks.length ? hunks.join('\n') : null,
      };
    });
}

function normalizeCheckStatus(rawStatus: string | null, rawConclusion?: string | null): PullRequestCiStatus {
  const value = (rawConclusion ?? rawStatus ?? '').toLowerCase();
  if (!value) return 'unknown';
  if (['success', 'neutral', 'skipped'].includes(value)) return 'success';
  if (['failure', 'failed', 'error', 'timed_out', 'action_required', 'cancelled', 'canceled'].includes(value)) {
    return 'failure';
  }
  if (['in_progress', 'running'].includes(value)) return 'running';
  if (['queued', 'pending', 'waiting', 'requested'].includes(value)) return 'pending';
  return 'unknown';
}

export function aggregateCiStatus(checks: PullRequestCheck[]): PullRequestCiStatus {
  if (checks.length === 0) return 'unknown';
  if (checks.some((c) => c.status === 'failure')) return 'failure';
  if (checks.some((c) => c.status === 'running')) return 'running';
  if (checks.some((c) => c.status === 'pending')) return 'pending';
  if (checks.some((c) => c.status === 'success')) return 'success';
  return 'unknown';
}

function normalizeReviewState(value: unknown): PullRequestReview['state'] {
  const raw = (text(value) ?? '').toUpperCase();
  if (raw === 'APPROVED' || raw === 'APPROVE') return 'APPROVED';
  if (raw === 'CHANGES_REQUESTED' || raw === 'REQUEST_CHANGES') return 'CHANGES_REQUESTED';
  if (raw === 'DISMISSED') return 'DISMISSED';
  if (raw === 'PENDING') return 'PENDING';
  return 'COMMENTED';
}

export function deriveReviewDecision(
  reviews: PullRequestReview[],
  draft = false,
): PullRequestReviewDecision {
  // Latest decisive review per author wins.
  const latestByAuthor = new Map<string, PullRequestReview['state']>();
  for (const review of reviews) {
    if (review.state === 'APPROVED' || review.state === 'CHANGES_REQUESTED' || review.state === 'DISMISSED') {
      latestByAuthor.set(review.author.login, review.state);
    }
  }
  const states = [...latestByAuthor.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'changes_requested';
  if (states.includes('APPROVED')) return 'approved';
  if (reviews.some((r) => r.state === 'COMMENTED')) return 'commented';
  return draft ? 'none' : 'review_required';
}

function normalizeAuthor(raw: unknown): PullRequestAuthor {
  const row = record(raw);
  return {
    login: text(row?.login) ?? text(row?.username) ?? 'unknown',
    avatarUrl: httpUrl(row?.avatar_url),
  };
}

function normalizeLabels(raw: unknown): PullRequestLabel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const row = record(item);
    const name = text(row?.name);
    if (!name) return [];
    return [{ name, color: labelColor(row?.color) }];
  });
}

export function normalizePullRequest(
  provider: 'github' | 'gitea' | 'forgejo',
  repositoryFullName: string,
  value: unknown,
  overrides: Partial<Pick<WorkspacePullRequest, 'ciStatus' | 'reviewDecision'>> = {},
): WorkspacePullRequest | null {
  const row = record(value);
  const number = row?.number;
  const title = text(row?.title);
  const htmlUrl = httpUrl(row?.html_url);
  if (typeof number !== 'number' || !title || !htmlUrl) return null;

  const rawState = (text(row?.state) ?? 'open').toLowerCase();
  const isMerged = Boolean(text(row?.merged_at) || row?.merged === true);
  const state: PullRequestState = isMerged ? 'merged' : rawState === 'closed' ? 'closed' : 'open';
  const draft = row?.draft === true || /^(\[wip\]|wip:|draft:)/i.test(title.trim());
  const head = record(row?.head);
  const base = record(row?.base);

  const createdAt = isoText(row?.created_at, isoText(row?.updated_at));
  const updatedAt = isoText(row?.updated_at, createdAt);
  const mergeable = typeof row?.mergeable === 'boolean' ? row.mergeable : null;

  return {
    repositoryFullName,
    provider,
    number,
    title,
    body: typeof row?.body === 'string' ? row.body : '',
    state,
    draft,
    author: normalizeAuthor(row?.user),
    headBranch: text(head?.ref) ?? text(head?.label) ?? '',
    baseBranch: text(base?.ref) ?? text(base?.label) ?? '',
    headSha: text(head?.sha),
    htmlUrl,
    additions: num(row?.additions, 0),
    deletions: num(row?.deletions, 0),
    changedFiles: num(row?.changed_files, 0),
    mergeable,
    reviewDecision: overrides.reviewDecision ?? (draft ? 'none' : 'review_required'),
    ciStatus: overrides.ciStatus ?? 'unknown',
    labels: normalizeLabels(row?.labels),
    createdAt,
    updatedAt,
  };
}

function normalizeGithubFile(value: unknown): PullRequestFile | null {
  const row = record(value);
  const filename = text(row?.filename);
  if (!filename) return null;
  const rawStatus = (text(row?.status) ?? 'modified').toLowerCase();
  const status: PullRequestFile['status'] =
    rawStatus === 'added'
      ? 'added'
      : rawStatus === 'removed' || rawStatus === 'deleted'
        ? 'removed'
        : rawStatus === 'renamed'
          ? 'renamed'
          : 'modified';
  return {
    filename,
    previousFilename: text(row?.previous_filename),
    status,
    additions: num(row?.additions, 0),
    deletions: num(row?.deletions, 0),
    patch: typeof row?.patch === 'string' ? row.patch : null,
  };
}

function normalizeReview(value: unknown): PullRequestReview | null {
  const row = record(value);
  const id = row?.id;
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  return {
    id: String(id),
    author: normalizeAuthor(row?.user),
    state: normalizeReviewState(row?.state),
    body: typeof row?.body === 'string' ? row.body : '',
    submittedAt: isoText(row?.submitted_at ?? row?.created_at),
    htmlUrl: httpUrl(row?.html_url),
  };
}

function normalizeComment(
  value: unknown,
  kind: PullRequestComment['kind'],
): PullRequestComment | null {
  const row = record(value);
  const id = row?.id;
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const body = typeof row?.body === 'string' ? row.body : '';
  const createdAt = isoText(row?.created_at);
  const updatedAt = isoText(row?.updated_at, createdAt);
  const line =
    kind === 'review_comment'
      ? typeof row?.line === 'number'
        ? row.line
        : typeof row?.position === 'number' && row.position > 0
          ? row.position
          : typeof row?.original_line === 'number'
            ? row.original_line
            : typeof row?.original_position === 'number' && row.original_position > 0
              ? row.original_position
              : null
      : null;
  return {
    id: String(id),
    author: normalizeAuthor(row?.user),
    body,
    path: kind === 'review_comment' ? text(row?.path) : null,
    line,
    createdAt,
    updatedAt,
    htmlUrl: httpUrl(row?.html_url),
    kind,
  };
}

async function fetchChecksForCommit(
  connection: ProviderConnectionInput,
  repoFullName: string,
  headSha: string | null,
  options: PullsProviderOptions,
): Promise<PullRequestCheck[]> {
  if (!headSha || !isSupportedPullsProvider(connection.provider)) return [];
  const base = repoPath(repoFullName);
  const sha = encodeURIComponent(headSha);

  try {
    if (connection.provider === 'github') {
      const checkRes = await request(
        connection,
        `${base}/commits/${sha}/check-runs?per_page=100`,
        { allowStatuses: [403, 404, 422] },
        options,
      );
      if (checkRes.ok) {
        const body = record(await checkRes.json());
        const runs = Array.isArray(body?.check_runs) ? body.check_runs : [];
        if (runs.length > 0) {
          return runs.flatMap((item) => {
            const row = record(item);
            const id = row?.id;
            const name = text(row?.name);
            if ((typeof id !== 'number' && typeof id !== 'string') || !name) return [];
            const conclusion = text(row?.conclusion);
            const statusText = text(row?.status);
            return [
              {
                id: String(id),
                name,
                status: normalizeCheckStatus(statusText, conclusion),
                conclusion: conclusion ?? statusText,
                url: httpUrl(row?.html_url) ?? httpUrl(row?.details_url),
                updatedAt: text(row?.completed_at) ?? text(row?.started_at),
              },
            ];
          });
        }
      }
    }

    // Fallback (and primary path for Gitea / Forgejo): combined commit status.
    const statusRes = await request(
      connection,
      `${base}/commits/${sha}/status`,
      { allowStatuses: [403, 404, 422] },
      options,
    );
    if (!statusRes.ok) return [];
    const body = record(await statusRes.json());
    const statuses = Array.isArray(body?.statuses) ? body.statuses : [];
    if (statuses.length > 0) {
      return statuses.flatMap((item, idx) => {
        const row = record(item);
        const rawState = text(row?.state) ?? text(row?.status);
        const name = text(row?.context) ?? text(row?.description) ?? `check-${idx + 1}`;
        const id = row?.id;
        return [
          {
            id: typeof id === 'number' || typeof id === 'string' ? String(id) : `status-${idx}`,
            name,
            status: normalizeCheckStatus(rawState),
            conclusion: rawState,
            url: httpUrl(row?.target_url),
            updatedAt: text(row?.updated_at) ?? text(row?.created_at),
          },
        ];
      });
    }
    const overallState = text(body?.state);
    if (overallState) {
      const normalized = normalizeCheckStatus(overallState);
      if (normalized !== 'unknown') {
        return [
          {
            id: 'combined',
            name: 'CI',
            status: normalized,
            conclusion: overallState,
            url: null,
            updatedAt: null,
          },
        ];
      }
    }
    return [];
  } catch {
    return [];
  }
}

async function mapBounded<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function fetchOpenPullRequests(
  connection: ProviderConnectionInput,
  repoFullName: string,
  options: PullsProviderOptions = {},
): Promise<WorkspacePullRequest[]> {
  assertSupportedPullsProvider(connection.provider);
  const provider = connection.provider;
  const params = new URLSearchParams(
    provider === 'github'
      ? { state: 'open', sort: 'updated', direction: 'desc', per_page: '50' }
      : { state: 'open', sort: 'recentupdate', limit: '50' },
  );
  const response = await request(connection, `${repoPath(repoFullName)}/pulls?${params}`, {}, options);
  const body: unknown = await response.json();
  if (!Array.isArray(body)) {
    throw new HttpError(502, `${PROVIDER_LABEL[provider]} returned an invalid pull request list`);
  }

  const prs = body
    .map((item) => normalizePullRequest(provider, repoFullName, item))
    .filter((pr): pr is WorkspacePullRequest => pr !== null);

  // Best-effort CI status enrichment for the first LIST_STATUS_CAP open PRs.
  const head = prs.slice(0, LIST_STATUS_CAP);
  const statuses = await mapBounded(head, LIST_STATUS_CONCURRENCY, async (pr) => {
    const checks = await fetchChecksForCommit(connection, repoFullName, pr.headSha, options);
    return aggregateCiStatus(checks);
  });
  for (let i = 0; i < head.length; i++) {
    head[i]!.ciStatus = statuses[i] ?? 'unknown';
  }
  return prs;
}

export async function fetchPullRequestDetail(
  connection: ProviderConnectionInput,
  repoFullName: string,
  prNumber: number,
  options: PullsProviderOptions = {},
): Promise<PullRequestDetail> {
  assertSupportedPullsProvider(connection.provider);
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw new HttpError(400, 'Invalid pull request number');
  }
  const provider = connection.provider;
  const base = repoPath(repoFullName);

  const prResponse = await request(connection, `${base}/pulls/${prNumber}`, {}, options);
  const prBody: unknown = await prResponse.json();
  const pullRequest = normalizePullRequest(provider, repoFullName, prBody);
  if (!pullRequest) {
    throw new HttpError(502, `${PROVIDER_LABEL[provider]} returned an invalid pull request`);
  }

  const [files, reviews, comments, checks] = await Promise.all([
    fetchDetailFiles(connection, base, prNumber, options),
    fetchDetailReviews(connection, base, prNumber, options),
    fetchDetailComments(connection, base, prNumber, options),
    fetchChecksForCommit(connection, repoFullName, pullRequest.headSha, options),
  ]);

  // Backfill diff stats when the provider (notably GitHub list) omits them.
  if (pullRequest.changedFiles === 0 && files.length > 0) {
    pullRequest.changedFiles = files.length;
  }
  if (pullRequest.additions === 0 && pullRequest.deletions === 0 && files.length > 0) {
    pullRequest.additions = files.reduce((sum, f) => sum + f.additions, 0);
    pullRequest.deletions = files.reduce((sum, f) => sum + f.deletions, 0);
  }
  pullRequest.ciStatus = aggregateCiStatus(checks);
  pullRequest.reviewDecision = deriveReviewDecision(reviews, pullRequest.draft);

  // Sort comments chronologically.
  comments.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  return { pullRequest, files, reviews, comments, checks };
}

async function fetchDetailFiles(
  connection: ProviderConnectionInput,
  base: string,
  prNumber: number,
  options: PullsProviderOptions,
): Promise<PullRequestFile[]> {
  if (connection.provider === 'github') {
    const res = await request(
      connection,
      `${base}/pulls/${prNumber}/files?per_page=100`,
      {},
      options,
    );
    const body: unknown = await res.json();
    if (!Array.isArray(body)) return [];
    return body
      .map(normalizeGithubFile)
      .filter((file): file is PullRequestFile => file !== null);
  }
  // Gitea & Forgejo: /files lacks patches, so fetch unified .diff and split it.
  const res = await request(
    connection,
    `${base}/pulls/${prNumber}.diff`,
    { accept: 'text/plain' },
    options,
  );
  const diffText = await res.text();
  return splitUnifiedDiff(diffText);
}

async function fetchDetailReviews(
  connection: ProviderConnectionInput,
  base: string,
  prNumber: number,
  options: PullsProviderOptions,
): Promise<PullRequestReview[]> {
  const qs = connection.provider === 'github' ? 'per_page=100' : 'limit=50';
  const res = await request(
    connection,
    `${base}/pulls/${prNumber}/reviews?${qs}`,
    { allowStatuses: [404] },
    options,
  );
  if (!res.ok) return [];
  const body: unknown = await res.json();
  if (!Array.isArray(body)) return [];
  return body.map(normalizeReview).filter((review): review is PullRequestReview => review !== null);
}

async function fetchDetailComments(
  connection: ProviderConnectionInput,
  base: string,
  prNumber: number,
  options: PullsProviderOptions,
): Promise<PullRequestComment[]> {
  const comments: PullRequestComment[] = [];
  const qs = connection.provider === 'github' ? 'per_page=100' : 'limit=50';

  const issueRes = await request(
    connection,
    `${base}/issues/${prNumber}/comments?${qs}`,
    { allowStatuses: [404] },
    options,
  );
  if (issueRes.ok) {
    const issueBody: unknown = await issueRes.json();
    if (Array.isArray(issueBody)) {
      for (const item of issueBody) {
        const comment = normalizeComment(item, 'issue_comment');
        if (comment) comments.push(comment);
      }
    }
  }

  if (connection.provider === 'github') {
    const reviewRes = await request(
      connection,
      `${base}/pulls/${prNumber}/comments?per_page=100`,
      { allowStatuses: [404] },
      options,
    );
    if (reviewRes.ok) {
      const reviewBody: unknown = await reviewRes.json();
      if (Array.isArray(reviewBody)) {
        for (const item of reviewBody) {
          const comment = normalizeComment(item, 'review_comment');
          if (comment) comments.push(comment);
        }
      }
    }
  } else {
    // Gitea & Forgejo list inline comments per review.
    const reviewList: { id: number; comments_count?: number }[] = [];
    for (let page = 1; page <= MAX_GITEA_REVIEW_PAGES; page++) {
      const res = await request(
        connection,
        `${base}/pulls/${prNumber}/reviews?limit=50&page=${page}`,
        { allowStatuses: [404] },
        options,
      );
      if (!res.ok) break;
      const batch: unknown = await res.json();
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const row of batch) {
        const obj = record(row);
        if (typeof obj?.id === 'number') {
          reviewList.push({
            id: obj.id,
            comments_count: typeof obj.comments_count === 'number' ? obj.comments_count : 0,
          });
        }
      }
      if (batch.length < 50) break;
    }
    const withComments = reviewList.filter((r) => (r.comments_count ?? 0) > 0);
    await mapBounded(withComments, LIST_STATUS_CONCURRENCY, async (review) => {
      const res = await request(
        connection,
        `${base}/pulls/${prNumber}/reviews/${review.id}/comments`,
        { allowStatuses: [404] },
        options,
      );
      if (!res.ok) return;
      const body: unknown = await res.json();
      if (!Array.isArray(body)) return;
      for (const item of body) {
        const comment = normalizeComment(item, 'review_comment');
        if (comment) comments.push(comment);
      }
    });
  }

  return comments;
}

export function buildReviewPayload(
  provider: 'github' | 'gitea' | 'forgejo',
  input: SubmitPullRequestReviewInput,
): Record<string, unknown> {
  const body = input.body?.trim();
  if (input.event === 'REQUEST_CHANGES' && !body) {
    throw new HttpError(400, 'A review comment is required when requesting changes.');
  }

  if (provider === 'github') {
    const comments = (input.comments ?? []).map((c) => {
      const line = c.line ?? c.newLine ?? c.oldLine;
      if (typeof line !== 'number' || line < 1) {
        throw new HttpError(400, `Inline comment on ${c.path} requires a positive line number.`);
      }
      const side = c.side ?? (c.oldLine !== undefined && c.newLine === undefined ? 'LEFT' : 'RIGHT');
      return {
        path: c.path,
        line,
        side,
        body: c.body,
      };
    });
    return {
      event: input.event,
      ...(body ? { body } : {}),
      ...(input.commitId ? { commit_id: input.commitId } : {}),
      ...(comments.length > 0 ? { comments } : {}),
    };
  }

  // Gitea & Forgejo use APPROVED (not APPROVE) and new_position/old_position (never both).
  const eventMap: Record<ReviewEvent, string> = {
    APPROVE: 'APPROVED',
    REQUEST_CHANGES: 'REQUEST_CHANGES',
    COMMENT: 'COMMENT',
  };
  const comments = (input.comments ?? []).map((c) => {
    const isOld = c.oldLine !== undefined && c.newLine === undefined;
    const line = isOld ? c.oldLine : (c.newLine ?? c.line);
    if (typeof line !== 'number' || line < 1) {
      throw new HttpError(400, `Inline comment on ${c.path} requires a positive line number.`);
    }
    return {
      path: c.path,
      body: c.body,
      ...(isOld || c.side === 'LEFT' ? { old_position: line } : { new_position: line }),
    };
  });
  return {
    event: eventMap[input.event],
    ...(body ? { body } : {}),
    ...(input.commitId ? { commit_id: input.commitId } : {}),
    ...(comments.length > 0 ? { comments } : {}),
  };
}

export async function submitPullRequestReview(
  connection: ProviderConnectionInput,
  repoFullName: string,
  prNumber: number,
  input: SubmitPullRequestReviewInput,
  options: PullsProviderOptions = {},
): Promise<SubmitPullRequestReviewResult> {
  assertSupportedPullsProvider(connection.provider);
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw new HttpError(400, 'Invalid pull request number');
  }
  const payload = buildReviewPayload(connection.provider, input);
  const res = await request(
    connection,
    `${repoPath(repoFullName)}/pulls/${prNumber}/reviews`,
    { method: 'POST', body: JSON.stringify(payload) },
    options,
  );
  const parsed = record(await res.json().catch(() => null));
  const id = parsed?.id;
  return {
    id: typeof id === 'number' || typeof id === 'string' ? String(id) : null,
    state: text(parsed?.state),
    htmlUrl: httpUrl(parsed?.html_url),
  };
}

export function buildMergePayload(
  provider: 'github' | 'gitea' | 'forgejo',
  input: MergePullRequestInput,
): Record<string, unknown> {
  const title = input.commitTitle?.trim();
  const message = input.commitMessage?.trim();
  if (provider === 'github') {
    return {
      merge_method: input.method,
      ...(title ? { commit_title: title } : {}),
      ...(message ? { commit_message: message } : {}),
      ...(input.sha ? { sha: input.sha } : {}),
    };
  }
  // Gitea & Forgejo capitalized keys work across Forgejo and Gitea versions.
  return {
    Do: input.method,
    ...(title ? { MergeTitleField: title } : {}),
    ...(message ? { MergeMessageField: message } : {}),
    ...(input.sha ? { head_commit_id: input.sha } : {}),
    ...(input.deleteBranch !== undefined ? { delete_branch_after_merge: input.deleteBranch } : {}),
  };
}

export async function mergePullRequest(
  connection: ProviderConnectionInput,
  repoFullName: string,
  prNumber: number,
  input: MergePullRequestInput,
  options: PullsProviderOptions = {},
): Promise<MergePullRequestResult> {
  assertSupportedPullsProvider(connection.provider);
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw new HttpError(400, 'Invalid pull request number');
  }
  const provider = connection.provider;
  const payload = buildMergePayload(provider, input);
  const res = await request(
    connection,
    `${repoPath(repoFullName)}/pulls/${prNumber}/merge`,
    {
      method: provider === 'github' ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    },
    options,
  );
  // Gitea/Forgejo return 200 with an empty body on merge success.
  const parsed = record(await res.json().catch(() => null));
  if (provider === 'github') {
    return {
      merged: parsed?.merged !== false,
      sha: text(parsed?.sha),
      message: text(parsed?.message),
    };
  }
  return {
    merged: true,
    sha: text(parsed?.sha),
    message: text(parsed?.message) ?? 'Pull request merged',
  };
}
