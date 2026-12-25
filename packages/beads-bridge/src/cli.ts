#!/usr/bin/env bun
import { resolve } from 'node:path';
import { readBeads } from './bd';
import { runDaemon } from './daemon';
import { analyzeBeadsGraph, applyRepairPlan, buildRepairPlan } from './graph-doctor';
import { initRepo } from './init';
import { printStatus } from './status';
import { syncRepo } from './sync';

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index >= 0) return args[index + 1];
  const prefixed = args.find((arg) => arg.startsWith(`${name}=`));
  return prefixed?.slice(name.length + 1);
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function repoOf(args: string[]): string | undefined {
  return argValue(args, '--repo') ?? argValue(args, '-C');
}

async function main() {
  const [, , command, ...args] = process.argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(
      'Usage: beads-bridge <init|sync|pull|push|daemon|status|graph-check|graph-fix> [--repo <path>] [options]',
    );
    return;
  }

  const cwd = repoOf(args);

  if (command === 'init') {
    const projectKey = argValue(args, '--project') ?? argValue(args, '-p');
    if (!projectKey) throw new Error('init requires --project <KEY>');
    const binding = await initRepo({
      cwd,
      projectKey,
      seedTypes: !hasFlag(args, '--no-seed-types'),
      syncMode: argValue(args, '--sync-mode'),
    });
    console.log(`Bound ${binding.repoKey} to ${binding.projectKey} as binding ${binding.id}`);
    return;
  }

  if (command === 'sync' || command === 'pull' || command === 'push') {
    const result = await syncRepo({
      cwd,
      force: hasFlag(args, '--force') || command !== 'sync',
      direction: command === 'sync' ? 'both' : command,
    });
    console.log(result.skipped ? 'Already up to date' : `Synced binding ${result.bindingId}`);
    return;
  }

  if (command === 'daemon') {
    await runDaemon({ once: hasFlag(args, '--once'), cwd });
    return;
  }

  if (command === 'status') {
    await printStatus({ cwd });
    return;
  }

  if (command === 'graph-check') {
    const repoPath = resolve(cwd ?? process.cwd());
    const beads = readBeads(repoPath);
    const report = analyzeBeadsGraph(beads);
    if (hasFlag(args, '--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const s = report.summary;
      console.log(
        [
          `Graph health: ${s.healthy ? 'HEALTHY' : 'ISSUES FOUND'}`,
          `nodes: ${s.nodeCount}, edges: ${s.edgeCount}`,
          `cycles: ${s.cycleCount} (${s.feedbackEdgeCount} feedback edges)`,
          `stale blockers: ${s.staleBlockerCount}`,
          `parent conflicts: ${s.parentConflictCount}`,
          `dangling refs: ${s.danglingRefCount}`,
          `redundant transitive edges: ${s.redundantEdgeCount}`,
          `depth-clamped subtrees: ${s.clampedSubtreeCount}`,
          `critical path length: ${s.criticalPathLength}`,
          report.criticalPath.nodes.length > 0
            ? `critical path: ${report.criticalPath.nodes.join(' -> ')}`
            : 'critical path: none',
        ].join('\n'),
      );
    }
    return;
  }

  if (command === 'graph-fix') {
    const repoPath = resolve(cwd ?? process.cwd());
    const explicitDryRun = hasFlag(args, '--dry-run');
    const explicitApply = hasFlag(args, '--apply');
    const dryRun = explicitDryRun || !explicitApply;
    const beads = readBeads(repoPath);
    const report = analyzeBeadsGraph(beads);
    const plan = buildRepairPlan(report, {
      pruneTransitive: hasFlag(args, '--prune-transitive'),
      flattenClamped: hasFlag(args, '--flatten-clamped'),
    });
    const result = applyRepairPlan(repoPath, plan, {
      dryRun,
      backupDir: argValue(args, '--backup-dir'),
      snapshot: dryRun ? undefined : { capturedAt: new Date().toISOString(), repoPath, beads, plan },
    });
    if (hasFlag(args, '--json')) {
      console.log(JSON.stringify({ report, plan, result }, null, 2));
    } else {
      console.log(
        dryRun
          ? `Dry run: ${plan.length} repair action(s) planned (pass --apply to execute)`
          : `Applied ${result.applied.length} repair action(s) (${result.failed.length} failed)`,
      );
      if (result.backupPath) console.log(`Backup written to ${result.backupPath}`);
      for (const action of plan) {
        console.log(`- [${action.category}] ${action.type}: ${action.reason}`);
      }
      for (const failure of result.failed) {
        console.error(`! failed ${failure.action.type}: ${failure.error}`);
      }
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
