import { describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { beadIdFromSubject, parseGitLog, readGitHeads, readGitLog } from '../git-log';

describe('git log telemetry', () => {
  it('parses bead ids from commit subjects', () => {
    expect(beadIdFromSubject('feat(auth): refresh tokens [bd-a3f8]')).toBe('bd-a3f8');
    expect(beadIdFromSubject('no bead here')).toBeNull();
  });

  it('parses numstat records from git log output', () => {
    const text = [
      '\x1eabc123\x1fAda\x1f2026-12-22T08:00:00Z\x1ffeat: tokens [bd-a3f8]\x1fHEAD -> main',
      '10\t1\tsrc/auth.ts',
      '2\t0\tREADME.md',
      '',
    ].join('\n');
    expect(parseGitLog(text)).toEqual([
      {
        sha: 'abc123',
        author: 'Ada',
        occurredAt: '2026-12-22T08:00:00Z',
        subject: 'feat: tokens [bd-a3f8]',
        branch: 'main',
        filesChanged: 2,
        insertions: 12,
        deletions: 1,
        beadId: 'bd-a3f8',
      },
    ]);
  });

  it('reads commits from a real repository and skips scanned heads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beads-bridge-git-'));
    spawnSync('git', ['init', '-q'], { cwd: dir });
    spawnSync('git', ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git'], {
      cwd: dir,
    });
    spawnSync('git', ['config', 'user.email', 'dev@example.test'], { cwd: dir });
    spawnSync('git', ['config', 'user.name', 'Dev'], { cwd: dir });
    writeFileSync(join(dir, 'README.md'), 'one\n');
    spawnSync('git', ['add', 'README.md'], { cwd: dir });
    spawnSync('git', ['commit', '-qm', 'first [bd-aaa]'], { cwd: dir });
    const first = readGitLog(dir);
    expect(first).toHaveLength(1);
    expect(first[0]!.beadId).toBe('bd-aaa');
    expect(first[0]!.filesChanged).toBe(1);
    const heads = readGitHeads(dir);
    writeFileSync(join(dir, 'README.md'), 'two\n');
    spawnSync('git', ['add', 'README.md'], { cwd: dir });
    spawnSync('git', ['commit', '-qm', 'second'], { cwd: dir });
    const next = readGitLog(dir, { heads });
    expect(next).toHaveLength(1);
    expect(next[0]!.subject).toBe('second');
  });
});
