import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import type {
  GraphEdge,
  GraphHealthReport,
  GraphNode,
  GraphRepairResult,
  WorkspaceGraphResponse,
} from '@/features/dev-intel/graph.service';
import type { GraphLayout } from './DependencyGraphEditor';

const replacedGlobals = [
  'window',
  'document',
  'navigator',
  'Node',
  'NodeFilter',
  'Element',
  'HTMLElement',
  'SVGElement',
  'HTMLInputElement',
  'HTMLFormElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'Event',
  'CustomEvent',
  'FocusEvent',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'ResizeObserver',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

function makeNode(overrides: Partial<GraphNode> & { id: string }): GraphNode {
  return {
    beadId: overrides.id,
    issueId: 1,
    identifier: `FLT-${overrides.id}`,
    projectId: 7,
    projectKey: 'FLT',
    title: `Task ${overrides.id}`,
    status: 'open',
    stateType: 'unstarted',
    priority: 2,
    issueType: 'task',
    parentId: null,
    depth: 1,
    depthClamped: false,
    isReady: true,
    blockerCount: 0,
    unblocksCount: 0,
    onCriticalPath: false,
    bottleneckScore: 0,
    ...overrides,
  };
}

function makeEdge(
  source: string,
  target: string,
  overrides: Partial<GraphEdge> = {},
): GraphEdge {
  const type = overrides.type ?? 'blocks';
  const kind = overrides.kind ?? (type === 'parent-child' ? 'parent-child' : 'blocks');
  return {
    id: overrides.id ?? `${source}->${target}:${type}`,
    source,
    target,
    type,
    kind,
    issueId: overrides.issueId ?? target,
    dependsOnId: overrides.dependsOnId ?? source,
    isCycle: false,
    isRedundant: false,
    isStale: false,
    isDangling: false,
    fromBead: true,
    ...overrides,
  };
}

function assertDistinctNonOverlapping(layout: GraphLayout) {
  const coords = new Set<string>();
  for (let i = 0; i < layout.nodes.length; i += 1) {
    const a = layout.nodes[i]!;
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y), `non-finite coords for ${a.node.id}`);
    const key = `${a.x},${a.y}`;
    assert.ok(!coords.has(key), `duplicate coords ${key} for ${a.node.id}`);
    coords.add(key);

    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      const b = layout.nodes[j]!;
      const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
      const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
      assert.ok(!(overlapX && overlapY), `nodes ${a.node.id} and ${b.node.id} overlap`);
    }
  }
}

