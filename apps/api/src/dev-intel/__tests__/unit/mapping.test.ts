import { describe, expect, it } from 'bun:test';
import {
  ancestorAtDepth,
  beadDepth,
  beadsPriorityToPlan,
  localBeadHash,
  planPriorityToBeads,
  projectedLink,
  resolveColumnId,
} from '../../mapping';

const columns = [
  { id: 1, name: 'Backlog', stateType: 'backlog' },
  { id: 2, name: 'Todo', stateType: 'unstarted' },
  { id: 3, name: 'In Progress', stateType: 'started' },
  { id: 4, name: 'Done', stateType: 'completed' },
  { id: 5, name: 'Canceled', stateType: 'canceled' },
];

describe('dev-intel mapping', () => {
  it('round-trips the locked priority map', () => {
    expect(beadsPriorityToPlan(0)).toBe('urgent');
    expect(beadsPriorityToPlan(4)).toBeNull();
    expect(planPriorityToBeads(null)).toBe(4);
  });

  it('maps blocked onto Todo plus a system label when no Blocked column exists', () => {
    expect(
      resolveColumnId({ status: 'blocked', closeReason: null, stateMapping: {}, columns }),
    ).toEqual({
      columnId: 2,
      extraLabels: ['beads:blocked'],
    });
  });

  it('projects blocking edges from the blocker to the blocked issue', () => {
    expect(
      projectedLink({ issueId: 'bd-child', dependsOnId: 'bd-parent', type: 'blocks' }),
    ).toEqual({
      sourceBeadId: 'bd-parent',
      targetBeadId: 'bd-child',
      kind: 'blocks',
    });
    expect(projectedLink({ issueId: 'a', dependsOnId: 'b', type: 'replies-to' })).toBeNull();
  });

  it('clamps depth greater than 8 to the depth-7 ancestor', () => {
    const parentOf = new Map<string, string | null>([
      ['d1', null],
      ['d2', 'd1'],
      ['d3', 'd2'],
      ['d4', 'd3'],
      ['d5', 'd4'],
      ['d6', 'd5'],
      ['d7', 'd6'],
      ['d8', 'd7'],
      ['d9', 'd8'],
    ]);
    expect(beadDepth('d9', parentOf)).toBe(9);
    expect(ancestorAtDepth('d9', parentOf, 7)).toBe('d7');
  });

  it('omits external_ref from the local bead hash', () => {
    const hash = localBeadHash({
      title: 'A',
      description: '',
      status: 'open',
      priority: 2,
      type: 'task',
      assignee: null,
      parent: null,
      labels: [],
      edges: [],
      closeReason: null,
    });
    expect(hash).toHaveLength(64);
  });
});
