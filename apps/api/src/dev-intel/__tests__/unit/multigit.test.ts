import { describe, expect, it } from 'bun:test';
import { computeAttentionScore, sortMultigitRepos, type AttentionSignals } from '../../multigit';

const CLEAN: AttentionSignals = {
  inMergeOrRebase: false,
  stagedCount: 0,
  unstagedCount: 0,
  untrackedCount: 0,
  aheadCount: 0,
  behindCount: 0,
  upstreamDrift: 0,
  openPrCount: 0,
  failingCiCount: 0,
  criticalIssueCount: 0,
};

describe('computeAttentionScore', () => {
  it('returns 0 and no reasons for a clean repository', () => {
    expect(computeAttentionScore(CLEAN)).toEqual({
      attentionScore: 0,
      attentionReasons: [],
    });
  });

  it('scores every actionable signal with clear reasons', () => {
    const merge = computeAttentionScore({ ...CLEAN, inMergeOrRebase: true });
    expect(merge.attentionScore).toBeGreaterThan(0);
    expect(merge.attentionReasons).toContain('Merge or rebase in progress');

    const ci = computeAttentionScore({ ...CLEAN, failingCiCount: 2 });
    expect(ci.attentionScore).toBeGreaterThan(0);
    expect(ci.attentionReasons).toContain('2 failing CI runs');

    const critical = computeAttentionScore({ ...CLEAN, criticalIssueCount: 1 });
    expect(critical.attentionScore).toBeGreaterThan(0);
    expect(critical.attentionReasons).toContain('1 critical open issue');

    const dirty = computeAttentionScore({
      ...CLEAN,
      stagedCount: 1,
      unstagedCount: 2,
      untrackedCount: 1,
    });
    expect(dirty.attentionScore).toBeGreaterThan(0);
    expect(dirty.attentionReasons).toContain('4 dirty files');

    const ahead = computeAttentionScore({ ...CLEAN, aheadCount: 3 });
    expect(ahead.attentionScore).toBeGreaterThan(0);
    expect(ahead.attentionReasons).toContain('3 commits ahead (push pending)');

    const pr = computeAttentionScore({ ...CLEAN, openPrCount: 1 });
    expect(pr.attentionScore).toBeGreaterThan(0);
    expect(pr.attentionReasons).toContain('1 open PR');

    const behind = computeAttentionScore({ ...CLEAN, behindCount: 4 });
    expect(behind.attentionScore).toBeGreaterThan(0);
    expect(behind.attentionReasons).toContain('4 commits behind remote');

    const drift = computeAttentionScore({ ...CLEAN, upstreamDrift: 5 });
    expect(drift.attentionScore).toBeGreaterThan(0);
    expect(drift.attentionReasons).toContain('5 commits behind upstream');
  });

  it('floats all repos with attention signals above clean repos', () => {
    const make = (displayName: string, signals: Partial<AttentionSignals>) => ({
      displayName,
      ...computeAttentionScore({ ...CLEAN, ...signals }),
    });

    const sorted = sortMultigitRepos([
      make('alpha-clean', {}),
      make('z-clean', {}),
      make('drift-only', { upstreamDrift: 2 }),
      make('open-pr', { openPrCount: 1 }),
      make('pending-push', { aheadCount: 1 }),
      make('dirty', { unstagedCount: 2 }),
      make('critical', { criticalIssueCount: 1 }),
      make('failing-ci', { failingCiCount: 1 }),
      make('merge-conflict', { inMergeOrRebase: true }),
    ]);

    const names = sorted.map((r) => r.displayName);
    expect(names.slice(-2)).toEqual(['alpha-clean', 'z-clean']);
    expect(names[0]).toBe('merge-conflict');
    expect(names[1]).toBe('failing-ci');
    expect(sorted[0]!.attentionScore).toBeGreaterThan(sorted[1]!.attentionScore);
    expect(sorted[sorted.length - 3]!.attentionScore).toBeGreaterThan(0);
    expect(sorted[sorted.length - 1]!.attentionScore).toBe(0);
  });
});
