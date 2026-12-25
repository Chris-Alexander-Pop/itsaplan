import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_WEIGHTS,
  addEdge,
  beadPriority,
  deadlineDaysUntil,
  downstreamCount,
  explainLeverage,
  leverageScore,
  nativePriority,
  projectPriorityBoost,
  stalenessFromAge,
  urgencyFromDays,
} from '../../leverage';

describe('leverage score', () => {
  it('uses the default weights and native priority mapping', () => {
    expect(nativePriority('urgent')).toBe(4);
    expect(nativePriority('high')).toBe(3);
    expect(nativePriority('medium')).toBe(2);
    expect(nativePriority('low')).toBe(1);
    expect(nativePriority(null)).toBe(0);
    expect(beadPriority(0)).toBe(4);
    expect(beadPriority(2)).toBe(2);
    const scored = leverageScore({ priority: 4, unblocks: 1, urgency: 2, staleness: 1 });
    expect(scored.score).toBe(
      DEFAULT_WEIGHTS.wp * 4 +
        DEFAULT_WEIGHTS.wu * Math.log2(2) +
        DEFAULT_WEIGHTS.wd * 2 +
        DEFAULT_WEIGHTS.ws * 1,
    );
  });

  it('honors weight overrides', () => {
    const scored = leverageScore(
      { priority: 2, unblocks: 0, urgency: 0, staleness: 0 },
      { wp: 10, wu: 0, wd: 0, ws: 0 },
    );
    expect(scored.score).toBe(20);
  });

  it('counts recursive downstream work and ignores cycles', () => {
    const graph = new Map<number, number[]>();
    addEdge(graph, 1, 2);
    addEdge(graph, 2, 3);
    addEdge(graph, 3, 1);
    expect(downstreamCount(1, graph)).toBe(2);
    expect(downstreamCount(2, graph)).toBe(2);
  });

  it('maps urgency and staleness bands', () => {
    expect(urgencyFromDays(null)).toBe(0);
    expect(urgencyFromDays(15)).toBe(0);
    expect(urgencyFromDays(14)).toBe(1);
    expect(urgencyFromDays(8)).toBe(1);
    expect(urgencyFromDays(7)).toBe(2);
    expect(urgencyFromDays(2)).toBe(2);
    expect(urgencyFromDays(1)).toBe(3);
    expect(urgencyFromDays(-2)).toBe(3);
    const now = new Date('2026-12-22T00:00:00Z');
    expect(stalenessFromAge(false, new Date('2026-12-01T00:00:00Z'), now)).toBe(0);
    expect(stalenessFromAge(true, new Date('2026-12-21T00:00:00Z'), now)).toBe(0);
    expect(stalenessFromAge(true, new Date('2026-12-18T00:00:00Z'), now)).toBe(1);
    expect(stalenessFromAge(true, new Date('2026-12-10T00:00:00Z'), now)).toBe(2);
  });

  it('normalizes project priority so P0 boosts highest and respects w_proj', () => {
    expect(projectPriorityBoost(0)).toBe(1);
    expect(projectPriorityBoost(1)).toBe(0.75);
    expect(projectPriorityBoost(2)).toBe(0.5);
    expect(projectPriorityBoost(3)).toBe(0.25);
    expect(projectPriorityBoost(4)).toBe(0);
    expect(projectPriorityBoost(null)).toBe(0);

    const p0 = leverageScore({ priority: 2, unblocks: 0, urgency: 0, staleness: 0, projectPriority: 0 });
    const p2 = leverageScore({ priority: 2, unblocks: 0, urgency: 0, staleness: 0, projectPriority: 2 });
    const p4 = leverageScore({ priority: 2, unblocks: 0, urgency: 0, staleness: 0, projectPriority: 4 });

    expect(p0.projectBoost).toBe(1);
    expect(p0.score - p4.score).toBe(DEFAULT_WEIGHTS.w_proj);
    expect(p0.score).toBeGreaterThan(p2.score);
    expect(p2.score).toBeGreaterThan(p4.score);

    const custom = leverageScore(
      { priority: 0, unblocks: 0, urgency: 0, staleness: 0, projectPriority: 0 },
      { wp: 3, wu: 2.5, wd: 2, ws: 0.75, w_proj: 5 },
    );
    expect(custom.score).toBe(5);
  });

  it('boosts urgency from approaching project deadlines', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    expect(deadlineDaysUntil('2026-12-27T00:00:00Z', now)).toBe(2);
    expect(deadlineDaysUntil('2026-12-24T00:00:00Z', now)).toBe(-1);
    expect(deadlineDaysUntil(null, now)).toBeNull();

    const far = leverageScore({
      priority: 1,
      unblocks: 0,
      urgency: 0,
      staleness: 0,
      projectDeadlineAt: '2027-02-01T00:00:00Z',
      now,
    });
    const soon = leverageScore({
      priority: 1,
      unblocks: 0,
      urgency: 0,
      staleness: 0,
      projectDeadlineAt: '2026-12-27T00:00:00Z',
      now,
    });
    const overdue = leverageScore({
      priority: 1,
      unblocks: 0,
      urgency: 0,
      staleness: 0,
      projectDeadlineAt: '2026-12-23T00:00:00Z',
      now,
    });

    expect(far.urgency).toBe(0);
    expect(soon.urgency).toBe(2);
    expect(overdue.urgency).toBe(3);
    expect(overdue.score).toBeGreaterThan(soon.score);
    expect(soon.score).toBeGreaterThan(far.score);
  });

  it('explains leverage score with crisp rankReasons badges', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    expect(
      explainLeverage({
        priority: 4,
        unblocks: 4,
        urgency: 2,
        staleness: 2,
        projectPriority: 0,
        projectDeadlineAt: '2026-12-27T00:00:00Z',
        now,
      }),
    ).toEqual([
      'P0 project',
      'Project deadline in 2d',
      'Urgent issue',
      'Unblocks 4 tasks',
      'Stale ready',
    ]);

    expect(
      explainLeverage({
        priority: 3,
        unblocks: 1,
        urgency: 3,
        staleness: 1,
        projectPriority: 1,
        projectDeadlineAt: '2026-12-23T00:00:00Z',
        now,
      }),
    ).toEqual([
      'P1 project',
      'Project overdue by 2d',
      'High priority',
      'Unblocks 1 task',
      'Aging ready',
    ]);

    expect(
      explainLeverage({
        priority: 1,
        unblocks: 0,
        urgency: 0,
        staleness: 0,
        projectPriority: 3,
      }),
    ).toEqual([]);
  });
});
