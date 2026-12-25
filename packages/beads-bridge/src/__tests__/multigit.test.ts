import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  STATUS_SUMMARY_CAP,
  resetMultigitHashCache,
  scanMultigitSnapshot,
  syncMultigitSnapshot,
} from '../multigit';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function commitWithUpstreamFixture(cwd: string, message: string): void {
  const hasUpstream = spawnSync('git', ['remote', 'get-url', 'upstream'], {
    cwd,
    encoding: 'utf8',
  }).status === 0;
  if (!hasUpstream) {
    git(cwd, ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git']);
  }
  git(cwd, ['commit', '-qm', message]);
  if (!hasUpstream) {
    git(cwd, ['remote', 'remove', 'upstream']);
  }
}

function initRepo(prefix = 'beads-multigit-'): string {
  const dir = makeTempDir(prefix);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'dev@example.test']);
  git(dir, ['config', 'user.name', 'Dev']);
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  git(dir, ['add', 'README.md']);
  commitWithUpstreamFixture(dir, 'initial commit');
  return dir;
}

afterEach(() => {
  resetMultigitHashCache();
  delete process.env.BEADS_BRIDGE_CONFIG_DIR;
  delete process.env.FLIGHTDECK_API_KEY;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('scanMultigitSnapshot', () => {
  it('scans a clean repository with deterministic snapshotHash', () => {
    const dir = initRepo();
    const first = scanMultigitSnapshot(dir, 'devbox');
    const second = scanMultigitSnapshot(dir, 'devbox');

    expect(first.machineId).toBe('devbox');
    expect(first.repoPath).toBe(dir);
    expect(first.currentBranch).toBe('main');
    expect(first.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(first.stagedCount).toBe(0);
    expect(first.unstagedCount).toBe(0);
    expect(first.untrackedCount).toBe(0);
    expect(first.aheadCount).toBe(0);
    expect(first.behindCount).toBe(0);
    expect(first.upstreamDrift).toBe(0);
    expect(first.inMergeOrRebase).toBe(false);
    expect(first.statusSummary).toEqual([]);
    expect(first.branches).toHaveLength(1);
    expect(first.branches[0]?.isCurrent).toBe(true);
    expect(first.branches[0]?.name).toBe('main');
    expect(first.worktrees).toHaveLength(1);
    expect(first.worktrees[0]?.isMain).toBe(true);
    expect(first.worktrees[0]?.branch).toBe('main');
    expect(first.snapshotHash).toBe(second.snapshotHash);
  });

  it('tracks staged, unstaged, untracked, and spaced filenames', () => {
    const dir = initRepo();
    const baseline = scanMultigitSnapshot(dir, 'devbox');

    writeFileSync(join(dir, 'staged file.txt'), 'staged\n');
    git(dir, ['add', 'staged file.txt']);
    writeFileSync(join(dir, 'README.md'), 'modified\n');
    writeFileSync(join(dir, 'untracked.txt'), 'new\n');

    const snap = scanMultigitSnapshot(dir, 'devbox');
    expect(snap.stagedCount).toBe(1);
    expect(snap.unstagedCount).toBe(1);
    expect(snap.untrackedCount).toBe(1);
    expect(snap.statusSummary).toEqual([
      { path: 'README.md', indexStatus: '.', worktreeStatus: 'M' },
      { path: 'staged file.txt', indexStatus: 'A', worktreeStatus: '.' },
      { path: 'untracked.txt', indexStatus: '?', worktreeStatus: '?' },
    ]);
    expect(snap.snapshotHash).not.toBe(baseline.snapshotHash);
  });

  it('parses ahead/behind tracking branch counts, multiple branches, and remotes', () => {
    const bare = makeTempDir('beads-multigit-origin-');
    git(bare, ['init', '-q', '--bare', '-b', 'main']);

    const dir = initRepo();
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-qu', 'origin', 'main']);

    // Create a second clone to push an upstream commit onto origin/main
    const other = makeTempDir('beads-multigit-other-');
    git(other, ['clone', '-q', bare, 'clone']);
    const otherRepo = join(other, 'clone');
    git(otherRepo, ['config', 'user.email', 'other@example.test']);
    git(otherRepo, ['config', 'user.name', 'Other']);
    writeFileSync(join(otherRepo, 'remote.txt'), 'remote change\n');
    git(otherRepo, ['add', 'remote.txt']);
    commitWithUpstreamFixture(otherRepo, 'remote commit');
    git(otherRepo, ['push', '-q', 'origin', 'main']);

    git(dir, ['fetch', '-q', 'origin']);

    // Add two local commits on main (ahead 2, behind 1)
    writeFileSync(join(dir, 'local1.txt'), '1\n');
    git(dir, ['add', 'local1.txt']);
    commitWithUpstreamFixture(dir, 'local 1');
    writeFileSync(join(dir, 'local2.txt'), '2\n');
    git(dir, ['add', 'local2.txt']);
    commitWithUpstreamFixture(dir, 'local 2');

    // Create another branch and another remote with distinct push URL
    git(dir, ['branch', 'feat/extra']);
    git(dir, ['remote', 'add', 'mirror', 'https://example.com/mirror.git']);
    git(dir, ['remote', 'set-url', '--push', 'mirror', 'git@example.com:org/mirror.git']);

    const snap = scanMultigitSnapshot(dir, 'devbox');
    expect(snap.aheadCount).toBe(2);
    expect(snap.behindCount).toBe(1);
    expect(snap.branches).toHaveLength(2);
    const main = snap.branches.find((b) => b.name === 'main');
    const feat = snap.branches.find((b) => b.name === 'feat/extra');
    expect(main).toMatchObject({
      name: 'main',
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
      isCurrent: true,
    });
    expect(feat).toMatchObject({
      name: 'feat/extra',
      upstream: null,
      ahead: 0,
      behind: 0,
      isCurrent: false,
    });

    expect(snap.remotes).toHaveLength(2);
    const mirror = snap.remotes.find((r) => r.name === 'mirror');
    expect(mirror).toEqual({
      name: 'mirror',
      fetchUrl: 'https://example.com/mirror.git',
      pushUrl: 'git@example.com:org/mirror.git',
    });
  }, 15_000);

  it('detects worktrees, upstream drift, and merge-in-progress', () => {
    const upstreamBare = makeTempDir('beads-multigit-upstream-');
    git(upstreamBare, ['init', '-q', '--bare', '-b', 'main']);

    const dir = initRepo();
    git(dir, ['remote', 'add', 'upstream', upstreamBare]);
    git(dir, ['push', '-q', 'upstream', 'main']);

    const other = makeTempDir('beads-multigit-upstream-clone-');
    git(other, ['clone', '-q', upstreamBare, 'clone']);
    const otherRepo = join(other, 'clone');
    git(otherRepo, ['config', 'user.email', 'up@example.test']);
    git(otherRepo, ['config', 'user.name', 'Up']);
    for (let i = 1; i <= 3; i += 1) {
      writeFileSync(join(otherRepo, `u${i}.txt`), `${i}\n`);
      git(otherRepo, ['add', `u${i}.txt`]);
      commitWithUpstreamFixture(otherRepo, `upstream ${i}`);
    }
    git(otherRepo, ['push', '-q', 'origin', 'main']);
    git(dir, ['fetch', '-q', 'upstream']);

    const wtParent = makeTempDir('beads-multigit-wt-');
    const wtPath = join(wtParent, 'linked');
    git(dir, ['worktree', 'add', '-q', '-b', 'wt-branch', wtPath]);

    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), 'deadbeef\n');

    const snap = scanMultigitSnapshot(dir, 'devbox');
    expect(snap.upstreamDrift).toBe(3);
    expect(snap.inMergeOrRebase).toBe(true);
    expect(snap.worktrees).toHaveLength(2);
    expect(snap.worktrees[0]?.isMain).toBe(true);
    expect(snap.worktrees[1]).toMatchObject({
      path: wtPath,
      branch: 'wt-branch',
      isMain: false,
    });
  }, 15_000);

  it('caps statusSummary at 100 entries while preserving full untrackedCount', () => {
    const dir = initRepo();
    const total = STATUS_SUMMARY_CAP + 15;
    for (let i = 0; i < total; i += 1) {
      writeFileSync(join(dir, `file-${String(i).padStart(3, '0')}.txt`), 'x\n');
    }

    const snap = scanMultigitSnapshot(dir, 'devbox');
    expect(snap.untrackedCount).toBe(total);
    expect(snap.statusSummary).toHaveLength(STATUS_SUMMARY_CAP);
  });

  it('skips HTTP POST when snapshotHash is unchanged and re-posts on change or force', async () => {
    const dir = initRepo();
    const cfgDir = makeTempDir('beads-multigit-cfg-');
    process.env.BEADS_BRIDGE_CONFIG_DIR = cfgDir;
    process.env.FLIGHTDECK_API_KEY = 'test-key';
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(
      join(cfgDir, 'config.json'),
      JSON.stringify({
        apiUrl: 'http://api.test',
        bindings: [
          {
            bindingId: 42,
            projectId: 7,
            projectKey: 'TST',
            repoKey: 'example/repo',
            repoPath: dir,
            syncMode: 'bidirectional',
          },
        ],
      }),
    );

    const calls: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(
        JSON.stringify({
          id: 1,
          workspaceId: 1,
          repoBindingId: 42,
          projectId: 7,
          machineId: 'devbox',
          snapshotHash: 'ok',
          scannedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const first = await syncMultigitSnapshot({ cwd: dir, machineId: 'devbox', fetchImpl });
    const second = await syncMultigitSnapshot({ cwd: dir, machineId: 'devbox', fetchImpl });
    expect(first.skipped).toBe(false);
    expect(second.skipped).toBe(true);
    expect(calls).toEqual(['http://api.test/beads/multigit/42']);

    const forced = await syncMultigitSnapshot({
      cwd: dir,
      machineId: 'devbox',
      fetchImpl,
      force: true,
    });
    expect(forced.skipped).toBe(false);
    expect(calls).toHaveLength(2);

    writeFileSync(join(dir, 'dirty.txt'), 'change\n');
    const changed = await syncMultigitSnapshot({ cwd: dir, machineId: 'devbox', fetchImpl });
    expect(changed.skipped).toBe(false);
    expect(calls).toHaveLength(3);
  });
});
