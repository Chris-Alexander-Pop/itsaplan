import { HttpError } from '#shared/lib';
import { pinnedFetch } from '#shared/net';
import {
  providerErrorMessage,
  type GitProvider,
  type ProviderConnectionInput,
} from './connections-provider';
import { PROVIDER_LABEL } from './providers';

export type ReleasesProvider = 'github' | 'gitea' | 'forgejo';

export interface ProviderReleaseAuthor {
  login: string;
  avatarUrl: string | null;
}

export interface ProviderRelease {
  id: string;
  tagName: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  targetCommitish: string | null;
  htmlUrl: string;
  createdAt: string;
  publishedAt: string | null;
  author: ProviderReleaseAuthor | null;
}

export interface ProviderCommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface CompareCommitsResult {
  aheadBy: number;
  commits: ProviderCommitSummary[];
}

export interface CreateProviderReleaseInput {
  tagName: string;
  name: string;
  body: string;
  targetCommitish?: string;
  draft?: boolean;
  prerelease?: boolean;
}

export type ReleasesHttpFetcher = (
  url: string,
  init: { method?: string; headers: Headers; body?: string; timeoutMs: number },
) => Promise<Response>;

export interface ReleasesProviderOptions {
  fetcher?: ReleasesHttpFetcher;
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RELEASES_PER_PAGE = 30;
const MAX_COMPARE_COMMITS = 100;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function trimmedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function httpUrl(value: unknown): string | null {
  const candidate = trimmedText(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function isoText(value: unknown): string | null {
  const raw = trimmedText(value);
  if (!raw || Number.isNaN(Date.parse(raw))) return null;
  return new Date(raw).toISOString();
}

function repoPath(fullName: string): string {
  const parts = fullName.split('/');
  if (parts.length !== 2 || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new HttpError(400, 'Invalid repository name');
  }
  return `/repos/${parts.map(encodeURIComponent).join('/')}`;
}

export function isSupportedReleasesProvider(provider: string): provider is ReleasesProvider {
  return provider === 'github' || provider === 'gitea' || provider === 'forgejo';
}

export function assertSupportedReleasesProvider(
  provider: GitProvider,
): asserts provider is ReleasesProvider {
  if (!isSupportedReleasesProvider(provider)) {
    const label = PROVIDER_LABEL[provider] ?? provider;
    throw new HttpError(
      400,
      `Release management supports GitHub, Gitea, and Forgejo (${label} is not yet supported).`,
    );
  }
}

function apiBase(provider: ReleasesProvider, baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (provider === 'github') {
    return trimmed === 'https://github.com' ? 'https://api.github.com' : `${trimmed}/api/v3`;
  }
  return `${trimmed}/api/v1`;
}

function authHeaders(provider: ReleasesProvider, token: string): Headers {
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

const defaultFetcher: ReleasesHttpFetcher = (url, init) => pinnedFetch(url, init);

async function request(
  connection: ProviderConnectionInput,
  path: string,
  init: {
    method?: string;
    body?: string;
    allowStatuses?: number[];
  } = {},
  options: ReleasesProviderOptions = {},
): Promise<Response> {
  assertSupportedReleasesProvider(connection.provider);
  const fetcher = options.fetcher ?? defaultFetcher;
  const headers = authHeaders(connection.provider, connection.token);
  if (init.body !== undefined) headers.set('content-type', 'application/json');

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
        : `${PROVIDER_LABEL[connection.provider]} could not create the release due to a conflict.`,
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

function normalizeAuthor(raw: unknown): ProviderReleaseAuthor | null {
  const row = record(raw);
  const login = trimmedText(row?.login) ?? trimmedText(row?.username);
  if (!login) return null;
  return {
    login,
    avatarUrl: httpUrl(row?.avatar_url),
  };
}

export function normalizeProviderRelease(value: unknown): ProviderRelease | null {
  const row = record(value);
  if (!row) return null;
  const rawId = row.id;
  const tagName = trimmedText(row.tag_name);
  const htmlUrl = httpUrl(row.html_url) ?? httpUrl(row.url);
  if ((typeof rawId !== 'number' && typeof rawId !== 'string') || !tagName || !htmlUrl) {
    return null;
  }

  const createdAt = isoText(row.created_at) ?? new Date(0).toISOString();
  return {
    id: String(rawId),
    tagName,
    name: trimmedText(row.name) ?? tagName,
    body: typeof row.body === 'string' ? row.body : '',
    draft: row.draft === true,
    prerelease: row.prerelease === true,
    targetCommitish: trimmedText(row.target_commitish),
    htmlUrl,
    createdAt,
    publishedAt: isoText(row.published_at),
    author: normalizeAuthor(row.author),
  };
}

function normalizeCommitSummary(value: unknown): ProviderCommitSummary | null {
  const row = record(value);
  if (!row) return null;
  const sha = trimmedText(row.sha);
  if (!sha) return null;
  const commit = record(row.commit);
  const commitAuthor = record(commit?.author);
  const userAuthor = record(row.author);
  const rawMessage = text(commit?.message) ?? text(row.message) ?? '';
  const firstLine = rawMessage.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const author =
    trimmedText(commitAuthor?.name) ??
    trimmedText(userAuthor?.login) ??
    trimmedText(userAuthor?.username) ??
    'unknown';
  const date =
    isoText(commitAuthor?.date) ??
    isoText(record(commit?.committer)?.date) ??
    isoText(row.created) ??
    new Date(0).toISOString();

  return {
    sha,
    message: firstLine || rawMessage.trim() || sha.slice(0, 7),
    author,
    date,
  };
}

export async function fetchReleases(
  connection: ProviderConnectionInput,
  repoFullName: string,
  options: ReleasesProviderOptions = {},
): Promise<ProviderRelease[]> {
  assertSupportedReleasesProvider(connection.provider);
  const paramName = connection.provider === 'github' ? 'per_page' : 'limit';
  const params = new URLSearchParams({ [paramName]: String(MAX_RELEASES_PER_PAGE) });
  const response = await request(
    connection,
    `${repoPath(repoFullName)}/releases?${params}`,
    {},
    options,
  );
  const body: unknown = await response.json();
  if (!Array.isArray(body)) {
    throw new HttpError(502, `${PROVIDER_LABEL[connection.provider]} returned an invalid release list`);
  }

  return body
    .map(normalizeProviderRelease)
    .filter((release): release is ProviderRelease => release !== null)
    .sort((a, b) => {
      const aTime = Date.parse(a.publishedAt ?? a.createdAt);
      const bTime = Date.parse(b.publishedAt ?? b.createdAt);
      return bTime - aTime;
    });
}

export async function fetchDefaultBranch(
  connection: ProviderConnectionInput,
  repoFullName: string,
  options: ReleasesProviderOptions = {},
): Promise<string> {
  assertSupportedReleasesProvider(connection.provider);
  try {
    const response = await request(
      connection,
      repoPath(repoFullName),
      { allowStatuses: [403, 404] },
      options,
    );
    if (!response.ok) return 'main';
    const body = record(await response.json());
    return trimmedText(body?.default_branch) ?? 'main';
  } catch {
    return 'main';
  }
}

export async function fetchCompareCommits(
  connection: ProviderConnectionInput,
  repoFullName: string,
  baseTag: string | null | undefined,
  headRef: string,
  options: ReleasesProviderOptions = {},
): Promise<CompareCommitsResult> {
  assertSupportedReleasesProvider(connection.provider);
  const base = repoPath(repoFullName);
  const trimmedHead = headRef.trim() || 'main';
  const trimmedBase = baseTag?.trim() ?? '';

  // When no prior release tag exists, return the recent commit history on headRef.
  if (!trimmedBase) {
    const params = new URLSearchParams({ sha: trimmedHead });
    params.set(connection.provider === 'github' ? 'per_page' : 'limit', '50');
    const response = await request(
      connection,
      `${base}/commits?${params}`,
      { allowStatuses: [404, 409, 422] },
      options,
    );
    if (!response.ok) return { aheadBy: 0, commits: [] };
    const body: unknown = await response.json().catch(() => null);
    if (!Array.isArray(body)) return { aheadBy: 0, commits: [] };
    const commits = body
      .map(normalizeCommitSummary)
      .filter((c): c is ProviderCommitSummary => c !== null)
      .slice(0, MAX_COMPARE_COMMITS);
    return { aheadBy: commits.length, commits };
  }

  const comparePath = `${base}/compare/${encodeURIComponent(trimmedBase)}...${encodeURIComponent(trimmedHead)}`;
  const response = await request(
    connection,
    comparePath,
    { allowStatuses: [404, 422] },
    options,
  );
  if (!response.ok) {
    return { aheadBy: 0, commits: [] };
  }

  const body = record(await response.json().catch(() => null));
  if (!body) return { aheadBy: 0, commits: [] };

  const rawCommits = Array.isArray(body.commits) ? body.commits : [];
  const commits = rawCommits
    .map(normalizeCommitSummary)
    .filter((c): c is ProviderCommitSummary => c !== null)
    .slice(0, MAX_COMPARE_COMMITS);

  const aheadByRaw = body.ahead_by;
  const aheadBy =
    typeof aheadByRaw === 'number' && Number.isFinite(aheadByRaw) && aheadByRaw >= 0
      ? aheadByRaw
      : commits.length;

  return { aheadBy, commits };
}

export async function createProviderRelease(
  connection: ProviderConnectionInput,
  repoFullName: string,
  input: CreateProviderReleaseInput,
  options: ReleasesProviderOptions = {},
): Promise<ProviderRelease> {
  assertSupportedReleasesProvider(connection.provider);
  const tagName = input.tagName.trim();
  const name = input.name.trim() || tagName;
  if (!tagName) {
    throw new HttpError(400, 'Release tag name is required');
  }

  const payload: Record<string, unknown> = {
    tag_name: tagName,
    name,
    body: input.body,
    draft: input.draft === true,
    prerelease: input.prerelease === true,
  };
  if (input.targetCommitish?.trim()) {
    payload.target_commitish = input.targetCommitish.trim();
  }

  const response = await request(
    connection,
    `${repoPath(repoFullName)}/releases`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    options,
  );
  const body: unknown = await response.json();
  const release = normalizeProviderRelease(body);
  if (!release) {
    throw new HttpError(502, `${PROVIDER_LABEL[connection.provider]} returned an invalid release`);
  }
  return release;
}
