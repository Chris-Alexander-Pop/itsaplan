import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { qk } from '@/services/queryKeys';
import type { MultigitRepoItem, MultigitWorkspaceResponse } from '@/features/dev-intel/multigit.service';
import type { EnrichedReadyQueue } from '@/features/dev-intel/commandCenter.service';
import type { AgentRoi } from '@/lib/api/endpoints/devIntel';
import type { WorkspacePullRequestsResponse } from '@/features/pull-requests/types';
import type { RunnerQueuePage } from '@/lib/api/endpoints/runnerQueue';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');

describe('PWA manifest.json', () => {
  it('has valid Web App Manifest metadata and existing icons', () => {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      theme_color?: string;
      background_color?: string;
      icons?: Array<{ src: string; sizes?: string; type?: string; purpose?: string }>;
    };

    assert.equal(manifest.name, 'Flightdeck');
    assert.equal(manifest.short_name, 'Flightdeck');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.ok(manifest.theme_color);
    assert.ok(manifest.background_color);
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

    for (const icon of manifest.icons) {
      const filePath = path.join(PUBLIC_DIR, icon.src.replace(/^\//, ''));
      assert.ok(fs.existsSync(filePath), `Expected icon asset to exist: ${icon.src}`);
    }
  });
});

function setupDom() {
  const names = [
    'window',
    'document',
    'navigator',
    'Node',
    'NodeFilter',
    'DocumentFragment',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'SVGElement',
    'ShadowRoot',
    'Event',
    'CustomEvent',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'MutationObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'ResizeObserver',
    'matchMedia',
    'fetch',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;

  const descriptors = new Map(
    names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );

  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });

  dom.window.__FLIGHTDECK_ENV__ = {
    apiUrl: 'http://api.test',
    privacyUrl: '',
    termsUrl: '',
  };

  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  Object.defineProperty(dom.window, 'ResizeObserver', {
    configurable: true,
    value: class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });

  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  Object.defineProperty(globalThis, 'Node', { configurable: true, value: dom.window.Node });
  Object.defineProperty(globalThis, 'NodeFilter', {
    configurable: true,
    value: dom.window.NodeFilter,
  });
  Object.defineProperty(globalThis, 'DocumentFragment', {
    configurable: true,
    value: dom.window.DocumentFragment,
  });
  Object.defineProperty(globalThis, 'Element', { configurable: true, value: dom.window.Element });
  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    value: dom.window.HTMLElement,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    configurable: true,
    value: dom.window.HTMLInputElement,
  });
  Object.defineProperty(globalThis, 'HTMLTextAreaElement', {
    configurable: true,
    value: dom.window.HTMLTextAreaElement,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    configurable: true,
    value: dom.window.HTMLButtonElement,
  });
  Object.defineProperty(globalThis, 'HTMLSelectElement', {
    configurable: true,
    value: dom.window.HTMLSelectElement,
  });
  Object.defineProperty(globalThis, 'SVGElement', {
    configurable: true,
    value: dom.window.SVGElement,
  });
  Object.defineProperty(globalThis, 'ShadowRoot', {
    configurable: true,
    value: dom.window.ShadowRoot,
  });
  Object.defineProperty(globalThis, 'Event', { configurable: true, value: dom.window.Event });
  Object.defineProperty(globalThis, 'CustomEvent', {
    configurable: true,
    value: dom.window.CustomEvent,
  });
  Object.defineProperty(globalThis, 'MouseEvent', {
    configurable: true,
    value: dom.window.MouseEvent,
  });
  Object.defineProperty(globalThis, 'PointerEvent', {
    configurable: true,
    value: dom.window.MouseEvent,
  });
  Object.defineProperty(globalThis, 'KeyboardEvent', {
    configurable: true,
    value: dom.window.KeyboardEvent,
  });
  Object.defineProperty(globalThis, 'MutationObserver', {
    configurable: true,
    value: dom.window.MutationObserver,
  });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: dom.window.getComputedStyle.bind(dom.window),
  });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (id: number) => clearTimeout(id),
  });
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: dom.window.ResizeObserver,
  });
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: dom.window.matchMedia,
  });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });

  const cleanup = () => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
    dom.window.close();
  };

  return { dom, cleanup };
}

