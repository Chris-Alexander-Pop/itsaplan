import { describe, expect, it } from 'bun:test';
import { buildDeterministicRepoSummary } from '../../summaries';

describe('buildDeterministicRepoSummary', () => {
  const now = new Date('2026-12-25T12:00:00Z');

  it('summarizes 7d commits, closed issues, PRs, last agent run, and top 3 next tasks', () => {
    const summary = buildDeterministicRepoSummary({
      projectId: 10,
      projectName: 'Flightdeck',
      projectRef: 'core-fd',
      now,
      commits: [
        {
          occurredAt: new Date('2026-12-24T10:00:00Z'),
          summary: 'feat(dev-intel): add summaries\n\nextra body',
          insertions: 120,
          deletions: 15,
        },
        {
          occurredAt: new Date('2026-12-23T09:00:00Z'),
          summary: 'fix(sync): handle orphaned bead',
          insertions: 30,
          deletions: 10,
        },
        // Older than 7d — must be excluded from 7d digest.
        {
          occurredAt: new Date('2026-12-10T09:00:00Z'),
          summary: 'old commit',
          insertions: 999,
          deletions: 500,
        },
      ],
      closedIssues: [
        {
          issueId: 1,
          identifier: 'FD-1',
          title: 'Wire multigit route',
          beadId: 'bd-1',
          closedAt: new Date('2026-12-24T12:00:00Z'),
        },
        {
          issueId: 2,
          identifier: 'FD-2',
          title: 'Old closed issue',
          beadId: null,
          closedAt: new Date('2026-12-01T12:00:00Z'),
        },
      ],
      prs: [
        {
          number: 42,
          title: 'Add portfolio meta',
          state: 'merged',
          url: 'https://github.com/org/repo/pull/42',
          sourceBranch: 'feat/portfolio',
          updatedAt: new Date('2026-12-24T08:00:00Z'),
        },
        {
          number: 43,
          title: 'Improve ready queue',
          state: 'open',
          url: 'https://github.com/org/repo/pull/43',
          sourceBranch: 'feat/ready-queue',
          updatedAt: new Date('2026-12-25T08:00:00Z'),
        },
      ],
      lastAgentRun: {
        id: 77,
        status: 'success',
        lastError: null,
        createdAt: new Date('2026-12-25T09:00:00Z'),
        finishedAt: new Date('2026-12-25T09:05:00Z'),
      },
      nextTasks: [
        {
          issueId: 101,
          identifier: 'FD-101',
          title: 'Low task',
          projectRef: 'core-fd',
          sequenceNumber: 101,
          beadId: 'bd-101',
          claimCommand: 'bd update bd-101 --claim',
          score: 3.5,
          rankReasons: [],
        },
        {
          issueId: 102,
          identifier: 'FD-102',
          title: 'Critical blocker',
          projectRef: 'core-fd',
          sequenceNumber: 102,
          beadId: 'bd-102',
          claimCommand: 'bd update bd-102 --claim',
          score: 18.2,
          rankReasons: ['P0 project', 'Unblocks 4 tasks'],
        },
        {
          issueId: 103,
          identifier: 'FD-103',
          title: 'High priority fix',
          projectRef: 'core-fd',
          sequenceNumber: 103,
          beadId: 'bd-103',
          claimCommand: 'bd update bd-103 --claim',
          score: 12.1,
          rankReasons: ['High priority'],
        },
        {
          issueId: 104,
          identifier: 'FD-104',
          title: 'Medium follow-up',
          projectRef: 'core-fd',
          sequenceNumber: 104,
          beadId: null,
          claimCommand: null,
          score: 8.4,
          rankReasons: ['Aging ready'],
        },
      ],
    });

    expect(summary.generationMode).toBe('deterministic');
    expect(summary.commits7d.count).toBe(2);
    expect(summary.commits7d.insertions).toBe(150);
    expect(summary.commits7d.deletions).toBe(25);
    expect(summary.commits7d.topSubjects).toEqual([
      'feat(dev-intel): add summaries',
      'fix(sync): handle orphaned bead',
    ]);

    expect(summary.recentlyClosed.count).toBe(1);
    expect(summary.recentlyClosed.items[0]?.identifier).toBe('FD-1');

    expect(summary.prs.openCount).toBe(1);
    expect(summary.prs.mergedCount7d).toBe(1);

    expect(summary.lastAgentRun?.status).toBe('success');
    expect(summary.lastAgentRun?.id).toBe(77);

    expect(summary.nextTasks.map((t) => t.identifier)).toEqual(['FD-102', 'FD-103', 'FD-104']);
    expect(summary.latestWorkText).toContain('2 commits (+150/-25)');
    expect(summary.latestWorkText).toContain('1 closed issue');
    expect(summary.latestWorkText).toContain('1 merged, 1 open PRs');
    expect(summary.latestWorkText).toContain('Last agent run: success.');
    expect(summary.whatsNextText).toContain('FD-102 Critical blocker (P0 project).');
    expect(summary.whatsNextText).toContain('3 more unblocked.');
  });

  it('handles an empty repository cleanly', () => {
    const summary = buildDeterministicRepoSummary({
      projectId: 11,
      projectName: 'EmptyRepo',
      projectRef: 'core-em',
      now,
      commits: [],
      closedIssues: [],
      prs: [],
      lastAgentRun: null,
      nextTasks: [],
    });

    expect(summary.commits7d.count).toBe(0);
    expect(summary.recentlyClosed.count).toBe(0);
    expect(summary.prs.openCount).toBe(0);
    expect(summary.prs.mergedCount7d).toBe(0);
    expect(summary.lastAgentRun).toBeNull();
    expect(summary.nextTasks).toEqual([]);
    expect(summary.latestWorkText).toBe(
      'No commits, closed issues, or PR activity recorded in the last 7 days.',
    );
    expect(summary.whatsNextText).toBe('No unblocked ready tasks queued right now.');
  });

  it('changes sourceKey when underlying commits or tasks change', () => {
    const base = {
      projectId: 12,
      projectName: 'App',
      projectRef: 'core-ap',
      now,
      commits: [
        {
          occurredAt: new Date('2026-12-24T10:00:00Z'),
          summary: 'init',
          insertions: 10,
          deletions: 0,
        },
      ],
      closedIssues: [],
      prs: [],
      lastAgentRun: null,
      nextTasks: [],
    };
    const s1 = buildDeterministicRepoSummary(base);
    const s2 = buildDeterministicRepoSummary({
      ...base,
      commits: [
        ...base.commits,
        {
          occurredAt: new Date('2026-12-25T10:00:00Z'),
          summary: 'second',
          insertions: 5,
          deletions: 2,
        },
      ],
    });
    expect(s1.sourceKey).not.toBe(s2.sourceKey);
  });
});
