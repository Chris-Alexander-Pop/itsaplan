import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_WEIGHTS,
  addEdge,
  beadPriority,
  downstreamCount,
  leverageScore,
  nativePriority,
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
});