describe('MobileCommandCenterPage', () => {
  it('switches across Alerts, Next Up, PRs, and Dispatch tabs and prefills Quick Dispatch from Next Up', async () => {
    const { dom, cleanup } = setupDom();
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const openedRepos: MultigitRepoItem[] = [];

    const repo: MultigitRepoItem = {
      bindingId: 1,
      projectId: 10,
      projectRef: 'eng.FD',
      projectKey: 'FD',
      projectName: 'Flightdeck',
      repoKey: 'chris/flightdeck',
      displayName: 'flightdeck',
      syncEnabled: true,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      lastBeadsSyncAt: null,
      openPrCount: 1,
      failingCiCount: 1,
      criticalIssueCount: 0,
      attentionScore: 85,
      attentionReasons: ['dirty', 'failing_ci'],
      portfolioMeta: {
        priority: 1,
        deadlineAt: null,
        groupName: null,
        tags: [],
        isPinned: true,
        latestSummary: {},
        updatedAt: '2026-12-25T00:00:00Z',
      },
      snapshot: {
        id: 100,
        machineId: 'macbook',
        repoPath: '/repo/flightdeck',
        currentBranch: 'feat/mobile-pwa',
        headSha: 'abc1234',
        stagedCount: 1,
        unstagedCount: 2,
        untrackedCount: 0,
        inMergeOrRebase: false,
        aheadCount: 2,
        behindCount: 0,
        upstreamDrift: 2,
        snapshotHash: 'hash1',
        statusSummary: [],
        branches: [],
        remotes: [],
        worktrees: [],
        scannedAt: '2026-12-25T00:00:00Z',
        updatedAt: '2026-12-25T00:00:00Z',
      },
    };

    const multigitData: MultigitWorkspaceResponse = { repos: [repo] };

    const readyQueueData: EnrichedReadyQueue = {
      weights: { wp: 1, wu: 1, wd: 1, ws: 1 },
      items: [
        {
          issueId: 501,
          identifier: 'FD-501',
          title: 'Ship mobile push alerts',
          sequenceNumber: 501,
          projectId: 10,
          projectRef: 'eng.FD',
          projectName: 'Flightdeck',
          teamId: 1,
          beadId: 'bd-l31.1',
          claimCommand: 'bd update bd-l31.1 --claim',
          rankReasons: ['Unblocks 2 tasks', 'Pinned project'],
          parts: { priority: 4, unblocks: 2, urgency: 3, staleness: 1, score: 92 },
        },
      ],
    };

    const prsData: WorkspacePullRequestsResponse = {
      pullRequests: [
        {
          repositoryId: 77,
          repositoryFullName: 'chris/flightdeck',
          provider: 'github',
          projectId: 10,
          projectRef: 'eng.FD',
          projectName: 'Flightdeck',
          number: 42,
          title: 'Add mobile PWA manifest',
          body: '',
          state: 'open',
          draft: false,
          author: { login: 'chris', avatarUrl: null },
          headBranch: 'feat/mobile-pwa',
          baseBranch: 'main',
          headSha: 'abc1234',
          htmlUrl: 'https://github.com/chris/flightdeck/pull/42',
          additions: 120,
          deletions: 10,
          changedFiles: 4,
          mergeable: true,
          reviewDecision: 'review_required',
          ciStatus: 'failure',
          labels: [],
          createdAt: '2026-12-25T00:00:00Z',
          updatedAt: '2026-12-25T00:00:00Z',
          linkedIssues: [],
        },
      ],
      errors: [],
      fetchedAt: '2026-12-25T00:00:00Z',
    };

    const agentRoiData: AgentRoi = {
      live: [],
      byModel: [],
      byProject: [],
      success: 5,
      failed: 0,
      closedIssues: 3,
      costPerClosedIssue: 0.42,
      depthClamped: 0,
    };

    const emptyQueue: RunnerQueuePage = {
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
      queued: 0,
      running: 0,
      failed: 0,
    };

    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ method, path: url.pathname, body });

      if (url.pathname === '/api/auth/get-session') {
        return Response.json({
          user: { id: 'u1', name: 'Chris', email: 'chris@example.com' },
          session: { id: 's1' },
        });
      }
      if (url.pathname === '/workspaces') {
        return Response.json([
          { id: 1, slug: 'eng', name: 'Engineering', locked: false, role: 'owner' },
        ]);
      }
      if (url.pathname === '/account/preferences') {
        return Response.json({ lastWorkspaceId: 1 });
      }
      if (url.pathname === '/push/config') {
        return Response.json({ enabled: false, publicKey: null });
      }
      if (url.pathname === '/dev-intel/workspaces/1/multigit') {
        return Response.json(multigitData);
      }
      if (url.pathname === '/dev-intel/workspaces/1/ready-queue') {
        return Response.json(readyQueueData);
      }
      if (url.pathname === '/dev-intel/workspaces/1/agents') {
        return Response.json(agentRoiData);
      }
      if (url.pathname === '/workspaces/1/pull-requests') {
        return Response.json(prsData);
      }
      if (url.pathname === '/workspaces/1/pull-requests/dispatch-agents') {
        return Response.json({
          agents: [
            {
              id: 9,
              teamId: 1,
              teamName: 'Core',
              username: 'codex',
              name: 'Codex',
              kind: 'external',
              model: 'gpt-5-codex',
              harnessModels: ['gpt-5-codex'],
              executionMode: 'headless',
              harness: 'codex',
              runnerState: 'online',
            },
          ],
        });
      }
      if (url.pathname === '/workspaces/1/agent-runs/queue') {
        return Response.json(emptyQueue);
      }
      if (method === 'POST' && url.pathname === '/workspaces/1/pull-requests/77/42/review') {
        return Response.json({ id: 'r1', state: 'APPROVED', htmlUrl: null });
      }
      return Response.json({});
    };

    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: mockFetch });
    const { createRoot } = await import('react-dom/client');
    const { default: MobileCommandCenterPage } = await import('./MobileCommandCenterPage');

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Pre-seed workspace list & dev-intel queries so initial render is synchronous after mount.
    queryClient.setQueryData(qk.workspaces, [
      { id: 1, slug: 'eng', name: 'Engineering', locked: false, role: 'owner' },
    ]);
    queryClient.setQueryData(qk.accountPreferences, { lastWorkspaceId: 1 });
    queryClient.setQueryData(['devIntel', 1, 'multigit'], multigitData);
    queryClient.setQueryData(qk.devIntelReady(1, {}), readyQueueData);
    queryClient.setQueryData(qk.devIntelAgents(1, {}), agentRoiData);
    queryClient.setQueryData(['pull-requests', 1], prsData);

    const container = dom.window.document.getElementById('root')!;
    const root = createRoot(container);

    const flush = async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };

    try {
      await act(async () => {
        root.render(
          <NextIntlClientProvider locale="en" messages={{}}>
            <QueryClientProvider client={queryClient}>
              <MobileCommandCenterPage onOpenRemoteGit={(r) => openedRepos.push(r)} />
            </QueryClientProvider>
          </NextIntlClientProvider>,
        );
      });
      await flush();

      // Alerts tab is active by default and displays dirty repo + failing CI.
      assert.ok(container.textContent?.includes('Repos Needing Attention'));
      assert.ok(container.textContent?.includes('flightdeck'));
      assert.ok(container.textContent?.includes('3 dirty'));
      assert.ok(container.textContent?.includes('Add mobile PWA manifest'));

      // Tapping dirty repo card triggers onOpenRemoteGit callback.
      const repoButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('feat/mobile-pwa'),
      );
      assert.ok(repoButton, 'Expected dirty repo button on Alerts tab');
      await act(async () => {
        repoButton.click();
      });
      assert.equal(openedRepos.length, 1);
      assert.equal(openedRepos[0]!.projectRef, 'eng.FD');

      // Switch to Next Up tab and verify rankReasons pills render.
      const navButtons = () =>
        Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('nav button'));
      const nextUpTab = navButtons().find((b) => b.textContent?.includes('Next Up'));
      assert.ok(nextUpTab, 'Expected Next Up bottom nav button');
      await act(async () => {
        nextUpTab.click();
      });
      await flush();

      assert.ok(container.textContent?.includes('Ship mobile push alerts'));
      assert.ok(container.textContent?.includes('Unblocks 2 tasks'));
      assert.ok(container.textContent?.includes('Pinned project'));

      // Tap Dispatch on the Next Up card -> opens bottom sheet with prefilled prompt.
      const dispatchBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('article button'),
      ).find((b) => b.textContent?.includes('Dispatch'));
      assert.ok(dispatchBtn, 'Expected Dispatch button on Next Up card');
      await act(async () => {
        dispatchBtn.click();
      });
      await flush();

      const sheetTextarea = dom.window.document.querySelector(
        'textarea',
      ) as HTMLTextAreaElement | null;
      assert.ok(sheetTextarea, 'Expected Quick Dispatch sheet textarea to be mounted');
      assert.ok(
        sheetTextarea.value.includes('FD-501: Ship mobile push alerts'),
        `Expected prefilled prompt, got: ${sheetTextarea.value}`,
      );
      assert.ok(
        sheetTextarea.value.includes('bd update bd-l31.1 --claim'),
        'Expected claim command in prefilled prompt',
      );

      // Switch to PRs tab and tap Approve.
      const escapeEvent = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      await act(async () => {
        dom.window.document.dispatchEvent(escapeEvent);
      });
      await flush();

      const prsTab = navButtons().find((b) => b.textContent?.includes('PRs'));
      assert.ok(prsTab, 'Expected PRs bottom nav button');
      await act(async () => {
        prsTab.click();
      });
      await flush();

      assert.ok(container.textContent?.includes('Add mobile PWA manifest'));
      const approveBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('article button'),
      ).find((b) => b.textContent?.includes('Approve'));
      assert.ok(approveBtn, 'Expected Approve button on PR card');
      await act(async () => {
        approveBtn.click();
      });
      await flush();

      const reviewCall = calls.find(
        (c) => c.method === 'POST' && c.path === '/workspaces/1/pull-requests/77/42/review',
      );
      assert.ok(reviewCall, 'Expected 1-tap Approve to call review endpoint');
      assert.deepEqual(reviewCall.body, { event: 'APPROVE' });

      // Switch to Dispatch tab and verify inline Quick Dispatch renders.
      const dispatchTab = navButtons().find((b) => b.textContent?.includes('Dispatch'));
      assert.ok(dispatchTab, 'Expected Dispatch bottom nav button');
      await act(async () => {
        dispatchTab.click();
      });
      await flush();

      assert.ok(container.textContent?.includes('Quick Dispatch'));
      assert.ok(container.textContent?.includes('Dispatch Now'));
      assert.ok(container.textContent?.includes('Recent Runs'));
    } finally {
      await act(async () => {
        root.unmount();
      });
      cleanup();
    }
  });
});
