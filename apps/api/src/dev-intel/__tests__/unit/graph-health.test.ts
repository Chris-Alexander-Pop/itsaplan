import { describe, expect, it } from 'bun:test';
import {
  DEPTH_CLAMPED_LABEL,
  analyzeGraph,
  applyGraphRepairInMemory,
  buildGraphRepairPlan,
  type GraphBeadInput,
} from '../../graph-health';
import { graphRoutes } from '../../graph-routes';
import type { BeadsEdge } from '../../mapping';

function makeNode(
  id: string,
  overrides: Partial<GraphBeadInput> = {},
): GraphBeadInput {
  return {
    id,
    title: overrides.title ?? `Node ${id}`,
    status: overrides.status ?? 'open',
    stateType: overrides.stateType ?? (overrides.status === 'closed' ? 'completed' : 'unstarted'),
    priority: overrides.priority ?? 2,
    issueType: overrides.issueType ?? 'task',
    parent: overrides.parent ?? null,
    labels: overrides.labels ?? [],
    edges: overrides.edges ?? [],
    issueId: overrides.issueId ?? null,
    beadId: overrides.beadId ?? id,
    identifier: overrides.identifier ?? id,
    projectId: overrides.projectId ?? 1,
    projectKey: overrides.projectKey ?? 'PRJ',
    isReady: overrides.isReady ?? true,
    blockerCount: overrides.blockerCount ?? 0,
    unblocksCount: overrides.unblocksCount ?? 0,
    depthClamped: overrides.depthClamped ?? false,
    fromBead: overrides.fromBead ?? true,
  };
}

describe('dev-intel graph-health', () => {
  it('annotates graph nodes and edges with cycle, stale, redundant, dangling, and critical path flags', () => {
    const nodes: GraphBeadInput[] = [
      makeNode('bd-done', { status: 'closed' }),
      makeNode('bd-a'),
      makeNode('bd-b'),
      makeNode('bd-c', { status: 'blocked' }),
      makeNode('bd-x'),
      makeNode('bd-y'),
    ];
    const edges: BeadsEdge[] = [
      // Critical path: bd-a -> bd-b -> bd-c (with redundant bd-a -> bd-c)
      { issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' },
      { issueId: 'bd-c', dependsOnId: 'bd-b', type: 'blocks' },
      { issueId: 'bd-c', dependsOnId: 'bd-a', type: 'blocks' },
      // Stale blocker on bd-c (bd-done is closed)
      { issueId: 'bd-c', dependsOnId: 'bd-done', type: 'blocks' },
      // Cycle: bd-x <-> bd-y
      { issueId: 'bd-y', dependsOnId: 'bd-x', type: 'blocks' },
      { issueId: 'bd-x', dependsOnId: 'bd-y', type: 'blocks' },
      // Dangling edge
      { issueId: 'bd-a', dependsOnId: 'bd-missing', type: 'blocks' },
    ];

    const result = analyzeGraph(nodes, edges);
    expect(result.report.summary.healthy).toBe(false);
    expect(result.report.cycles).toHaveLength(1);
    expect(result.report.staleBlockers.some((item) => item.kind === 'closed_blocker')).toBe(true);
    expect(result.report.redundantEdges).toHaveLength(1);
    expect(result.report.danglingRefs).toHaveLength(1);
    expect(result.report.criticalPath.nodes).toEqual(['bd-a', 'bd-b', 'bd-c']);

    const edgeById = (id: string) => result.edges.find((edge) => edge.id === id)!;
    expect(edgeById('bd-a->bd-c:blocks').isRedundant).toBe(true);
    expect(edgeById('bd-done->bd-c:blocks').isStale).toBe(true);
    expect(edgeById('bd-x->bd-y:blocks').isCycle).toBe(true);
    expect(edgeById('bd-missing->bd-a:blocks').isDangling).toBe(true);

    // Flow direction: blocker is source, blocked is target
    expect(edgeById('bd-a->bd-b:blocks').source).toBe('bd-a');
    expect(edgeById('bd-a->bd-b:blocks').target).toBe('bd-b');

    const nodeA = result.nodes.find((node) => node.id === 'bd-a')!;
    expect(nodeA.onCriticalPath).toBe(true);
    expect(nodeA.bottleneckScore).toBeGreaterThan(0);
  });

  it('repairs all anomaly classes cleanly and idempotently in memory', () => {
    const nodes: GraphBeadInput[] = [
      makeNode('bd-done', { status: 'closed', stateType: 'completed' }),
      makeNode('bd-stuck', { status: 'blocked' }),
      makeNode('bd-parent', { issueType: 'epic' }),
      makeNode('bd-child', { parent: 'bd-parent' }),
      makeNode('bd-dangling-parent', { parent: 'bd-ghost' }),
    ];
    for (let i = 2; i <= 10; i++) {
      nodes.push(
        makeNode(`bd-d${i}`, {
          parent: i === 2 ? 'bd-parent' : `bd-d${i - 1}`,
          depthClamped: i > 8,
          labels: i > 8 ? [DEPTH_CLAMPED_LABEL] : [],
        }),
      );
    }
    const edges: BeadsEdge[] = [
      { issueId: 'bd-stuck', dependsOnId: 'bd-done', type: 'blocks' },
      { issueId: 'bd-parent', dependsOnId: 'bd-child', type: 'blocks' },
      { issueId: 'bd-d3', dependsOnId: 'bd-d2', type: 'blocks' },
      { issueId: 'bd-d4', dependsOnId: 'bd-d3', type: 'blocks' },
      { issueId: 'bd-d4', dependsOnId: 'bd-d2', type: 'blocks' },
    ];

    const before = analyzeGraph(nodes, edges);
    const plan = buildGraphRepairPlan(before.report, {
      pruneTransitive: true,
      flattenClamped: true,
    });
    const repaired = applyGraphRepairInMemory(nodes, edges, plan);
    const after = analyzeGraph(repaired.nodes, repaired.edges);

    expect(after.report.summary.healthy).toBe(true);
    expect(after.report.cycles).toHaveLength(0);
    expect(after.report.staleBlockers).toHaveLength(0);
    expect(after.report.parentConflicts).toHaveLength(0);
    expect(after.report.danglingRefs).toHaveLength(0);
    expect(after.report.redundantEdges).toHaveLength(0);
    expect(after.report.clampedSubtrees).toHaveLength(0);
    expect(
      buildGraphRepairPlan(after.report, { pruneTransitive: true, flattenClamped: true }),
    ).toHaveLength(0);
  });

  it('exports the graphRoutes Elysia plugin', () => {
    expect(graphRoutes).toBeDefined();
    expect(typeof graphRoutes.handle).toBe('function');
  });
});
