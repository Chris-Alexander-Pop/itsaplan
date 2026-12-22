import { describe, expect, it } from 'bun:test';
import {
  formatExternalRef,
  localBeadHash,
  parseExternalRef,
  planPriorityToBeads,
  planStateToBeadsStatus,
} from '../mapping';

describe('beads-bridge mapping', () => {
  it('maps unset Plan priority to Beads 4', () => {
    expect(planPriorityToBeads(null)).toBe(4);
    expect(planPriorityToBeads('urgent')).toBe(0);
  });

  it('keeps raw Beads status when the remote column still matches', () => {
    expect(planStateToBeadsStatus('started', 'hooked')).toBe('hooked');
    expect(planStateToBeadsStatus('unstarted', 'blocked')).toBe('blocked');
    expect(planStateToBeadsStatus('completed', 'open')).toBe('closed');
  });

  it('excludes external_ref and updated_at from the local content hash', () => {
    const base = {
      title: 'Ship',
      description: 'Now',
      status: 'open',
      priority: 2,
      type: 'task',
      assignee: null,
      parent: null,
      labels: ['alpha'],
      edges: [],
      closeReason: null,
    };
    expect(localBeadHash(base)).toBe(localBeadHash({ ...base, labels: ['alpha'] }));
    expect(parseExternalRef(formatExternalRef('MKT', 12))).toEqual({ key: 'MKT', issueId: 12 });
  });
});
