import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureBeadsRepo, readBeads, readDoltHead } from '../bd';

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'beads-bridge-bd-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

describe('bd reads', () => {
  it('lists beads and batches dependency edges', () => {
    const dir = tempRepo();
    ensureBeadsRepo(dir);
    const parent = spawnSync('bd', ['create', 'Parent', '--json'], { cwd: dir, encoding: 'utf8' });
    const child = spawnSync('bd', ['create', 'Child', '--json'], { cwd: dir, encoding: 'utf8' });
    const blocker = spawnSync('bd', ['create', 'Blocker', '--json'], {
      cwd: dir,
      encoding: 'utf8',
    });
    const parentId = JSON.parse(parent.stdout).id as string;
    const childId = JSON.parse(child.stdout).id as string;
    const blockerId = JSON.parse(blocker.stdout).id as string;
    spawnSync('bd', ['dep', 'add', childId, parentId, '--type', 'parent-child'], { cwd: dir });
    spawnSync('bd', ['dep', 'add', childId, blockerId, '--type', 'blocks'], { cwd: dir });

    const beads = readBeads(dir);
    const childBead = beads.find((bead) => bead.id === childId)!;
    expect(childBead.parent).toBe(parentId);
    expect(childBead.edges.some((edge) => edge.type === 'blocks')).toBe(true);
    expect(readDoltHead(dir)).toBeTruthy();
  }, 30000);
});
