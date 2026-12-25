import { describe, expect, it } from 'bun:test';
import { HttpError } from '#shared/lib';
import type { ProviderConnectionInput } from '../../connections-provider';
import {
  cancelWorkflow,
  extractLogExcerpt,
  fetchFailedJobExcerpt,
  fetchWorkflowRuns,
  normalizeWorkflowRun,
  rerunWorkflow,
  summarizeFailedJobs,
  type CiActionsHttpFetcher,
} from '../../ci-actions-provider';
import {
  findMatchingAutoIssueRule,
  formatFailureCommentBody,
  formatFailureIssueBody,
  matchesRulePattern,
  priorityNumberToIssuePriority,
  shouldCreateNewIssueForFailure,
  type CiAutoIssueRuleRecord,
} from '../../ci-actions';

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

describe('ci-actions-provider normalization', () => {
  it('normalizes a GitHub Actions failed workflow run with PR number', () => {
    const run = normalizeWorkflowRun('github', {
      id: 987654321,
      name: 'CI Build',
      head_branch: 'main',
      head_sha: 'abcdef1234567890',
      status: 'completed',
      conclusion: 'failure',
      html_url: 'https://github.com/acme/web/actions/runs/987654321',
      pull_requests: [{ number: 42 }],
      run_started_at: '2026-12-24T10:00:00Z',
      updated_at: '2026-12-24T10:03:15Z',
    });

    expect(run).toEqual({
      externalRunId: '987654321',
      workflowName: 'CI Build',
      branch: 'main',
      commitSha: 'abcdef1234567890',
      prNumber: 42,
      status: 'failed',
      htmlUrl: 'https://github.com/acme/web/actions/runs/987654321',
      startedAt: new Date('2026-12-24T10:00:00.000Z'),
      completedAt: new Date('2026-12-24T10:03:15.000Z'),
    });
  });

  it('normalizes an in-progress GitHub Actions run with null completedAt', () => {
    const run = normalizeWorkflowRun('github', {
      id: 123,
      name: 'Deploy',
      head_branch: 'release/v2',
      head_sha: '111222333',
      status: 'in_progress',
      conclusion: null,
      html_url: 'javascript:alert(1)',
      started_at: '2026-12-24T11:00:00Z',
      updated_at: '2026-12-24T11:01:00Z',
    });

    expect(run).toMatchObject({
      externalRunId: '123',
      workflowName: 'Deploy',
      status: 'running',
      htmlUrl: null,
      completedAt: null,
    });
  });

  it('normalizes a Forgejo Actions run with refs/heads prefix and alternate field names', () => {
    const run = normalizeWorkflowRun('forgejo', {
      id: 55,
      workflow_id: 'test.yml',
      title: 'Run tests',
      ref: 'refs/heads/feat/actions',
      commit_sha: 'deadbeef0123',
      status: 'failure',
      html_url: 'https://git.example.com/team/api/actions/runs/55',
      started: '2026-12-24T09:00:00Z',
      stopped: '2026-12-24T09:01:30Z',
    });

    expect(run).toEqual({
      externalRunId: '55',
      workflowName: 'test.yml',
      branch: 'feat/actions',
      commitSha: 'deadbeef0123',
      prNumber: null,
      status: 'failed',
      htmlUrl: 'https://git.example.com/team/api/actions/runs/55',
      startedAt: new Date('2026-12-24T09:00:00.000Z'),
      completedAt: new Date('2026-12-24T09:01:30.000Z'),
    });
  });

  it('normalizes Forgejo PR ref into prNumber', () => {
    const run = normalizeWorkflowRun('gitea', {
      id: 77,
      name: 'Lint',
      ref: 'refs/pull/19/head',
      head_sha: 'cafebabe',
      status: 'success',
      created_at: '2026-12-24T08:00:00Z',
      completed_at: '2026-12-24T08:00:45Z',
    });

    expect(run).toMatchObject({
      externalRunId: '77',
      prNumber: 19,
      status: 'success',
    });
  });
});

