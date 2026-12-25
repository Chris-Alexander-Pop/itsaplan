import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  MAX_COMMIT_MESSAGE_LENGTH,
  MAX_OUTPUT_BYTES,
  executeRemoteGitCommand,
  truncateOutput,
  validateRemoteGitAction,
} from '../remote-git';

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
  const hasUpstream =
    spawnSync('git', ['remote', 'get-url', 'upstream'], { cwd, encoding: 'utf8' }).status === 0;
  if (!hasUpstream) {
    git(cwd, ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git']);
  }
  git(cwd, ['commit', '-qm', message]);
  if (!hasUpstream) {
    git(cwd, ['remote', 'remove', 'upstream']);
  }
}

function initRepo(branch = 'main', keepUpstreamFixture = false): string {
  const dir = makeTempDir('beads-remote-git-');
  git(dir, ['init', '-q', '-b', branch]);
  git(dir, ['config', 'user.email', 'dev@example.test']);
  git(dir, ['config', 'user.name', 'Dev']);
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  git(dir, ['add', 'README.md']);
  if (keepUpstreamFixture) {
    git(dir, ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git']);
    git(dir, ['commit', '-qm', 'initial commit']);
  } else {
    commitWithUpstreamFixture(dir, 'initial commit');
  }
  return dir;
}

function initBareRemote(): string {
  const dir = makeTempDir('beads-remote-git-bare-');
  git(dir, ['init', '-q', '--bare', '-b', 'main']);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('validateRemoteGitAction', () => {
  it('accepts allowlisted actions with valid payloads', () => {
    expect(validateRemoteGitAction('diff_preview', {})).toEqual({
      ok: true,
      value: { action: 'diff_preview' },
    });
    expect(
      validateRemoteGitAction('commit', { message: '  feat: add thing  ', stageAll: true }),
    ).toEqual({
      ok: true,
      value: { action: 'commit', message: 'feat: add thing', stageAll: true },
    });
    expect(
      validateRemoteGitAction('commit', {
        message: 'fix: targeted update',
        stageAll: false,
        paths: ['src/index.ts', 'apps/web/src/page.tsx'],
      }),
    ).toEqual({
      ok: true,
      value: {
        action: 'commit',
        message: 'fix: targeted update',
        stageAll: false,
        paths: ['src/index.ts', 'apps/web/src/page.tsx'],
      },
    });
    expect(validateRemoteGitAction('push', { remote: 'origin', branch: 'feat/test-1' })).toEqual({
      ok: true,
      value: { action: 'push', remote: 'origin', branch: 'feat/test-1' },
    });
    expect(validateRemoteGitAction('pull', { remote: 'origin', branch: 'main' })).toEqual({
      ok: true,
      value: { action: 'pull', remote: 'origin', branch: 'main' },
    });
    expect(validateRemoteGitAction('sync_upstream', {})).toEqual({
      ok: true,
      value: { action: 'sync_upstream' },
    });
  });

  it('rejects unknown actions and arbitrary args/flags overrides', () => {
    expect(validateRemoteGitAction('reset_hard', {}).ok).toBe(false);
    expect(validateRemoteGitAction('rebase', {}).ok).toBe(false);
    expect(validateRemoteGitAction('clean', {}).ok).toBe(false);
    expect(validateRemoteGitAction('shell', { command: 'rm -rf /' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { args: ['--force'] }).ok).toBe(false);
    expect(validateRemoteGitAction('diff_preview', { flags: ['--exec'] }).ok).toBe(false);
    expect(validateRemoteGitAction('commit', { message: 'ok', command: 'whoami' }).ok).toBe(false);
  });

  it('rejects empty or oversized commit messages', () => {
    expect(validateRemoteGitAction('commit', {}).ok).toBe(false);
    expect(validateRemoteGitAction('commit', { message: '   \n\t  ' }).ok).toBe(false);
    expect(
      validateRemoteGitAction('commit', { message: 'x'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1) }).ok,
    ).toBe(false);
  });

  it('rejects path traversal, absolute paths, and leading option flags', () => {
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['../secret'] }).ok).toBe(
      false,
    );
    expect(
      validateRemoteGitAction('commit', { message: 'ok', paths: ['src/../../etc/passwd'] }).ok,
    ).toBe(false);
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['/etc/passwd'] }).ok).toBe(
      false,
    );
    expect(
      validateRemoteGitAction('commit', { message: 'ok', paths: ['--amend'] }).ok,
    ).toBe(false);
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['-A'] }).ok).toBe(false);
    expect(validateRemoteGitAction('diff_preview', { paths: ['--no-index'] }).ok).toBe(false);
  });

  it('rejects force pushes on protected branches and flag/whitespace injection on remote/branch', () => {
    for (const branch of ['main', 'master', 'production', 'release']) {
      const force = validateRemoteGitAction('push', { remote: 'origin', branch, force: true });
      expect(force.ok).toBe(false);
      if (!force.ok) expect(force.error).toContain(branch);

      expect(
        validateRemoteGitAction('push', { remote: 'origin', branch, forceWithLease: true }).ok,
      ).toBe(false);
      expect(
        validateRemoteGitAction('push', { remote: 'origin', branch, 'force-with-lease': true }).ok,
      ).toBe(false);
    }

    expect(validateRemoteGitAction('push', { remote: 'origin', branch: 'feat/x', force: true }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { remote: '--upload-pack=sh' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: '--force' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: '-f' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: '+main' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'feat/a:main' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { remote: 'origin main' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'feat branch' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'main;whoami' }).ok).toBe(true); // passed literally via argv, never shell
    expect(validateRemoteGitAction('pull', { remote: '-q' }).ok).toBe(false);
    expect(validateRemoteGitAction('pull', { branch: 'main branch' }).ok).toBe(false);
  });
});

