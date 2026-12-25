import { describe, expect, test } from 'bun:test';
import {
  bumpSemver,
  detectBumpKind,
  generateReleaseNotes,
  parseSemver,
  suggestNextSemver,
} from '../../releases';
import {
  createProviderRelease,
  fetchCompareCommits,
  fetchReleases,
  type ReleasesHttpFetcher,
} from '../../releases-provider';
import type { ProviderConnectionInput } from '../../connections-provider';

const githubConn: ProviderConnectionInput = {
  provider: 'github',
  baseUrl: 'https://github.com',
  token: 'ghp_test_token',
};

const forgejoConn: ProviderConnectionInput = {
  provider: 'forgejo',
  baseUrl: 'https://git.example.com',
  token: 'fj_test_token',
};

describe('semver helpers', () => {
  test('parseSemver parses valid tags with and without v prefix', () => {
    expect(parseSemver('v1.2.3')).toEqual({
      prefix: 'v',
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: null,
    });
    expect(parseSemver('2.0.1-beta.1')).toEqual({
      prefix: '',
      major: 2,
      minor: 0,
      patch: 1,
      prerelease: 'beta.1',
    });
    expect(parseSemver('not-a-version')).toBeNull();
    expect(parseSemver(null)).toBeNull();
  });

  test('bumpSemver increments major, minor, and patch preserving prefix', () => {
    expect(bumpSemver('v1.4.2', 'patch')).toBe('v1.4.3');
    expect(bumpSemver('v1.4.2', 'minor')).toBe('v1.5.0');
    expect(bumpSemver('v1.4.2', 'major')).toBe('v2.0.0');
    expect(bumpSemver('1.4.2', 'minor')).toBe('1.5.0');
    expect(bumpSemver(null, 'patch')).toBe('v0.1.0');
  });

  test('suggestNextSemver picks default, patch, minor, or major appropriately', () => {
    expect(suggestNextSemver(null, [{ message: 'feat: initial' }])).toBe('v0.1.0');
    expect(suggestNextSemver('v1.2.3', [{ message: 'fix: handle null tag' }])).toBe('v1.2.4');
    expect(suggestNextSemver('v1.2.3', [{ message: 'feat(ui): add preview toggle' }])).toBe(
      'v1.3.0',
    );
    expect(
      suggestNextSemver('v1.2.3', [{ message: 'feat!: drop legacy webhook format' }]),
    ).toBe('v2.0.0');
    expect(
      suggestNextSemver('v1.2.3', [
        { message: 'chore: cleanup' },
        { message: 'refactor: API\n\nBREAKING CHANGE: renamed field' },
      ]),
    ).toBe('v2.0.0');
    expect(detectBumpKind([], [{ title: 'New dashboard view', type: 'feature' }])).toBe('minor');
  });
});

describe('generateReleaseNotes', () => {
  test('groups commits, closed issues, and merged PRs into clean markdown sections', () => {
    const markdown = generateReleaseNotes({
      tagName: 'v1.5.0',
      previousTag: 'v1.4.0',
      commits: [
        { sha: 'abcdef123456', message: 'feat(releases): add tag composer', author: 'alice' },
        { sha: '123456abcdef', message: 'fix: prevent empty tag publish', author: 'bob' },
        { sha: '7890abcdef12', message: 'chore: update dependencies', author: 'carol' },
        { sha: 'fedcba987654', message: 'misc cleanup commit', author: 'dave' },
      ],
      closedIssues: [
        { identifier: 'FD-42', title: 'Add release management page', type: 'feature', beadId: 'bd-ys8.4' },
        { identifier: 'FD-43', title: 'Fix duplicate tag error', type: 'bug' },
      ],
      mergedPrs: [
        { number: 12, title: 'feat: release notes API', url: 'https://github.com/org/repo/pull/12' },
      ],
    });

    expect(markdown).toContain('# Release v1.5.0');
    expect(markdown).toContain('Changes since `v1.4.0`.');
    expect(markdown).toContain('## Features');
    expect(markdown).toContain('## Bug Fixes');
    expect(markdown).toContain('## Chores & Maintenance');
    expect(markdown).toContain('## Commits');
    expect(markdown).toContain('FD-42, bd-ys8.4');
    expect(markdown).toContain('FD-43');
    expect(markdown).toContain('[#12](https://github.com/org/repo/pull/12)');
    expect(markdown).toContain('`abcdef1`');
  });

  test('omits empty sections and handles empty changelog', () => {
    const markdown = generateReleaseNotes({
      tagName: 'v0.1.0',
      commits: [],
      closedIssues: [],
      mergedPrs: [],
    });
    expect(markdown).toContain('# Release v0.1.0');
    expect(markdown).not.toContain('## Features');
    expect(markdown).toContain('No notable changes recorded');
  });
});

