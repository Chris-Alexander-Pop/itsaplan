import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('beads-bridge unlinked pull', () => {
  const source = readFileSync(resolve(import.meta.dir, '../sync.ts'), 'utf8');

  it('creates every unlinked bead before pushing parents and links', () => {
    const createLoop = source.indexOf('for (const issue of pull.unlinked)');
    const parentPass = source.indexOf('for (const issue of [...pull.issues, ...pull.unlinked])');
    const linkedPush = source.indexOf('parsed?.key === stored.projectKey');
    expect(createLoop).toBeGreaterThan(-1);
    expect(parentPass).toBeGreaterThan(createLoop);
    expect(linkedPush).toBeGreaterThan(parentPass);
    expect(source).not.toContain('await api.push(stored.bindingId, [toPushBead(created)])');
    expect(source).not.toContain('createdIds.includes(bead.id)');
  });

  it('does not skip a linked issue whose parent or links drifted', () => {
    expect(source).toContain('parentMatches &&');
    expect(source).toContain('linksAlreadyApplied(bead, issue, beadByIssue)');
  });
});
