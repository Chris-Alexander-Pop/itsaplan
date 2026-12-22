import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureBeadsRepo, readMemories } from '../bd';

describe('bd memories', () => {
  it('reads remembered insights as key/content pairs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beads-bridge-mem-'));
    spawnSync('git', ['init', '-q'], { cwd: dir });
    ensureBeadsRepo(dir);
    spawnSync('bd', ['remember', 'auth module uses JWT', '--key', 'auth-jwt'], { cwd: dir });
    expect(readMemories(dir)).toEqual([{ key: 'auth-jwt', content: 'auth module uses JWT' }]);
  }, 30000);
});