describe('releases-provider', () => {
  test('fetchReleases normalizes GitHub response and sends Bearer auth', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const fetcher: ReleasesHttpFetcher = async (url, init) => {
      seenUrl = url;
      seenAuth = init.headers.get('authorization') ?? '';
      return new Response(
        JSON.stringify([
          {
            id: 10,
            tag_name: 'v1.0.0',
            name: 'First Release',
            body: 'Initial notes',
            draft: false,
            prerelease: false,
            target_commitish: 'main',
            html_url: 'https://github.com/acme/app/releases/tag/v1.0.0',
            created_at: '2026-12-01T00:00:00Z',
            published_at: '2026-12-01T01:00:00Z',
            author: { login: 'octocat', avatar_url: 'https://github.com/octocat.png' },
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const releases = await fetchReleases(githubConn, 'acme/app', { fetcher });
    expect(seenUrl).toBe('https://api.github.com/repos/acme/app/releases?per_page=30');
    expect(seenAuth).toBe('Bearer ghp_test_token');
    expect(releases).toHaveLength(1);
    expect(releases[0]?.tagName).toBe('v1.0.0');
    expect(releases[0]?.author?.login).toBe('octocat');
  });

  test('fetchCompareCommits calls Forgejo compare endpoint and falls back to commits without baseTag', async () => {
    const calls: string[] = [];
    const fetcher: ReleasesHttpFetcher = async (url, init) => {
      calls.push(`${init.headers.get('authorization')} ${url}`);
      if (url.includes('/compare/')) {
        return new Response(
          JSON.stringify({
            ahead_by: 2,
            commits: [
              {
                sha: '1111111aaaaaaa',
                commit: {
                  message: 'feat: hello\n\nbody line',
                  author: { name: 'Alice', date: '2026-12-20T10:00:00Z' },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify([
          {
            sha: '2222222bbbbbbb',
            commit: {
              message: 'chore: initial commit',
              author: { name: 'Bob', date: '2026-12-19T10:00:00Z' },
            },
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const compared = await fetchCompareCommits(forgejoConn, 'acme/app', 'v1.0.0', 'main', {
      fetcher,
    });
    expect(compared.aheadBy).toBe(2);
    expect(compared.commits[0]?.message).toBe('feat: hello');
    expect(calls[0]).toBe(
      'token fj_test_token https://git.example.com/api/v1/repos/acme/app/compare/v1.0.0...main',
    );

    const initial = await fetchCompareCommits(forgejoConn, 'acme/app', null, 'main', { fetcher });
    expect(initial.aheadBy).toBe(1);
    expect(initial.commits[0]?.message).toBe('chore: initial commit');
    expect(calls[1]).toBe(
      'token fj_test_token https://git.example.com/api/v1/repos/acme/app/commits?sha=main&limit=50',
    );
  });

  test('createProviderRelease posts payload to provider and returns normalized release', async () => {
    let seenMethod = '';
    const captured: { body: Record<string, unknown> | null } = { body: null };
    const fetcher: ReleasesHttpFetcher = async (_url, init) => {
      seenMethod = init.method ?? '';
      captured.body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 99,
          tag_name: 'v1.1.0',
          name: 'Release v1.1.0',
          body: '## Features\n- Something new',
          draft: false,
          prerelease: true,
          target_commitish: 'main',
          html_url: 'https://git.example.com/acme/app/releases/tag/v1.1.0',
          created_at: '2026-12-25T00:00:00Z',
          published_at: '2026-12-25T00:00:00Z',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    };

    const created = await createProviderRelease(
      forgejoConn,
      'acme/app',
      {
        tagName: 'v1.1.0',
        name: 'Release v1.1.0',
        body: '## Features\n- Something new',
        targetCommitish: 'main',
        draft: false,
        prerelease: true,
      },
      { fetcher },
    );

    expect(seenMethod).toBe('POST');
    expect(captured.body).toEqual({
      tag_name: 'v1.1.0',
      name: 'Release v1.1.0',
      body: '## Features\n- Something new',
      draft: false,
      prerelease: true,
      target_commitish: 'main',
    });
    expect(created.tagName).toBe('v1.1.0');
    expect(created.prerelease).toBe(true);
  });
});
