import { describe, expect, it } from 'bun:test';
import type { PullRequestDetail } from '../../pulls-provider';
import {
  buildPrFixPrompt,
  buildPrReviewPrompt,
  selectLatestFailedCiRuns,
  truncateText,
} from '../../pr-dispatch';

function makePrDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    pullRequest: {
      repositoryFullName: 'acme/flightdeck',
      provider: 'github',
      number: 42,
      title: 'Add webhook signature check',
      body: 'Validates HMAC-SHA256 headers before processing webhook payloads.',
      state: 'open',
      draft: false,
      author: { login: 'alice', avatarUrl: null },
      headBranch: 'feat/webhook-hmac',
      baseBranch: 'main',
      headSha: 'abc123def4567890fedcba',
      htmlUrl: 'https://github.com/acme/flightdeck/pull/42',
      additions: 48,
      deletions: 7,
      changedFiles: 2,
      mergeable: true,
      reviewDecision: 'changes_requested',
      ciStatus: 'failure',
      labels: [{ name: 'security', color: '#ff0000' }],
      createdAt: '2026-12-20T10:00:00.000Z',
      updatedAt: '2026-12-21T12:00:00.000Z',
    },
    files: [
      {
        filename: 'apps/api/src/webhooks.ts',
        previousFilename: null,
        status: 'modified',
        additions: 30,
        deletions: 5,
        patch: '@@ -1,3 +1,5 @@\n+import { timingSafeEqual } from "crypto";\n export function verify() {}',
      },
      {
        filename: 'apps/api/src/webhooks-old.ts',
        previousFilename: 'apps/api/src/legacy.ts',
        status: 'renamed',
        additions: 18,
        deletions: 2,
        patch: '@@ -10,2 +10,4 @@\n-old()\n+new()',
      },
    ],
    reviews: [
      {
        id: '1',
        author: { login: 'bob', avatarUrl: null },
        state: 'CHANGES_REQUESTED',
        body: 'Handle missing header case before calling Buffer.from.',
        submittedAt: '2026-12-21T10:00:00.000Z',
        htmlUrl: null,
      },
      {
        id: '2',
        author: { login: 'carol', avatarUrl: null },
        state: 'CHANGES_REQUESTED',
        body: 'Old request that was later approved.',
        submittedAt: '2026-12-21T08:00:00.000Z',
        htmlUrl: null,
      },
      {
        id: '3',
        author: { login: 'carol', avatarUrl: null },
        state: 'APPROVED',
        body: 'Looks good now!',
        submittedAt: '2026-12-21T11:00:00.000Z',
        htmlUrl: null,
      },
    ],
    comments: [
      {
        id: 'c1',
        author: { login: 'bob', avatarUrl: null },
        body: 'Check buffer length equality before timingSafeEqual.',
        path: 'apps/api/src/webhooks.ts',
        line: 14,
        createdAt: '2026-12-21T10:05:00.000Z',
        updatedAt: '2026-12-21T10:05:00.000Z',
        htmlUrl: null,
        kind: 'review_comment',
      },
      {
        id: 'c2',
        author: { login: 'dave', avatarUrl: null },
        body: 'Also add a test with an empty signature string.',
        path: null,
        line: null,
        createdAt: '2026-12-21T10:10:00.000Z',
        updatedAt: '2026-12-21T10:10:00.000Z',
        htmlUrl: null,
        kind: 'issue_comment',
      },
    ],
    checks: [
      {
        id: 'chk1',
        name: 'CI / test',
        status: 'failure',
        conclusion: 'failure',
        url: 'https://github.com/acme/flightdeck/actions/runs/999',
        updatedAt: null,
      },
      {
        id: 'chk2',
        name: 'lint',
        status: 'failure',
        conclusion: 'failure',
        url: 'https://github.com/acme/flightdeck/actions/runs/1000',
        updatedAt: null,
      },
      {
        id: 'chk3',
        name: 'build',
        status: 'success',
        conclusion: 'success',
        url: null,
        updatedAt: null,
      },
    ],
    ...overrides,
  };
}

describe('truncateText', () => {
  it('returns input unchanged when within limit', () => {
    const result = truncateText('hello world', 50, 'diff');
    expect(result).toEqual({ text: 'hello world', truncated: false });
  });

  it('truncates long input with an explicit notice', () => {
    const result = truncateText('a'.repeat(120), 40, 'CI log');
    expect(result.truncated).toBe(true);
    expect(result.text).toContain('CI log truncated: 80 more characters omitted');
  });
});

