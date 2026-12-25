import { describe, expect, it } from 'bun:test';
import { HttpError } from '#shared/lib';
import type { ProviderConnectionInput } from '../../connections-provider';
import {
  aggregateCiStatus,
  buildMergePayload,
  buildReviewPayload,
  deriveReviewDecision,
  fetchOpenPullRequests,
  fetchPullRequestDetail,
  mergePullRequest,
  normalizePullRequest,
  splitUnifiedDiff,
  submitPullRequestReview,
  type PullsHttpFetcher,
} from '../../pulls-provider';

const githubConn: ProviderConnectionInput = {
  provider: 'github',
  baseUrl: 'https://github.com',
  token: 'ghp_test',
};

const forgejoConn: ProviderConnectionInput = {
  provider: 'forgejo',
  baseUrl: 'https://git.example.com',
  token: 'fj_test',
};

const gitlabConn: ProviderConnectionInput = {
  provider: 'gitlab',
  baseUrl: 'https://gitlab.com',
  token: 'glpat_test',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('pulls-provider normalization', () => {
  it('normalizes a GitHub pull request with labels and draft state', () => {
    const pr = normalizePullRequest('github', 'acme/web', {
      number: 101,
      title: 'Add PR inbox',
      body: 'Details here',
      state: 'open',
      draft: false,
      html_url: 'https://github.com/acme/web/pull/101',
      user: { login: 'alice', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
      head: { ref: 'feat/inbox', sha: 'deadbeef' },
      base: { ref: 'main' },
      labels: [{ name: 'feature', color: '00ffaa' }],
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-21T12:00:00Z',
    });

    expect(pr).toEqual({
      repositoryFullName: 'acme/web',
      provider: 'github',
      number: 101,
      title: 'Add PR inbox',
      body: 'Details here',
      state: 'open',
      draft: false,
      author: { login: 'alice', avatarUrl: 'https://avatars.githubusercontent.com/u/1' },
      headBranch: 'feat/inbox',
      baseBranch: 'main',
      headSha: 'deadbeef',
      htmlUrl: 'https://github.com/acme/web/pull/101',
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      mergeable: null,
      reviewDecision: 'review_required',
      ciStatus: 'unknown',
      labels: [{ name: 'feature', color: '#00ffaa' }],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-21T12:00:00.000Z',
    });
  });

  it('normalizes Forgejo WIP pull request as draft and keeps diff stats', () => {
    const pr = normalizePullRequest('forgejo', 'team/api', {
      number: 7,
      title: 'WIP: Refactor queue',
      body: '',
      state: 'open',
      merged: false,
      html_url: 'https://git.example.com/team/api/pulls/7',
      user: { login: 'bob', avatar_url: 'javascript:alert(1)' },
      head: { ref: 'refactor/queue', sha: 'abc123' },
      base: { ref: 'main' },
      additions: 42,
      deletions: 11,
      changed_files: 3,
      mergeable: true,
      created_at: '2026-12-22T09:00:00Z',
      updated_at: '2026-12-22T10:00:00Z',
    });

    expect(pr).toMatchObject({
      provider: 'forgejo',
      draft: true,
      author: { login: 'bob', avatarUrl: null },
      additions: 42,
      deletions: 11,
      changedFiles: 3,
      mergeable: true,
      reviewDecision: 'none',
    });
  });

  it('splits a unified diff into per-file patches with accurate counts', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' const x = 1;',
      '-const y = 2;',
      '+const y = 3;',
      '+const z = 4;',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const ok = true;',
      '+export const n = 1;',
    ].join('\n');

    const files = splitUnifiedDiff(diff);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      filename: 'src/a.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
    });
    expect(files[1]).toMatchObject({
      filename: 'src/new.ts',
      status: 'added',
      additions: 2,
      deletions: 0,
    });
  });

  it('derives review decision using latest decisive review per author', () => {
    expect(
      deriveReviewDecision([
        {
          id: '1',
          author: { login: 'alice', avatarUrl: null },
          state: 'CHANGES_REQUESTED',
          body: 'fix',
          submittedAt: '2026-12-20T00:00:00Z',
          htmlUrl: null,
        },
        {
          id: '2',
          author: { login: 'alice', avatarUrl: null },
          state: 'APPROVED',
          body: 'lgtm',
          submittedAt: '2026-12-21T00:00:00Z',
          htmlUrl: null,
        },
      ]),
    ).toBe('approved');
  });

  it('aggregates CI check statuses by severity', () => {
    expect(aggregateCiStatus([])).toBe('unknown');
    expect(
      aggregateCiStatus([
        { id: '1', name: 'lint', status: 'success', conclusion: 'success', url: null, updatedAt: null },
        { id: '2', name: 'test', status: 'failure', conclusion: 'failure', url: null, updatedAt: null },
      ]),
    ).toBe('failure');
    expect(
      aggregateCiStatus([
        { id: '1', name: 'lint', status: 'success', conclusion: 'success', url: null, updatedAt: null },
        { id: '2', name: 'build', status: 'running', conclusion: 'in_progress', url: null, updatedAt: null },
      ]),
    ).toBe('running');
  });
});