describe('ci-actions-provider API calls', () => {
  it('fetches GitHub workflow runs with proper headers and filters', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const fetcher: CiActionsHttpFetcher = async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.get('authorization') ?? '';
      return jsonResponse({
        workflow_runs: [
          {
            id: 1,
            name: 'CI',
            head_branch: 'main',
            head_sha: 'aaa',
            status: 'completed',
            conclusion: 'success',
          },
        ],
      });
    };

    const runs = await fetchWorkflowRuns(githubConn, 'acme/web', {
      branch: 'main',
      perPage: 10,
      fetcher,
    });
    expect(seenUrl).toBe(
      'https://api.github.com/repos/acme/web/actions/runs?per_page=10&branch=main',
    );
    expect(seenAuth).toBe('Bearer ghp_test');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('success');
  });

  it('fetches Forgejo workflow runs from bare array or workflow_runs wrapper', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const fetcher: CiActionsHttpFetcher = async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.get('authorization') ?? '';
      return jsonResponse([
        {
          id: 9,
          name: 'Build',
          head_branch: 'main',
          head_sha: 'bbb',
          status: 'running',
        },
      ]);
    };

    const runs = await fetchWorkflowRuns(forgejoConn, 'team/api', { fetcher });
    expect(seenUrl).toBe('https://git.example.com/api/v1/repos/team/api/actions/runs?limit=25');
    expect(seenAuth).toBe('token fj_test');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.externalRunId).toBe('9');
    expect(runs[0]?.status).toBe('running');
  });

  it('rejects unsupported providers', async () => {
    await expect(fetchWorkflowRuns(gitlabConn, 'acme/web')).rejects.toBeInstanceOf(HttpError);
  });

  it('extracts last 40 ANSI-stripped log lines and falls back to step summary', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `\u001B[31mline ${i + 1}\u001B[0m`);
    const excerpt = extractLogExcerpt(lines.join('\n'));
    expect(excerpt).not.toBeNull();
    expect(excerpt!).not.toContain('\u001B[31m');
    expect(excerpt!.split('\n')).toHaveLength(40);
    expect(excerpt!.startsWith('line 21')).toBe(true);
    expect(excerpt!.endsWith('line 60')).toBe(true);

    const summary = summarizeFailedJobs([
      {
        name: 'test',
        status: 'completed',
        conclusion: 'failure',
        steps: [
          { name: 'Checkout', status: 'completed', conclusion: 'success' },
          { name: 'Run unit tests', status: 'completed', conclusion: 'failure' },
        ],
      },
    ]);
    expect(summary).toContain('Job failed: test (failure)');
    expect(summary).toContain('Step failed: Run unit tests (failure)');
  });

  it('fetches failed job log excerpt from GitHub Actions', async () => {
    const calls: string[] = [];
    const fetcher: CiActionsHttpFetcher = async (url) => {
      calls.push(url);
      if (url.endsWith('/actions/runs/500/jobs?filter=latest&per_page=50')) {
        return jsonResponse({
          jobs: [
            { id: 10, name: 'lint', status: 'completed', conclusion: 'success' },
            { id: 20, name: 'test', status: 'completed', conclusion: 'failure' },
          ],
        });
      }
      if (url.endsWith('/actions/jobs/20/logs')) {
        return new Response('step 1\nError: assertion failed\n', { status: 200 });
      }
      return jsonResponse({}, 404);
    };

    const excerpt = await fetchFailedJobExcerpt(githubConn, 'acme/web', '500', { fetcher });
    expect(calls).toHaveLength(2);
    expect(excerpt).toBe('step 1\nError: assertion failed');
  });

  it('sends POST rerun and cancel requests to GitHub and Forgejo', async () => {
    const requests: { method?: string; url: string }[] = [];
    const fetcher: CiActionsHttpFetcher = async (url, init) => {
      requests.push({ method: init.method, url });
      return new Response(null, { status: 201 });
    };

    const ghRerun = await rerunWorkflow(githubConn, 'acme/web', '42', { fetcher });
    const ghCancel = await cancelWorkflow(githubConn, 'acme/web', '42', { fetcher });
    const fjRerun = await rerunWorkflow(forgejoConn, 'team/api', '99', { fetcher });
    const fjCancel = await cancelWorkflow(forgejoConn, 'team/api', '99', { fetcher });

    expect(ghRerun).toEqual({ ok: true, status: 201 });
    expect(ghCancel).toEqual({ ok: true, status: 201 });
    expect(fjRerun).toEqual({ ok: true, status: 201 });
    expect(fjCancel).toEqual({ ok: true, status: 201 });
    expect(requests).toEqual([
      { method: 'POST', url: 'https://api.github.com/repos/acme/web/actions/runs/42/rerun' },
      { method: 'POST', url: 'https://api.github.com/repos/acme/web/actions/runs/42/cancel' },
      {
        method: 'POST',
        url: 'https://git.example.com/api/v1/repos/team/api/actions/runs/99/rerun',
      },
      {
        method: 'POST',
        url: 'https://git.example.com/api/v1/repos/team/api/actions/runs/99/cancel',
      },
    ]);
  });
});