describe('buildPrReviewPrompt', () => {
  it('includes repo, PR metadata, changed files, diff excerpt, rubric, and verdicts', () => {
    const prompt = buildPrReviewPrompt(makePrDetail(), {
      extraInstructions: 'Pay close attention to crypto helpers.',
    });

    expect(prompt).toContain('acme/flightdeck');
    expect(prompt).toContain('#42');
    expect(prompt).toContain('`feat/webhook-hmac` -> `main`');
    expect(prompt).toContain('`abc123def456`');
    expect(prompt).toContain('apps/api/src/webhooks.ts');
    expect(prompt).toContain('from `apps/api/src/legacy.ts`');
    expect(prompt).toContain('timingSafeEqual');
    expect(prompt).toContain('Bugs & Correctness');
    expect(prompt).toContain('Security');
    expect(prompt).toContain('Edge Cases');
    expect(prompt).toContain('Tests & Verification');
    expect(prompt).toContain('APPROVE');
    expect(prompt).toContain('REQUEST_CHANGES');
    expect(prompt).toContain('COMMENT');
    expect(prompt).toContain('Pay close attention to crypto helpers.');
  });

  it('safely truncates very large diffs and adds a truncation notice', () => {
    const bigPatch = '@@ -1,500 +1,500 @@\n' + '+const line = "x";\n'.repeat(2_000);
    const detail = makePrDetail({
      files: [
        {
          filename: 'src/huge-a.ts',
          previousFilename: null,
          status: 'modified',
          additions: 2000,
          deletions: 0,
          patch: bigPatch,
        },
        {
          filename: 'src/huge-b.ts',
          previousFilename: null,
          status: 'modified',
          additions: 500,
          deletions: 0,
          patch: '@@ -1,10 +1,10 @@\n+export const omitted = true;',
        },
      ],
    });

    const prompt = buildPrReviewPrompt(detail, { maxDiffChars: 600 });

    expect(prompt).toContain('Diff excerpt truncated at 600 characters');
    expect(prompt).toContain('1 additional file patch omitted');
    expect(prompt).not.toContain('omitted = true');
    expect(prompt).toContain('git diff main...feat/webhook-hmac');
  });
});

describe('buildPrFixPrompt', () => {
  it('extracts unresolved change requests, review comments, and CI error excerpts', () => {
    const prompt = buildPrFixPrompt(
      makePrDetail(),
      [
        {
          workflowName: 'CI / test',
          externalRunId: '999',
          status: 'failed',
          commitSha: 'abc123def456',
          htmlUrl: 'https://github.com/acme/flightdeck/actions/runs/999',
          errorExcerpt: 'TypeError: Cannot read properties of undefined (reading "length")',
        },
      ],
      { extraInstructions: 'Keep the helper signature backwards-compatible.' },
    );

    expect(prompt).toContain('acme/flightdeck');
    expect(prompt).toContain('PR #42');
    expect(prompt).toContain('`feat/webhook-hmac`');
    // Active REQUEST_CHANGES from bob is included; superseded one from carol is excluded.
    expect(prompt).toContain('@bob (CHANGES_REQUESTED)');
    expect(prompt).toContain('Handle missing header case');
    expect(prompt).not.toContain('Old request that was later approved.');
    // Inline review comment with file:line and issue comment both included.
    expect(prompt).toContain('apps/api/src/webhooks.ts:14');
    expect(prompt).toContain('Check buffer length equality before timingSafeEqual.');
    expect(prompt).toContain('Also add a test with an empty signature string.');
    // Enriched CI error excerpt + uncovered failing check ("lint"), excluding passing "build".
    expect(prompt).toContain('### CI / test');
    expect(prompt).toContain('Run #999');
    expect(prompt).toContain('TypeError: Cannot read properties of undefined');
    expect(prompt).toContain('**lint**');
    expect(prompt).not.toContain('**build**');
    // Extra instructions + workflow steps.
    expect(prompt).toContain('Keep the helper signature backwards-compatible.');
    expect(prompt).toContain('push updates to `feat/webhook-hmac`');
  });

  it('truncates oversized CI error excerpts and caps comment count', () => {
    const comments = Array.from({ length: 10 }, (_, idx) => ({
      id: `rc-${idx}`,
      author: { login: 'reviewer', avatarUrl: null },
      body: `Review comment #${idx}`,
      path: `src/file-${idx}.ts`,
      line: idx + 1,
      createdAt: `2026-12-21T10:0${idx}:00.000Z`,
      updatedAt: `2026-12-21T10:0${idx}:00.000Z`,
      htmlUrl: null,
      kind: 'review_comment' as const,
    }));

    const prompt = buildPrFixPrompt(
      makePrDetail({ comments, checks: [], reviews: [] }),
      [
        {
          workflowName: 'CI / e2e',
          errorExcerpt: 'ERROR LINE\n'.repeat(300),
        },
      ],
      { maxExcerptChars: 200, maxComments: 3 },
    );

    expect(prompt).toContain('CI error excerpt truncated');
    expect(prompt).toContain('Review comment #0');
    expect(prompt).toContain('Review comment #2');
    expect(prompt).not.toContain('Review comment #3');
  });

  it('renders a helpful fallback context block when no CI or review items exist', () => {
    const prompt = buildPrFixPrompt(
      makePrDetail({ reviews: [], comments: [], checks: [] }),
      [],
    );

    expect(prompt).toContain('No failing CI runs or explicit change requests were captured automatically.');
  });
});

describe('selectLatestFailedCiRuns', () => {
  it('keeps only workflows whose newest run failed', () => {
    const result = selectLatestFailedCiRuns([
      { workflowName: 'CI / test', status: 'success', id: 4 },
      { workflowName: 'CI / test', status: 'failed', id: 3 },
      { workflowName: 'CI / lint', status: 'failed', id: 2 },
      { workflowName: 'ci / lint', status: 'success', id: 1 },
    ]);

    expect(result).toEqual([{ workflowName: 'CI / lint', status: 'failed', id: 2 }]);
  });
});