describe('executeRemoteGitCommand', () => {
  it('returns diff_preview with status, stat, and diff (plus cached diff)', () => {
    const dir = initRepo();
    writeFileSync(join(dir, 'README.md'), 'hello world\n');
    writeFileSync(join(dir, 'staged.txt'), 'staged content\n');
    git(dir, ['add', 'staged.txt']);
    writeFileSync(join(dir, 'untracked.txt'), 'new file\n');

    const res = executeRemoteGitCommand(dir, { action: 'diff_preview', payload: {} });
    expect(res.status).toBe('succeeded');
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('=== git status --short ===');
    expect(res.stdout).toContain('M README.md');
    expect(res.stdout).toContain('A  staged.txt');
    expect(res.stdout).toContain('?? untracked.txt');
    expect(res.stdout).toContain('=== git diff --stat ===');
    expect(res.stdout).toContain('=== git diff ===');
    expect(res.stdout).toContain('+hello world');
    expect(res.stdout).toContain('=== git diff --cached ===');
    expect(res.stdout).toContain('+staged content');
  });

  it('truncates oversized diff output cleanly at 64 KB', () => {
    const big = 'a'.repeat(MAX_OUTPUT_BYTES + 20_000);
    const truncated = truncateOutput(big);
    expect(Buffer.byteLength(truncated, 'utf8')).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(truncated).toContain('[truncated at 64 KB]');

    const dir = initRepo();
    writeFileSync(join(dir, 'README.md'), `${'x'.repeat(80_000)}\n`);
    const res = executeRemoteGitCommand(dir, { action: 'diff_preview' });
    expect(res.status).toBe('succeeded');
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(res.stdout).toContain('[truncated at 64 KB]');
  });

  it('commits all changes with stageAll: true and handles shell metacharacters safely in message', () => {
    const dir = initRepo('main', true);
    writeFileSync(join(dir, 'a.txt'), 'alpha\n');
    writeFileSync(join(dir, 'b.txt'), 'beta\n');
    const sentinel = join(dir, 'should-not-exist');
    const message = `feat: commit $(touch ${sentinel}) && \`echo pwned\``;

    const res = executeRemoteGitCommand(dir, {
      action: 'commit',
      payload: { message, stageAll: true },
    });
    expect(res.status).toBe('succeeded');
    expect(res.exitCode).toBe(0);
    expect(git(dir, ['status', '--short'])).toBe('');
    expect(git(dir, ['log', '-1', '--pretty=%s'])).toBe(message);
    expect(git(dir, ['show', '--name-only', '--pretty=format:'])).toContain('a.txt');
    expect(git(dir, ['show', '--name-only', '--pretty=format:'])).toContain('b.txt');
    expect(spawnSync('test', ['-e', sentinel]).status).not.toBe(0);
  });

  it('commits only specific validated paths when stageAll is false', () => {
    const dir = initRepo('main', true);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'keep.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'other.ts'), 'export const b = 2;\n');

    const res = executeRemoteGitCommand(dir, {
      action: 'commit',
      payload: {
        message: 'feat: stage keep only',
        stageAll: false,
        paths: ['src/keep.ts'],
      },
    });
    expect(res.status).toBe('succeeded');
    expect(git(dir, ['show', '--name-only', '--pretty=format:'])).toBe('src/keep.ts');
    expect(git(dir, ['status', '--short'])).toBe('?? other.ts');
  });

  it('rejects malicious payloads without running git', () => {
    const dir = initRepo();
    writeFileSync(join(dir, 'file.txt'), 'content\n');

    const traversal = executeRemoteGitCommand(dir, {
      action: 'commit',
      payload: { message: 'bad', stageAll: false, paths: ['../outside.txt'] },
    });
    expect(traversal.status).toBe('rejected');
    expect(traversal.exitCode).toBeNull();

    const flagInject = executeRemoteGitCommand(dir, {
      action: 'commit',
      payload: { message: 'bad', stageAll: false, paths: ['--all'] },
    });
    expect(flagInject.status).toBe('rejected');

    const forcePush = executeRemoteGitCommand(dir, {
      action: 'push',
      payload: { remote: 'origin', branch: 'main', force: true },
    });
    expect(forcePush.status).toBe('rejected');
    expect(forcePush.stderr).toContain('main');

    expect(git(dir, ['status', '--short'])).toBe('?? file.txt');
  });

  it('pushes safely and pulls with --ff-only against a bare remote', () => {
    const remote = initBareRemote();
    const repoA = initRepo('main', true);
    git(repoA, ['remote', 'add', 'origin', remote]);
    git(repoA, ['push', '-q', '-u', 'origin', 'main']);

    // Commit in repoA and push via executeRemoteGitCommand.
    writeFileSync(join(repoA, 'pushed.txt'), 'from A\n');
    expect(
      executeRemoteGitCommand(repoA, {
        action: 'commit',
        payload: { message: 'feat: add pushed.txt' },
      }).status,
    ).toBe('succeeded');

    const pushRes = executeRemoteGitCommand(repoA, {
      action: 'push',
      payload: { remote: 'origin', branch: 'main' },
    });
    expect(pushRes.status).toBe('succeeded');
    expect(pushRes.exitCode).toBe(0);

    // Clone into repoB and fast-forward pull.
    const repoB = makeTempDir('beads-remote-git-b-');
    git(repoB, ['clone', '-q', remote, '.']);
    git(repoB, ['config', 'user.email', 'b@example.test']);
    git(repoB, ['config', 'user.name', 'DevB']);

    writeFileSync(join(repoA, 'second.txt'), 'second\n');
    expect(
      executeRemoteGitCommand(repoA, {
        action: 'commit',
        payload: { message: 'feat: add second.txt' },
      }).status,
    ).toBe('succeeded');
    expect(
      executeRemoteGitCommand(repoA, {
        action: 'push',
        payload: { remote: 'origin', branch: 'main' },
      }).status,
    ).toBe('succeeded');

    const pullRes = executeRemoteGitCommand(repoB, { action: 'pull' });
    expect(pullRes.status).toBe('succeeded');
    expect(git(repoB, ['rev-parse', 'HEAD'])).toBe(git(repoA, ['rev-parse', 'HEAD']));

    // Diverge repoB so --ff-only must fail instead of creating a merge commit or rebasing.
    writeFileSync(join(repoA, 'a-only.txt'), 'a\n');
    git(repoA, ['add', 'a-only.txt']);
    commitWithUpstreamFixture(repoA, 'diverge A');
    git(repoA, ['push', '-q', 'origin', 'main']);

    writeFileSync(join(repoB, 'b-only.txt'), 'b\n');
    git(repoB, ['add', 'b-only.txt']);
    commitWithUpstreamFixture(repoB, 'diverge B');

    const divergedPull = executeRemoteGitCommand(repoB, { action: 'pull' });
    expect(divergedPull.status).toBe('failed');
    expect(divergedPull.exitCode).not.toBe(0);
  }, 20_000);

  it('sync_upstream fetches upstream and reports ahead/behind without rewriting history', () => {
    const upstream = initBareRemote();
    const repo = initRepo('main');
    git(repo, ['remote', 'add', 'upstream', upstream]);
    git(repo, ['push', '-q', 'upstream', 'main']);

    const other = makeTempDir('beads-remote-git-up-');
    git(other, ['clone', '-q', upstream, '.']);
    git(other, ['config', 'user.email', 'up@example.test']);
    git(other, ['config', 'user.name', 'Up']);
    writeFileSync(join(other, 'upstream.txt'), 'upstream change\n');
    git(other, ['add', 'upstream.txt']);
    commitWithUpstreamFixture(other, 'upstream commit');
    git(other, ['push', '-q', 'origin', 'main']);

    const headBefore = git(repo, ['rev-parse', 'HEAD']);
    const syncRes = executeRemoteGitCommand(repo, { action: 'sync_upstream' });
    expect(syncRes.status).toBe('succeeded');
    expect(syncRes.stdout).toContain('Fetched upstream successfully.');
    expect(syncRes.stdout).toContain('0 ahead, 1 behind');
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(headBefore);
  }, 15_000);
});
