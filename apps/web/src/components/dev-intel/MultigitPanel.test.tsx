import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { PathParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MultigitRepoItem } from '@/features/dev-intel/multigit.service';

const replacedGlobals = [
  'window',
  'document',
  'navigator',
  'Node',
  'NodeFilter',
  'DocumentFragment',
  'Element',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'SVGElement',
  'ShadowRoot',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'PointerEvent',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'ResizeObserver',
  'matchMedia',
  'fetch',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

function makeRepo(overrides: Partial<MultigitRepoItem> & { bindingId: number; displayName: string }): MultigitRepoItem {
  const slug = overrides.displayName.toLowerCase().replace(/\s+/g, '-');
  return {
    projectId: overrides.bindingId * 10,
    projectRef: `eng.${overrides.projectKey ?? slug.slice(0, 3).toUpperCase()}`,
    projectKey: overrides.projectKey ?? slug.slice(0, 3).toUpperCase(),
    projectName: overrides.displayName,
    repoKey: `acme/${slug}`,
    syncEnabled: true,
    lastSyncStatus: 'ok',
    lastSyncError: null,
    lastBeadsSyncAt: '2026-12-25T00:00:00.000Z',
    openPrCount: 0,
    failingCiCount: 0,
    criticalIssueCount: 0,
    attentionScore: 0,
    attentionReasons: [],
    portfolioMeta: null,
    snapshot: {
      id: overrides.bindingId * 100,
      machineId: 'laptop-1',
      repoPath: `/home/dev/${slug}`,
      currentBranch: 'main',
      headSha: 'abcdef1234567890',
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      inMergeOrRebase: false,
      aheadCount: 0,
      behindCount: 0,
      upstreamDrift: 0,
      snapshotHash: 'hash-1',
      statusSummary: [],
      branches: [
        {
          name: 'main',
          sha: 'abcdef1234567890',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          isCurrent: true,
        },
      ],
      remotes: [
        {
          name: 'origin',
          fetchUrl: `git@github.com:acme/${slug}.git`,
          pushUrl: `git@github.com:acme/${slug}.git`,
        },
      ],
      worktrees: [
        {
          path: `/home/dev/${slug}`,
          branch: 'main',
          headSha: 'abcdef1234567890',
          isMain: true,
        },
      ],
      scannedAt: '2026-12-25T00:05:00.000Z',
      updatedAt: '2026-12-25T00:05:00.000Z',
    },
    ...overrides,
  };
}

const sampleRepos: MultigitRepoItem[] = [
  makeRepo({
    bindingId: 1,
    projectKey: 'CLN',
    displayName: 'clean-lib',
    attentionScore: 0,
    attentionReasons: [],
  }),
  makeRepo({
    bindingId: 2,
    projectKey: 'PSH',
    displayName: 'ahead-service',
    attentionScore: 22,
    attentionReasons: ['2 commits ahead (push pending)'],
    snapshot: {
      ...makeRepo({ bindingId: 2, displayName: 'ahead-service' }).snapshot!,
      currentBranch: 'feat/queue',
      aheadCount: 2,
      behindCount: 1,
      machineId: 'desktop-linux',
    },
  }),
  makeRepo({
    bindingId: 3,
    projectKey: 'DRT',
    displayName: 'dirty-app',
    openPrCount: 2,
    failingCiCount: 1,
    criticalIssueCount: 1,
    attentionScore: 148,
    attentionReasons: ['1 failing CI run', '1 critical open issue', '3 dirty files', '2 open PRs'],
    snapshot: {
      ...makeRepo({ bindingId: 3, displayName: 'dirty-app' }).snapshot!,
      machineId: 'macbook-pro',
      repoPath: '/Users/dev/dirty app',
      currentBranch: 'fix/auth',
      stagedCount: 1,
      unstagedCount: 1,
      untrackedCount: 1,
      upstreamDrift: 3,
      statusSummary: [
        { path: 'src/staged.ts', indexStatus: 'M', worktreeStatus: ' ' },
        { path: 'src/unstaged.ts', indexStatus: ' ', worktreeStatus: 'M' },
        { path: 'src/new.ts', indexStatus: '?', worktreeStatus: '?' },
      ],
      branches: [
        {
          name: 'fix/auth',
          sha: '1234567abcdef0',
          upstream: 'origin/fix/auth',
          ahead: 0,
          behind: 0,
          isCurrent: true,
        },
        {
          name: 'main',
          sha: '9999999abcdef0',
          upstream: 'origin/main',
          ahead: 0,
          behind: 3,
          isCurrent: false,
        },
      ],
      worktrees: [
        {
          path: '/Users/dev/dirty app',
          branch: 'fix/auth',
          headSha: '1234567abcdef0',
          isMain: true,
        },
        {
          path: '/Users/dev/dirty-app-wt',
          branch: 'spike/test',
          headSha: '7654321abcdef0',
          isMain: false,
        },
      ],
    },
  }),
];

let dom: JSDOM;
let root: Root;
let client: QueryClient;
let originals: Map<string, PropertyDescriptor | undefined>;

async function renderPanel(
  repos: MultigitRepoItem[],
  opts?: { onOpenRemoteGit?: (repo: MultigitRepoItem) => void },
) {
  client.setQueryData(['devIntel', 42, 'multigit'], { repos });
  const { MultigitPanel } = await import('./MultigitPanel');
  await act(async () => {
    root.render(
      <PathParamsContext.Provider value={{ workspaceSlug: 'acme' }}>
        <QueryClientProvider client={client}>
          <MultigitPanel
            workspaceId={42}
            workspaceSlug="acme"
            onOpenRemoteGit={opts?.onOpenRemoteGit}
          />
        </QueryClientProvider>
      </PathParamsContext.Provider>,
    );
  });
}

function repoNames(): string[] {
  return [...document.querySelectorAll<HTMLLIElement>('ul[aria-label="Multigit repositories"] > li')]
    .map((el) => el.getAttribute('data-repo-name') ?? '');
}

async function clickFilter(label: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((btn) =>
    btn.textContent?.startsWith(label),
  );
  assert.ok(tab, `Expected filter tab "${label}"`);
  await act(async () => {
    tab.click();
  });
}

beforeEach(async () => {
  originals = new Map(
    replacedGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  dom.window.__FLIGHTDECK_ENV__ = { apiUrl: 'http://api.test', privacyUrl: '', termsUrl: '' };
  for (const name of replacedGlobals) {
    if (name in dom.window) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: dom.window[name as keyof typeof dom.window],
      });
    }
  }
  const matchMedia = () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia });
  Object.defineProperties(globalThis, {
    matchMedia: { configurable: true, value: matchMedia },
    getComputedStyle: { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) },
    requestAnimationFrame: {
      configurable: true,
      value: dom.window.requestAnimationFrame.bind(dom.window),
    },
    cancelAnimationFrame: {
      configurable: true,
      value: dom.window.cancelAnimationFrame.bind(dom.window),
    },
    ResizeObserver: {
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    },
    fetch: {
      configurable: true,
      value: async () => Response.json({ repos: sampleRepos }),
    },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(document.getElementById('root')!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  dom.window.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('MultigitPanel', () => {
  it('orders repos by attentionScore descending and defaults to Needs Attention', async () => {
    await renderPanel(sampleRepos);

    // clean-lib has score 0 so Needs Attention excludes it and floats dirty-app above ahead-service
    assert.deepEqual(repoNames(), ['dirty-app', 'ahead-service']);

    const summary = document.querySelector('[aria-label="Multigit summary"]')?.textContent ?? '';
    assert.ok(summary.includes('Total Repos3'));
    assert.ok(summary.includes('Dirty1'));
    assert.ok(summary.includes('Pending Push1'));
    assert.ok(summary.includes('Open PRs2'));
    assert.ok(summary.includes('Failing CI1'));
    assert.ok(summary.includes('Critical Issues1'));
  });

  it('filters by Dirty, Pending Push, Clean, and Needs Attention chips', async () => {
    await renderPanel(sampleRepos);

    await clickFilter('Dirty');
    assert.deepEqual(repoNames(), ['dirty-app']);

    await clickFilter('Pending Push');
    assert.deepEqual(repoNames(), ['ahead-service']);

    await clickFilter('Clean');
    assert.deepEqual(repoNames(), ['clean-lib']);

    await clickFilter('All');
    assert.deepEqual(repoNames(), ['dirty-app', 'ahead-service', 'clean-lib']);

    await clickFilter('Needs Attention');
    assert.deepEqual(repoNames(), ['dirty-app', 'ahead-service']);
  });

  it('falls back to showing all repos with an All clean notice when none need attention', async () => {
    const cleanRepos = [
      makeRepo({ bindingId: 10, projectKey: 'ONE', displayName: 'alpha', attentionScore: 0 }),
      makeRepo({ bindingId: 11, projectKey: 'TWO', displayName: 'beta', attentionScore: 0 }),
    ];
    await renderPanel(cleanRepos);

    assert.ok(document.body.textContent?.includes('All clean'));
    assert.deepEqual(repoNames(), ['alpha', 'beta']);
  });

  it('opens the repo drawer with changed files, branches, remotes, worktrees, and Remote Git callback', async () => {
    const openedRemote: MultigitRepoItem[] = [];
    await renderPanel(sampleRepos, { onOpenRemoteGit: (repo) => openedRemote.push(repo) });

    const dirtyRow = document.querySelector<HTMLLIElement>('li[data-repo-name="dirty-app"]')!;
    assert.ok(dirtyRow.textContent?.includes('2 worktrees'));
    assert.ok(dirtyRow.textContent?.includes('+1 ~1 ?1'));
    assert.ok(dirtyRow.textContent?.includes('upstream +3'));

    const inspectBtn = [...dirtyRow.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes('Inspect'),
    )!;
    await act(async () => {
      inspectBtn.click();
    });

    const dialogText = document.querySelector('[data-slot="sheet-content"]')?.textContent ?? '';
    assert.ok(dialogText.includes('Working Tree Changed Files'));
    assert.ok(dialogText.includes('src/staged.ts'));
    assert.ok(dialogText.includes('src/unstaged.ts'));
    assert.ok(dialogText.includes('src/new.ts'));
    assert.ok(dialogText.includes('Local Branches'));
    assert.ok(dialogText.includes('fix/auth'));
    assert.ok(dialogText.includes('current'));
    assert.ok(dialogText.includes('Configured Remotes'));
    assert.ok(dialogText.includes('git@github.com:acme/dirty-app.git'));
    assert.ok(dialogText.includes('Active Worktrees'));
    assert.ok(dialogText.includes('/Users/dev/dirty-app-wt'));

    const remoteBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-slot="sheet-content"] button'),
    ].find((btn) => btn.textContent?.includes('Remote Git'))!;
    await act(async () => {
      remoteBtn.click();
    });
    assert.equal(openedRemote.length, 1);
    assert.equal(openedRemote[0]?.displayName, 'dirty-app');
  });

  it('omits Remote Git action when onOpenRemoteGit is not provided', async () => {
    await renderPanel(sampleRepos);
    const hasRemoteBtn = [...document.querySelectorAll('button')].some((btn) =>
      btn.textContent?.includes('Remote Git'),
    );
    assert.equal(hasRemoteBtn, false);
  });
});
