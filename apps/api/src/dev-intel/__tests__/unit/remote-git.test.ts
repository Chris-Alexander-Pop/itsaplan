import { describe, expect, it } from 'bun:test';
import {
  MAX_COMMIT_MESSAGE_LENGTH,
  draftCommitMessageFromDiff,
  validateRemoteGitAction,
} from '../../remote-git';

describe('API validateRemoteGitAction', () => {
  it('accepts valid allowlisted remote Git actions', () => {
    expect(validateRemoteGitAction('diff_preview', {})).toEqual({
      ok: true,
      action: 'diff_preview',
      payload: {},
    });
    expect(
      validateRemoteGitAction('commit', { message: '  feat(api): add route  ', stageAll: true }),
    ).toEqual({
      ok: true,
      action: 'commit',
      payload: { message: 'feat(api): add route', stageAll: true },
    });
    expect(
      validateRemoteGitAction('commit', {
        message: 'fix(web): button alignment',
        stageAll: false,
        paths: ['apps/web/src/Button.tsx'],
      }),
    ).toEqual({
      ok: true,
      action: 'commit',
      payload: {
        message: 'fix(web): button alignment',
        stageAll: false,
        paths: ['apps/web/src/Button.tsx'],
      },
    });
    expect(validateRemoteGitAction('push', { remote: 'origin', branch: 'feat/remote-git' })).toEqual({
      ok: true,
      action: 'push',
      payload: { remote: 'origin', branch: 'feat/remote-git' },
    });
    expect(validateRemoteGitAction('pull', { remote: 'origin', branch: 'main' })).toEqual({
      ok: true,
      action: 'pull',
      payload: { remote: 'origin', branch: 'main' },
    });
    expect(validateRemoteGitAction('sync_upstream', {})).toEqual({
      ok: true,
      action: 'sync_upstream',
      payload: {},
    });
  });

  it('rejects disallowed actions, arbitrary flags, traversal, and protected force push', () => {
    expect(validateRemoteGitAction('rebase', {}).ok).toBe(false);
    expect(validateRemoteGitAction('reset', { mode: 'hard' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { args: ['--force'] }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'main', force: true }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'master', forceWithLease: true }).ok).toBe(
      false,
    );
    expect(validateRemoteGitAction('push', { branch: 'production', 'force-with-lease': true }).ok).toBe(
      false,
    );
    expect(validateRemoteGitAction('push', { branch: 'release', force: true }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { remote: '-f' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'feat/a:main' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: '+main' }).ok).toBe(false);
    expect(validateRemoteGitAction('push', { branch: 'my branch' }).ok).toBe(false);
    expect(validateRemoteGitAction('commit', { message: '   ' }).ok).toBe(false);
    expect(
      validateRemoteGitAction('commit', { message: 'a'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1) }).ok,
    ).toBe(false);
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['../escape'] }).ok).toBe(
      false,
    );
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['--amend'] }).ok).toBe(false);
    expect(validateRemoteGitAction('commit', { message: 'ok', paths: ['/etc/hosts'] }).ok).toBe(
      false,
    );
  });
});

describe('draftCommitMessageFromDiff', () => {
  it('returns a safe fallback for an empty diff', () => {
    const result = draftCommitMessageFromDiff('   \n  ');
    expect(result.mode).toBe('deterministic');
    expect(result.filesChanged).toBe(0);
    expect(result.subject).toBe('chore: update workspace');
    expect(result.message).toBe('chore: update workspace');
  });

  it('drafts feat(scope) for new files under a scoped directory', () => {
    const diff = [
      'diff --git a/packages/beads-bridge/src/remote-git.ts b/packages/beads-bridge/src/remote-git.ts',
      'new file mode 100644',
      '+++ b/packages/beads-bridge/src/remote-git.ts',
      '+export function validateRemoteGitAction() {',
      '+  return true;',
      '+}',
    ].join('\n');

    const draft = draftCommitMessageFromDiff(diff);
    expect(draft.mode).toBe('deterministic');
    expect(draft.filesChanged).toBe(1);
    expect(draft.subject).toBe('feat(beads-bridge): add remote-git.ts');
    expect(draft.body).toContain('- packages/beads-bridge/src/remote-git.ts');
    expect(draft.body).toContain('Stats: +3 / -0');
  });

  it('drafts test(scope) when only test files change', () => {
    const diff = [
      'diff --git a/apps/api/src/dev-intel/__tests__/unit/remote-git.test.ts b/apps/api/src/dev-intel/__tests__/unit/remote-git.test.ts',
      '+++ b/apps/api/src/dev-intel/__tests__/unit/remote-git.test.ts',
      '+expect(true).toBe(true);',
      'diff --git a/apps/api/src/dev-intel/__tests__/unit/multigit.test.ts b/apps/api/src/dev-intel/__tests__/unit/multigit.test.ts',
      '+++ b/apps/api/src/dev-intel/__tests__/unit/multigit.test.ts',
      '+expect(1).toBe(1);',
    ].join('\n');

    const draft = draftCommitMessageFromDiff(diff);
    expect(draft.filesChanged).toBe(2);
    expect(draft.subject).toBe('test(dev-intel): update 2 files');
  });

  it('drafts docs message for markdown-only changes', () => {
    const diff = [
      'diff --git a/docs/remote-git.md b/docs/remote-git.md',
      '+++ b/docs/remote-git.md',
      '+Document remote git workflow.',
    ].join('\n');

    const draft = draftCommitMessageFromDiff(diff);
    expect(draft.subject).toBe('docs(docs): update remote-git.md');
  });

  it('drafts fix(scope) when diff contains a fix signal without new files', () => {
    const diff = [
      'diff --git a/apps/api/src/dev-intel/remote-git.ts b/apps/api/src/dev-intel/remote-git.ts',
      '+++ b/apps/api/src/dev-intel/remote-git.ts',
      '-return raw.trim();',
      '+// Guard against null error fallback',
      '+return raw?.trim() ?? "";',
    ].join('\n');

    const draft = draftCommitMessageFromDiff(diff);
    expect(draft.subject).toBe('fix(dev-intel): update remote-git.ts');
  });

  it('parses git status --short sections and caps subject length at 72 characters', () => {
    const longFile = `packages/very-long-package-name/src/extremely-long-filename-that-exceeds-seventy-two-chars.ts`;
    const diff = [`=== git status --short ===`, `A  ${longFile}`].join('\n');

    const draft = draftCommitMessageFromDiff(diff);
    expect(draft.filesChanged).toBe(1);
    expect(draft.subject.length).toBeLessThanOrEqual(72);
    expect(draft.subject.endsWith('...')).toBe(true);
  });
});