// Run DOM tests first so globalThis.document is defined before Radix evaluates its portal hook.
describe('DependencyGraphEditor', () => {
  let dom: JSDOM;
  let root: Root;
  let originals: Map<string, PropertyDescriptor | undefined>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(async () => {
    originals = new Map(
      replacedGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
    );
    originalFetch = globalThis.fetch;
    dom = new JSDOM('<!doctype html><div id="root"></div>', {
      url: 'http://localhost/',
      pretendToBeVisual: true,
    });
    dom.window.__FLIGHTDECK_ENV__ = {
      apiUrl: process.env.API_URL || 'http://api.test',
      privacyUrl: '',
      termsUrl: '',
    };
    for (const name of replacedGlobals) {
      if (name in dom.window) {
        Object.defineProperty(globalThis, name, {
          configurable: true,
          value: dom.window[name as keyof typeof dom.window],
        });
      }
    }
    Object.defineProperties(globalThis, {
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
      IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
    });
    const { createRoot } = await import('react-dom/client');
    root = createRoot(document.getElementById('root')!);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  it('renders anomaly highlights and opens the Auto-Unfuck Graph repair preview modal', async () => {
    const report: GraphHealthReport = {
      cycles: [
        {
          nodes: ['bd-c1', 'bd-c2'],
          edges: [
            { issueId: 'bd-c2', dependsOnId: 'bd-c1', type: 'blocks' },
            { issueId: 'bd-c1', dependsOnId: 'bd-c2', type: 'blocks' },
          ],
          feedbackEdges: [{ issueId: 'bd-c1', dependsOnId: 'bd-c2', type: 'blocks' }],
          hasParentChild: false,
        },
      ],
      staleBlockers: [
        {
          kind: 'closed_blocker',
          beadId: 'bd-stale',
          status: 'blocked',
          blockerId: 'bd-done',
          blockerStatus: 'closed',
          edge: { issueId: 'bd-stale', dependsOnId: 'bd-done', type: 'blocks' },
        },
      ],
      parentConflicts: [],
      redundantEdges: [
        {
          edge: { issueId: 'bd-c2', dependsOnId: 'bd-done', type: 'blocks' },
          from: 'bd-done',
          to: 'bd-c2',
          via: ['bd-done', 'bd-stale', 'bd-c2'],
        },
      ],
      danglingRefs: [],
      clampedSubtrees: [
        {
          beadId: 'bd-deep',
          depth: 5,
          hasClampedLabel: true,
          currentParentId: 'bd-c1',
          suggestedParentId: 'bd-done',
        },
      ],
      criticalPath: {
        nodes: ['bd-c1', 'bd-c2'],
        length: 2,
        bottlenecks: [
          {
            beadId: 'bd-c1',
            title: 'Cycle Node One',
            status: 'open',
            downstreamCount: 2,
            onCriticalPath: true,
            score: 5,
          },
        ],
      },
      summary: {
        nodeCount: 5,
        edgeCount: 4,
        cycleCount: 1,
        feedbackEdgeCount: 1,
        staleBlockerCount: 1,
        parentConflictCount: 0,
        redundantEdgeCount: 1,
        danglingRefCount: 0,
        clampedSubtreeCount: 1,
        criticalPathLength: 2,
        healthy: false,
      },
    };

    const graphResponse: WorkspaceGraphResponse = {
      nodes: [
        makeNode({
          id: 'bd-c1',
          title: 'Cycle Node One',
          priority: 0,
          onCriticalPath: true,
          unblocksCount: 2,
        }),
        makeNode({
          id: 'bd-c2',
          title: 'Cycle Node Two',
          priority: 1,
          onCriticalPath: true,
          blockerCount: 1,
        }),
        makeNode({
          id: 'bd-done',
          title: 'Closed Blocker',
          status: 'closed',
          stateType: 'completed',
          priority: 3,
        }),
        makeNode({
          id: 'bd-stale',
          title: 'Waiting On Closed',
          status: 'blocked',
          priority: 2,
          blockerCount: 1,
        }),
        makeNode({
          id: 'bd-deep',
          title: 'Deeply Nested Leaf',
          priority: 4,
          depth: 5,
          depthClamped: true,
        }),
      ],
      edges: [
        makeEdge('bd-c1', 'bd-c2', { isCycle: true }),
        makeEdge('bd-c2', 'bd-c1', { isCycle: true }),
        makeEdge('bd-done', 'bd-stale', { isStale: true }),
        makeEdge('bd-c1', 'bd-deep', { type: 'parent-child', kind: 'parent-child' }),
      ],
      report,
      criticalPath: report.criticalPath,
    };

    const cleanReport: GraphHealthReport = {
      ...report,
      cycles: [],
      staleBlockers: [],
      summary: {
        ...report.summary,
        cycleCount: 0,
        feedbackEdgeCount: 0,
        staleBlockerCount: 0,
        healthy: true,
      },
    };

    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url, method, body });

      if (url.includes('/dev-intel/workspaces/42/graph')) {
        return new Response(JSON.stringify(graphResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/dev-intel/projects/7/graph/repair')) {
        const dryRun = body?.dryRun !== false;
        const result: GraphRepairResult = {
          dryRun,
          actions: [
            {
              type: 'remove_dep',
              fromId: 'bd-c1',
              toId: 'bd-c2',
              edgeType: 'blocks',
              reason: 'Break cycle [bd-c1, bd-c2]',
              category: 'cycle',
            },
            {
              type: 'remove_dep',
              fromId: 'bd-stale',
              toId: 'bd-done',
              edgeType: 'blocks',
              reason: 'Remove stale blocker bd-done',
              category: 'stale_blocker',
            },
          ],
          appliedCount: dryRun ? 0 : 2,
          failed: [],
          reportBefore: report,
          reportAfter: cleanReport,
        };
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: `Unexpected ${url}` }), { status: 404 });
    }) as typeof globalThis.fetch;

    const { default: DependencyGraphEditor } = await import('./DependencyGraphEditor');
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const waitFor = async (predicate: () => boolean, label: string) => {
      for (let i = 0; i < 20; i += 1) {
        if (predicate()) return;
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
        });
      }
      assert.ok(predicate(), `Timed out waiting for ${label}`);
    };

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DependencyGraphEditor workspaceId={42} projectId={7} />
        </QueryClientProvider>,
      );
    });
    await waitFor(
      () => Boolean(document.querySelector('[data-node-id="bd-c1"][data-node-cycle="true"]')),
      'bd-c1 cycle node',
    );

    // Verify anomaly visual rings & badges on SVG nodes/edges.
    assert.ok(document.querySelector('[data-node-id="bd-c1"][data-node-cycle="true"]'));
    assert.ok(document.querySelector('[data-node-id="bd-stale"][data-node-stale="true"]'));
    assert.ok(document.querySelector('[data-node-id="bd-deep"][data-node-clamped="true"]'));
    assert.ok(document.querySelector('[data-edge-cycle="true"]'));
    assert.ok(document.querySelector('[data-edge-stale="true"]'));
    assert.ok(document.body.textContent?.includes('4 anomalies'));

    // Click Auto-Unfuck Graph button to trigger dry-run preview modal.
    const repairBtn = document.querySelector<HTMLButtonElement>('[data-testid="auto-unfuck-button"]');
    assert.ok(repairBtn);
    await act(async () => {
      repairBtn.click();
    });

    await waitFor(
      () => Boolean(document.body.textContent?.includes('Break cycle [bd-c1, bd-c2]')),
      'repair preview modal content',
    );

    const dryRunCall = calls.find((c) => c.url.includes('/graph/repair') && c.body?.dryRun === true);
    assert.ok(dryRunCall, 'expected dryRun=true repair request');
    assert.ok(document.body.textContent?.includes('Auto-Unfuck Graph Preview'));
    assert.ok(document.body.textContent?.includes('Remove stale blocker bd-done'));

    // Toggle pruneTransitive switch and ensure preview re-runs with pruneTransitive=true.
    const pruneSwitch = document.querySelector<HTMLButtonElement>('[aria-label="pruneTransitive"]');
    assert.ok(pruneSwitch);
    await act(async () => {
      pruneSwitch.click();
    });

    await waitFor(
      () =>
        calls.some(
          (c) =>
            c.url.includes('/graph/repair') &&
            c.body?.dryRun === true &&
            c.body?.pruneTransitive === true,
        ),
      'dryRun preview call with pruneTransitive=true',
    );

    // Click Apply Repair and verify dryRun=false POST is fired.
    const applyBtn = document.querySelector<HTMLButtonElement>('[data-testid="apply-repair-button"]');
    assert.ok(applyBtn);
    await act(async () => {
      applyBtn.click();
    });

    await waitFor(
      () => calls.some((c) => c.url.includes('/graph/repair') && c.body?.dryRun === false),
      'dryRun=false repair apply request',
    );
  });
});

