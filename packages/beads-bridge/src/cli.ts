#!/usr/bin/env bun
import { runDaemon } from './daemon';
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

async function main() {
  const [, , command, ...args] = process.argv;
  if (!command || command === '--help' || command === '-h') {
    console.log('Usage: beads-bridge <init|sync|daemon|status> [options]');
    return;
  }

  if (command === 'init') {
    const projectKey = argValue(args, '--project') ?? argValue(args, '-p');
    if (!projectKey) throw new Error('init requires --project <KEY>');
    const binding = await initRepo({
      projectKey,
      seedTypes: !hasFlag(args, '--no-seed-types'),
      syncMode: argValue(args, '--sync-mode'),
    });
    console.log(`Bound ${binding.repoKey} to ${binding.projectKey} as binding ${binding.id}`);
    return;
  }

  if (command === 'sync') {
    const result = await syncRepo({ force: hasFlag(args, '--force') });
    console.log(result.skipped ? 'Already up to date' : `Synced binding ${result.bindingId}`);
    return;
  }

  if (command === 'daemon') {
    await runDaemon({ once: hasFlag(args, '--once') });
    return;
  }

  if (command === 'status') {
    await printStatus();
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