describe('ci-actions matching & deduplication logic', () => {
  it('matches exact, wildcard, and comma-separated rule patterns', () => {
    expect(matchesRulePattern('*', 'CI Build')).toBe(true);
    expect(matchesRulePattern('*', null)).toBe(true);
    expect(matchesRulePattern('CI Build', 'CI Build')).toBe(true);
    expect(matchesRulePattern('CI Build', 'CI Lint')).toBe(false);
    expect(matchesRulePattern('Deploy*', 'Deploy Production')).toBe(true);
    expect(matchesRulePattern('*-ci', 'backend-ci')).toBe(true);
    expect(matchesRulePattern('main, release/*, develop', 'main')).toBe(true);
    expect(matchesRulePattern('main, release/*, develop', 'release/2.0')).toBe(true);
    expect(matchesRulePattern('main, release/*, develop', 'feat/foo')).toBe(false);
    expect(matchesRulePattern('main', null)).toBe(false);
    expect(matchesRulePattern('', 'main')).toBe(false);
    // Regex metacharacters in literal pattern must be escaped.
    expect(matchesRulePattern('ci.yml', 'ciXyml')).toBe(false);
    expect(matchesRulePattern('ci.yml', 'ci.yml')).toBe(true);
  });

  it('picks the highest-priority enabled matching rule', () => {
    const rules: CiAutoIssueRuleRecord[] = [
      {
        id: 1,
        workspaceId: 1,
        projectId: 10,
        workflowPattern: '*',
        branchPattern: 'main',
        enabled: true,
        autoDelegateAgentId: null,
        priority: 2,
      },
      {
        id: 2,
        workspaceId: 1,
        projectId: 10,
        workflowPattern: 'Deploy*',
        branchPattern: 'main',
        enabled: true,
        autoDelegateAgentId: 7,
        priority: 0,
      },
      {
        id: 3,
        workspaceId: 1,
        projectId: 10,
        workflowPattern: 'Deploy*',
        branchPattern: '*',
        enabled: false,
        autoDelegateAgentId: 9,
        priority: 0,
      },
    ];

    expect(findMatchingAutoIssueRule(rules, 'Deploy Prod', 'main')?.id).toBe(2);
    expect(findMatchingAutoIssueRule(rules, 'Unit Tests', 'main')?.id).toBe(1);
    expect(findMatchingAutoIssueRule(rules, 'Unit Tests', 'feat/x')).toBeNull();
  });

  it('decides to comment on existing open issue instead of creating duplicate', () => {
    expect(shouldCreateNewIssueForFailure(123)).toEqual({ action: 'comment', issueId: 123 });
    expect(shouldCreateNewIssueForFailure(null)).toEqual({ action: 'create' });
    expect(shouldCreateNewIssueForFailure(undefined)).toEqual({ action: 'create' });
  });

  it('maps rule priority integers to issue priority strings', () => {
    expect(priorityNumberToIssuePriority(0)).toBe('urgent');
    expect(priorityNumberToIssuePriority(1)).toBe('high');
    expect(priorityNumberToIssuePriority(2)).toBe('medium');
    expect(priorityNumberToIssuePriority(3)).toBe('low');
    expect(priorityNumberToIssuePriority(4)).toBe('low');
  });

  it('formats failure issue and comment markdown cleanly', () => {
    const issueBody = formatFailureIssueBody(
      {
        repository: 'acme/web',
        workflowName: 'CI',
        branch: 'main',
        commitSha: 'abcdef123456',
        prNumber: 12,
        htmlUrl: 'https://github.com/acme/web/actions/runs/55',
        provider: 'github',
      },
      'Error: boom',
    );
    expect(issueBody).toContain('**Provider:** GitHub');
    expect(issueBody).toContain('`abcdef12`');
    expect(issueBody).toContain('#12');
    expect(issueBody).toContain('Error: boom');

    const commentBody = formatFailureCommentBody(
      {
        workflowName: 'CI',
        branch: 'main',
        commitSha: '1234567890',
        htmlUrl: 'https://github.com/acme/web/actions/runs/56',
        externalRunId: '56',
      },
      'Exit code 1',
    );
    expect(commentBody).toContain('Another failure occurred');
    expect(commentBody).toContain('`12345678`');
    expect(commentBody).toContain('run #56');
    expect(commentBody).toContain('Exit code 1');
  });
});