describe('pulls-provider API calls', () => {
  it('fetches open GitHub PRs and enriches CI status from check runs', async () => {
    const calls: string[] = [];
    const fetcher: PullsHttpFetcher = async (url, init) => {
      calls.push(`${init.method ?? 'GET'} ${url}`);
      if (url.includes('/pulls?')) {
        return jsonResponse([
          {
            number: 12,
            title: 'Fix race condition',
            body: 'body',
            state: 'open',
            draft: false,
            html_url: 'https://github.com/acme/web/pull/12',
            user: { login: 'alice' },
            head: { ref: 'fix/race', sha: 'sha123' },
            base: { ref: 'main' },
            created_at: '2026-12-20T00:00:00Z',
            updated_at: '2026-12-21T00:00:00Z',
          },
        ]);
      }
      if (url.includes('/check-runs')) {
        return jsonResponse({
          check_runs: [{ id: 9, name: 'ci', status: 'completed', conclusion: 'success' }],
        });
      }
      return jsonResponse({}, 404);
    };

    const prs = await fetchOpenPullRequests(githubConn, 'acme/web', { fetcher });
    expect(prs).toHaveLength(1);
    expect(prs[0]!.ciStatus).toBe('success');
    expect(calls[0]).toContain('https://api.github.com/repos/acme/web/pulls?');
  });

  it('fetches Forgejo PR detail including unified diff and per-review inline comments', async () => {
    const fetcher: PullsHttpFetcher = async (url) => {
      if (url.endsWith('/pulls/4')) {
        return jsonResponse({
          number: 4,
          title: 'Add webhook',
          body: 'desc',
          state: 'open',
          html_url: 'https://git.example.com/team/api/pulls/4',
          user: { login: 'bob' },
          head: { ref: 'feat/hook', sha: 'h4' },
          base: { ref: 'main' },
          mergeable: true,
          created_at: '2026-12-20T00:00:00Z',
          updated_at: '2026-12-21T00:00:00Z',
        });
      }
      if (url.endsWith('/pulls/4.diff')) {
        return new Response(
          'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
          { status: 200, headers: { 'content-type': 'text/plain' } },
        );
      }
      if (url.includes('/pulls/4/reviews?')) {
        return jsonResponse([
          {
            id: 55,
            user: { login: 'carol' },
            state: 'APPROVED',
            body: 'Ship it',
            comments_count: 1,
            submitted_at: '2026-12-21T02:00:00Z',
          },
        ]);
      }
      if (url.endsWith('/pulls/4/reviews/55/comments')) {
        return jsonResponse([
          {
            id: 77,
            path: 'a.ts',
            position: 1,
            body: 'Nice change',
            user: { login: 'carol' },
            created_at: '2026-12-21T02:00:00Z',
          },
        ]);
      }
      if (url.includes('/issues/4/comments')) {
        return jsonResponse([
          {
            id: 88,
            body: 'General note',
            user: { login: 'dave' },
            created_at: '2026-12-21T01:00:00Z',
          },
        ]);
      }
      if (url.endsWith('/commits/h4/status')) {
        return jsonResponse({
          statuses: [{ id: 1, context: 'build', state: 'failure', target_url: 'https://ci.example/1' }],
        });
      }
      return jsonResponse({}, 404);
    };

    const detail = await fetchPullRequestDetail(forgejoConn, 'team/api', 4, { fetcher });
    expect(detail.files).toHaveLength(1);
    expect(detail.pullRequest.additions).toBe(1);
    expect(detail.pullRequest.deletions).toBe(1);
    expect(detail.pullRequest.reviewDecision).toBe('approved');
    expect(detail.pullRequest.ciStatus).toBe('failure');
    expect(detail.comments.map((c) => c.kind)).toEqual(['issue_comment', 'review_comment']);
  });

  it('builds GitHub and Forgejo review payloads accurately', () => {
    expect(
      buildReviewPayload('github', {
        event: 'APPROVE',
        body: 'Looks good',
        comments: [{ path: 'src/a.ts', line: 12, body: 'Nit' }],
      }),
    ).toEqual({
      event: 'APPROVE',
      body: 'Looks good',
      comments: [{ path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Nit' }],
    });

    expect(
      buildReviewPayload('forgejo', {
        event: 'APPROVE',
        body: 'LGTM',
        comments: [
          { path: 'src/a.ts', newLine: 10, body: 'Added line' },
          { path: 'src/b.ts', oldLine: 5, body: 'Removed line' },
        ],
      }),
    ).toEqual({
      event: 'APPROVED',
      body: 'LGTM',
      comments: [
        { path: 'src/a.ts', body: 'Added line', new_position: 10 },
        { path: 'src/b.ts', body: 'Removed line', old_position: 5 },
      ],
    });

    expect(() =>
      buildReviewPayload('github', { event: 'REQUEST_CHANGES', body: '   ' }),
    ).toThrow(HttpError);
  });

  it('builds GitHub and Forgejo merge payloads and uses proper HTTP methods', async () => {
    expect(
      buildMergePayload('github', {
        method: 'squash',
        commitTitle: 'feat: inbox',
        sha: 'abc',
      }),
    ).toEqual({
      merge_method: 'squash',
      commit_title: 'feat: inbox',
      sha: 'abc',
    });

    expect(
      buildMergePayload('gitea', {
        method: 'rebase',
        commitTitle: 'feat: inbox',
        sha: 'abc',
        deleteBranch: true,
      }),
    ).toEqual({
      Do: 'rebase',
      MergeTitleField: 'feat: inbox',
      head_commit_id: 'abc',
      delete_branch_after_merge: true,
    });

    const recorded: { method?: string; url: string; body?: string }[] = [];
    const fetcher: PullsHttpFetcher = async (url, init) => {
      recorded.push({ method: init.method, url, body: init.body });
      if (url.includes('api.github.com')) {
        return jsonResponse({ merged: true, sha: 'mergedsha', message: 'Merged' });
      }
      return new Response(null, { status: 200 });
    };

    const ghResult = await mergePullRequest(
      githubConn,
      'acme/web',
      12,
      { method: 'squash' },
      { fetcher },
    );
    expect(ghResult).toEqual({ merged: true, sha: 'mergedsha', message: 'Merged' });
    expect(recorded[0]!.method).toBe('PUT');

    const fjResult = await mergePullRequest(
      forgejoConn,
      'team/api',
      4,
      { method: 'merge' },
      { fetcher },
    );
    expect(fjResult.merged).toBe(true);
    expect(recorded[1]!.method).toBe('POST');
  });

  it('submits review via POST and preserves conflict / unsupported provider errors', async () => {
    const fetcher: PullsHttpFetcher = async (_url, init) => {
      expect(init.method).toBe('POST');
      return jsonResponse({ id: 99, state: 'APPROVED', html_url: 'https://git.example.com/r/99' });
    };

    const review = await submitPullRequestReview(
      forgejoConn,
      'team/api',
      4,
      { event: 'APPROVE', body: 'Nice' },
      { fetcher },
    );
    expect(review).toEqual({ id: '99', state: 'APPROVED', htmlUrl: 'https://git.example.com/r/99' });

    const conflictFetcher: PullsHttpFetcher = async () =>
      jsonResponse({ message: 'Head branch was modified' }, 409);
    await expect(
      mergePullRequest(githubConn, 'acme/web', 12, { method: 'merge' }, { fetcher: conflictFetcher }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(fetchOpenPullRequests(gitlabConn, 'acme/gl')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('rejects malformed repository names before calling remote', async () => {
    let called = false;
    const fetcher: PullsHttpFetcher = async () => {
      called = true;
      return jsonResponse([]);
    };
    await expect(fetchOpenPullRequests(githubConn, '../evil', { fetcher })).rejects.toMatchObject({
      status: 400,
    });
    expect(called).toBe(false);
  });
});