describe('computeLayeredLayout', () => {
  it('handles an empty graph', async () => {
    const { computeLayeredLayout } = await import('./DependencyGraphEditor');
    const layout = computeLayeredLayout([], []);
    assert.equal(layout.nodes.length, 0);
    assert.equal(layout.layerCount, 0);
    assert.ok(layout.width > 0 && layout.height > 0);
  });

  it('assigns monotonic topological layers to an acyclic DAG deterministically', async () => {
    const { computeLayeredLayout } = await import('./DependencyGraphEditor');
    const nodes = [
      makeNode({ id: 'bd-a', priority: 1 }),
      makeNode({ id: 'bd-b', priority: 2 }),
      makeNode({ id: 'bd-c', priority: 2 }),
      makeNode({ id: 'bd-d', priority: 0 }),
    ];
    const edges = [
      makeEdge('bd-a', 'bd-b'),
      makeEdge('bd-a', 'bd-c'),
      makeEdge('bd-b', 'bd-d'),
      makeEdge('bd-c', 'bd-d'),
    ];

    const layout = computeLayeredLayout(nodes, edges);
    assert.equal(layout.nodes.length, 4);
    assert.equal(layout.layerCount, 3);
    assert.equal(layout.byId.get('bd-a')!.layer, 0);
    assert.equal(layout.byId.get('bd-b')!.layer, 1);
    assert.equal(layout.byId.get('bd-c')!.layer, 1);
    assert.equal(layout.byId.get('bd-d')!.layer, 2);
    assert.ok(layout.byId.get('bd-a')!.x < layout.byId.get('bd-b')!.x);
    assert.ok(layout.byId.get('bd-b')!.x < layout.byId.get('bd-d')!.x);
    assertDistinctNonOverlapping(layout);

    // Determinism check with reversed input order.
    const reversed = computeLayeredLayout([...nodes].reverse(), [...edges].reverse());
    for (const node of nodes) {
      assert.equal(reversed.byId.get(node.id)!.x, layout.byId.get(node.id)!.x);
      assert.equal(reversed.byId.get(node.id)!.y, layout.byId.get(node.id)!.y);
    }
  });

  it('terminates cleanly on cyclic graphs and self-loops with distinct coordinates', async () => {
    const { computeLayeredLayout } = await import('./DependencyGraphEditor');
    const nodes = [
      makeNode({ id: 'bd-1' }),
      makeNode({ id: 'bd-2' }),
      makeNode({ id: 'bd-3' }),
      makeNode({ id: 'bd-self' }),
    ];
    const edges = [
      makeEdge('bd-1', 'bd-2', { isCycle: true }),
      makeEdge('bd-2', 'bd-3', { isCycle: true }),
      makeEdge('bd-3', 'bd-1', { isCycle: true }),
      makeEdge('bd-self', 'bd-self', { isCycle: true }),
    ];

    const layout = computeLayeredLayout(nodes, edges);
    assert.equal(layout.nodes.length, 4);
    assertDistinctNonOverlapping(layout);
  });

  it('packs disconnected components into distinct vertical bands', async () => {
    const { computeLayeredLayout } = await import('./DependencyGraphEditor');
    const nodes = [
      makeNode({ id: 'comp-a1' }),
      makeNode({ id: 'comp-a2' }),
      makeNode({ id: 'comp-b1' }),
      makeNode({ id: 'comp-b2' }),
      makeNode({ id: 'isolated' }),
    ];
    const edges = [makeEdge('comp-a1', 'comp-a2'), makeEdge('comp-b1', 'comp-b2')];

    const layout = computeLayeredLayout(nodes, edges);
    assert.equal(layout.nodes.length, 5);
    assertDistinctNonOverlapping(layout);

    const compA = layout.byId.get('comp-a1')!;
    const compB = layout.byId.get('comp-b1')!;
    const iso = layout.byId.get('isolated')!;
    assert.notEqual(compA.component, compB.component);
    assert.notEqual(compB.component, iso.component);
    assert.ok(compA.y + compA.height < compB.y || compB.y + compB.height < compA.y);
  });
});
