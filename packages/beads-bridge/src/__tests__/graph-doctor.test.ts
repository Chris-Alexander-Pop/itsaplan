import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEPTH_CLAMPED_LABEL,
  analyzeBeadsGraph,
  applyRepairPlan,
  applyRepairPlanInMemory,
  buildRepairPlan,
  type BdRunner,
  type GraphBead,
} from '../graph-doctor';
import type { BeadsEdge } from '../mapping';

function makeBead(
  id: string,
  overrides: Partial<GraphBead> = {},
): GraphBead {
  return {
    id,
    title: overrides.title ?? `Bead ${id}`,
    status: overrides.status ?? 'open',
    priority: overrides.priority ?? 2,
    issueType: overrides.issueType ?? 'task',
    parent: overrides.parent ?? null,
    labels: overrides.labels ?? [],
    edges: overrides.edges ?? [],
  };
}

describe('graph-doctor analyzer', () => {
  it('reports a healthy DAG with accurate critical path and bottleneck scores', () => {
    const beads: GraphBead[] = [
      makeBead('bd-a'),
      makeBead('bd-b'),
      makeBead('bd-c'),
      makeBead('bd-d'),
      makeBead('bd-e', { status: 'closed' }),
    ];
    const edges: BeadsEdge[] = [
      { issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' },
      { issueId: 'bd-c', dependsOnId: 'bd-b', type: 'blocks' },
      { issueId: 'bd-d', dependsOnId: 'bd-a', type: 'blocks' },
      // Edge involving closed bead is NOT a stale blocker because bd-a is open,
      // and bd-e is closed (excluded from critical path).
      { issueId: 'bd-e', dependsOnId: 'bd-a', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    expect(report.summary.healthy).toBe(true);
    expect(report.cycles).toHaveLength(0);
    expect(report.staleBlockers).toHaveLength(0);
    expect(report.parentConflicts).toHaveLength(0);
    expect(report.redundantEdges).toHaveLength(0);
    expect(report.danglingRefs).toHaveLength(0);
    expect(report.clampedSubtrees).toHaveLength(0);

    expect(report.criticalPath.nodes).toEqual(['bd-a', 'bd-b', 'bd-c']);
    expect(report.criticalPath.length).toBe(3);
    const rootBn = report.criticalPath.bottlenecks.find((item) => item.beadId === 'bd-a')!;
    expect(rootBn.onCriticalPath).toBe(true);
    expect(rootBn.downstreamCount).toBe(3); // b, c, d (not closed e)
  });

  it('detects 2-node, 3-node, and self-loop cycles using Tarjan SCC', () => {
    const beads = [
      makeBead('bd-1'),
      makeBead('bd-2'),
      makeBead('bd-3'),
      makeBead('bd-self'),
      makeBead('bd-free'),
    ];
    const edges: BeadsEdge[] = [
      // 3-node cycle: 1 -> 2 -> 3 -> 1
      { issueId: 'bd-2', dependsOnId: 'bd-1', type: 'blocks' },
      { issueId: 'bd-3', dependsOnId: 'bd-2', type: 'blocks' },
      { issueId: 'bd-1', dependsOnId: 'bd-3', type: 'blocks' },
      // self-loop
      { issueId: 'bd-self', dependsOnId: 'bd-self', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    expect(report.summary.healthy).toBe(false);
    expect(report.cycles).toHaveLength(2);
    const threeCycle = report.cycles.find((cycle) => cycle.nodes.length === 3)!;
    expect(threeCycle.nodes).toEqual(['bd-1', 'bd-2', 'bd-3']);
    expect(threeCycle.feedbackEdges).toHaveLength(1);
    const selfCycle = report.cycles.find((cycle) => cycle.nodes.includes('bd-self'))!;
    expect(selfCycle.feedbackEdges).toEqual([
      { issueId: 'bd-self', dependsOnId: 'bd-self', type: 'blocks' },
    ]);
  });

  it('prefers cutting blocking edges over parent-child edges in mixed cycles', () => {
    const beads = [
      makeBead('bd-parent', { issueType: 'epic' }),
      makeBead('bd-child', { parent: 'bd-parent' }),
      makeBead('bd-grandchild', { parent: 'bd-child' }),
    ];
    const edges: BeadsEdge[] = [
      { issueId: 'bd-child', dependsOnId: 'bd-parent', type: 'parent-child' },
      { issueId: 'bd-grandchild', dependsOnId: 'bd-child', type: 'parent-child' },
      // Inverted blocking dependency: parent waits on grandchild
      { issueId: 'bd-parent', dependsOnId: 'bd-grandchild', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    expect(report.cycles).toHaveLength(1);
    expect(report.cycles[0]!.hasParentChild).toBe(true);
    expect(report.cycles[0]!.feedbackEdges).toEqual([
      { issueId: 'bd-parent', dependsOnId: 'bd-grandchild', type: 'blocks' },
    ]);
    expect(report.parentConflicts).toHaveLength(1);
    expect(report.parentConflicts[0]!.kind).toBe('parent_depends_on_descendant');
  });

  it('detects stale blockers and stuck blocked statuses accurately', () => {
    const beads = [
      makeBead('bd-closed', { status: 'closed' }),
      makeBead('bd-open-blocker', { status: 'open' }),
      makeBead('bd-stale-open', { status: 'open' }),
      makeBead('bd-stale-wip', { status: 'in_progress' }),
      makeBead('bd-stuck', { status: 'blocked' }),
      makeBead('bd-still-blocked', { status: 'blocked' }),
      makeBead('bd-deferred', { status: 'deferred' }),
    ];
    const edges: BeadsEdge[] = [
      { issueId: 'bd-stale-open', dependsOnId: 'bd-closed', type: 'blocks' },
      { issueId: 'bd-stale-wip', dependsOnId: 'bd-closed', type: 'conditional-blocks' },
      { issueId: 'bd-stuck', dependsOnId: 'bd-closed', type: 'waits-for' },
      { issueId: 'bd-still-blocked', dependsOnId: 'bd-closed', type: 'blocks' },
      { issueId: 'bd-still-blocked', dependsOnId: 'bd-open-blocker', type: 'blocks' },
      // deferred bead is excluded from flow stale alerts
      { issueId: 'bd-deferred', dependsOnId: 'bd-closed', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    const closedEdges = report.staleBlockers.filter((item) => item.kind === 'closed_blocker');
    expect(closedEdges.map((item) => item.beadId).sort()).toEqual([
      'bd-stale-open',
      'bd-stale-wip',
      'bd-still-blocked',
      'bd-stuck',
    ]);
    const stuck = report.staleBlockers.filter((item) => item.kind === 'stuck_blocked_status');
    expect(stuck.map((item) => item.beadId)).toEqual(['bd-stuck']);
  });

  it('detects parent cycles and self-parent pointers', () => {
    const beads = [
      makeBead('bd-a', { parent: 'bd-b' }),
      makeBead('bd-b', { parent: 'bd-a' }),
      makeBead('bd-self', { parent: 'bd-self' }),
    ];

    const report = analyzeBeadsGraph(beads);
    expect(report.parentConflicts.some((c) => c.kind === 'self_loop' && c.beadId === 'bd-self')).toBe(
      true,
    );
    expect(report.parentConflicts.some((c) => c.kind === 'parent_cycle')).toBe(true);
    expect(report.cycles.length).toBeGreaterThanOrEqual(2);
  });

  it('detects redundant transitive blocking edges', () => {
    const beads = [makeBead('bd-a'), makeBead('bd-b'), makeBead('bd-c'), makeBead('bd-d')];
    const edges: BeadsEdge[] = [
      { issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' },
      { issueId: 'bd-c', dependsOnId: 'bd-b', type: 'blocks' },
      { issueId: 'bd-d', dependsOnId: 'bd-c', type: 'blocks' },
      // Redundant shortcuts:
      { issueId: 'bd-c', dependsOnId: 'bd-a', type: 'blocks' },
      { issueId: 'bd-d', dependsOnId: 'bd-a', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    expect(report.redundantEdges).toHaveLength(2);
    expect(report.redundantEdges.map((item) => `${item.from}->${item.to}`).sort()).toEqual([
      'bd-a->bd-c',
      'bd-a->bd-d',
    ]);
  });

  it('detects dangling edge and parent references', () => {
    const beads = [
      makeBead('bd-a', { parent: 'bd-ghost-parent' }),
      makeBead('bd-b'),
    ];
    const edges: BeadsEdge[] = [
      { issueId: 'bd-b', dependsOnId: 'bd-ghost-dep', type: 'blocks' },
      { issueId: 'bd-missing-src', dependsOnId: 'bd-a', type: 'blocks' },
    ];

    const report = analyzeBeadsGraph(beads, edges);
    expect(report.danglingRefs).toHaveLength(3);
    expect(report.danglingRefs.map((ref) => ref.missingId).sort()).toEqual([
      'bd-ghost-dep',
      'bd-ghost-parent',
      'bd-missing-src',
    ]);
  });

  it('detects depth-clamped subtrees and flattens chains > 8 in one pass', () => {
    const beads: GraphBead[] = [];
    for (let i = 1; i <= 12; i++) {
      const id = `bd-d${String(i).padStart(2, '0')}`;
      const parent = i === 1 ? null : `bd-d${String(i - 1).padStart(2, '0')}`;
      beads.push(makeBead(id, { parent }));
    }
    beads.push(makeBead('bd-tagged', { labels: [DEPTH_CLAMPED_LABEL] }));

    const report = analyzeBeadsGraph(beads);
    expect(report.clampedSubtrees.map((item) => item.beadId)).toEqual([
      'bd-d09',
      'bd-d10',
      'bd-d11',
      'bd-d12',
      'bd-tagged',
    ]);
    for (const item of report.clampedSubtrees.filter((entry) => entry.depth > 8)) {
      expect(item.suggestedParentId).toBe('bd-d07');
    }

    const plan = buildRepairPlan(report, { flattenClamped: true });
    const next = applyRepairPlanInMemory(beads, [], plan);
    const after = analyzeBeadsGraph(next.beads, next.edges);
    expect(after.clampedSubtrees).toHaveLength(0);
  });

  it('is idempotent when applying full repair plan across all anomaly classes', () => {
    const beads: GraphBead[] = [
      makeBead('bd-root', { issueType: 'epic' }),
      makeBead('bd-closed', { status: 'closed' }),
      makeBead('bd-a', { parent: 'bd-root' }),
      makeBead('bd-b', { parent: 'bd-a' }),
      makeBead('bd-c', { status: 'blocked' }),
      makeBead('bd-orphan-parent', { parent: 'bd-missing' }),
      makeBead('bd-x'),
      makeBead('bd-y'),
      makeBead('bd-z'),
      makeBead('bd-self'),
    ];
    // Deep chain attached under bd-root (depth 1 -> 10)
    for (let i = 2; i <= 10; i++) {
      beads.push(
        makeBead(`bd-deep-${String(i).padStart(2, '0')}`, {
          parent: i === 2 ? 'bd-root' : `bd-deep-${String(i - 1).padStart(2, '0')}`,
          labels: i > 8 ? [DEPTH_CLAMPED_LABEL] : [],
        }),
      );
    }
    const edges: BeadsEdge[] = [
      // Inverted parent-child conflict: bd-root depends on bd-b
      { issueId: 'bd-root', dependsOnId: 'bd-b', type: 'blocks' },
      // Cycle: x -> y -> z -> x
      { issueId: 'bd-y', dependsOnId: 'bd-x', type: 'blocks' },
      { issueId: 'bd-z', dependsOnId: 'bd-y', type: 'blocks' },
      { issueId: 'bd-x', dependsOnId: 'bd-z', type: 'blocks' },
      // Self-loop
      { issueId: 'bd-self', dependsOnId: 'bd-self', type: 'blocks' },
      // Stale blocker leaving bd-c stuck in blocked
      { issueId: 'bd-c', dependsOnId: 'bd-closed', type: 'blocks' },
      // Dangling edge
      { issueId: 'bd-a', dependsOnId: 'bd-does-not-exist', type: 'blocks' },
      // Redundant transitive edges on chain: bd-a -> bd-c -> bd-self? Use clean nodes:
      { issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' },
      { issueId: 'bd-deep-03', dependsOnId: 'bd-deep-02', type: 'blocks' },
      { issueId: 'bd-deep-04', dependsOnId: 'bd-deep-03', type: 'blocks' },
      { issueId: 'bd-deep-04', dependsOnId: 'bd-deep-02', type: 'blocks' },
    ];

    const before = analyzeBeadsGraph(beads, edges);
    expect(before.summary.healthy).toBe(false);
    expect(before.cycles.length).toBeGreaterThan(0);
    expect(before.staleBlockers.length).toBeGreaterThan(0);
    expect(before.parentConflicts.length).toBeGreaterThan(0);
    expect(before.danglingRefs.length).toBeGreaterThan(0);
    expect(before.redundantEdges.length).toBeGreaterThan(0);
    expect(before.clampedSubtrees.length).toBeGreaterThan(0);

    // Default plan does NOT include opt-in pruneTransitive or flattenClamped
    const defaultPlan = buildRepairPlan(before);
    expect(defaultPlan.some((a) => a.category === 'redundant')).toBe(false);
    expect(defaultPlan.some((a) => a.category === 'clamped')).toBe(false);

    // Full plan fixes every single class
    const fullPlan = buildRepairPlan(before, {
      pruneTransitive: true,
      flattenClamped: true,
    });
    const repaired = applyRepairPlanInMemory(beads, edges, fullPlan);
    const after = analyzeBeadsGraph(repaired.beads, repaired.edges);

    expect(after.summary.healthy).toBe(true);
    expect(after.cycles).toHaveLength(0);
    expect(after.staleBlockers).toHaveLength(0);
    expect(after.parentConflicts).toHaveLength(0);
    expect(after.danglingRefs).toHaveLength(0);
    expect(after.redundantEdges).toHaveLength(0);
    expect(after.clampedSubtrees).toHaveLength(0);

    // Second pass yields an empty repair plan (strict idempotency).
    expect(buildRepairPlan(after, { pruneTransitive: true, flattenClamped: true })).toHaveLength(0);
  });
});

describe('applyRepairPlan', () => {
  it('defaults to dry-run without writing a backup or calling bd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-doctor-dry-'));
    try {
      const calls: string[][] = [];
      const runner: BdRunner = (_repo, args) => {
        calls.push(args);
        return { status: 0, stdout: '[]', stderr: '' };
      };
      const plan = buildRepairPlan(
        analyzeBeadsGraph(
          [makeBead('bd-a'), makeBead('bd-b')],
          [
            { issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' },
            { issueId: 'bd-a', dependsOnId: 'bd-b', type: 'blocks' },
          ],
        ),
      );
      const result = applyRepairPlan(dir, plan, { runBd: runner });
      expect(result.dryRun).toBe(true);
      expect(result.backupPath).toBeNull();
      expect(result.applied).toHaveLength(0);
      expect(result.skipped).toHaveLength(plan.length);
      expect(calls).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes a JSON backup snapshot before executing mutations when dryRun is false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-doctor-apply-'));
    const backupDir = join(dir, 'custom-backups');
    try {
      const events: string[] = [];
      let backupExistedDuringFirstMutation = false;

      const runner: BdRunner = (_repo, args) => {
        events.push(`bd:${args.join(' ')}`);
        if (args[0] === 'list') {
          return {
            status: 0,
            stdout: JSON.stringify([{ id: 'bd-a', title: 'A' }]),
            stderr: '',
          };
        }
        if (args[0] === 'dep' || args[0] === 'update') {
          backupExistedDuringFirstMutation =
            backupExistedDuringFirstMutation || existsSync(backupDir);
        }
        return { status: 0, stdout: '{}', stderr: '' };
      };

      const result = applyRepairPlan(
        dir,
        [
          {
            type: 'remove_dep',
            fromId: 'bd-b',
            toId: 'bd-a',
            edgeType: 'blocks',
            reason: 'Remove cycle edge',
            category: 'cycle',
          },
          {
            type: 'add_dep',
            fromId: 'bd-c',
            toId: 'bd-a',
            edgeType: 'blocks',
            reason: 'Restore edge',
            category: 'parent_conflict',
          },
          {
            type: 'set_status',
            beadId: 'bd-b',
            status: 'open',
            reason: 'Unblock bead',
            category: 'stale_blocker',
          },
          {
            type: 'reparent',
            beadId: 'bd-d',
            newParentId: 'bd-a',
            oldParentId: 'bd-z',
            removeLabel: DEPTH_CLAMPED_LABEL,
            reason: 'Flatten subtree',
            category: 'clamped',
          },
        ],
        { dryRun: false, backupDir, runBd: runner },
      );

      expect(result.dryRun).toBe(false);
      expect(result.backupPath).toBeTruthy();
      expect(existsSync(result.backupPath!)).toBe(true);
      expect(backupExistedDuringFirstMutation).toBe(true);

      const snapshot = JSON.parse(readFileSync(result.backupPath!, 'utf8'));
      expect(snapshot.beads).toEqual([{ id: 'bd-a', title: 'A' }]);
      expect(snapshot.plan).toHaveLength(4);

      expect(result.failed).toHaveLength(0);
      expect(result.applied).toHaveLength(4);
      expect(events).toEqual([
        'bd:list --json --all',
        'bd:dep remove bd-b bd-a',
        'bd:dep add bd-c bd-a --type blocks',
        'bd:update bd-b -s open --json',
        'bd:update bd-d --parent bd-a --remove-label beads:depth-clamped --json',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
