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

function repoOf(args: string[]): string | undefined {
  return argValue(args, '--repo') ?? argValue(args, '-C');
}

async function main() {
  const [, , command, ...args] = process.argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(
      'Usage: beads-bridge <init|sync|pull|push|daemon|status> [--repo <path>] [options]',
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

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
