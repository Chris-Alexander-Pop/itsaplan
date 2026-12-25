import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Issue runs can claim a local bead before the coding CLI starts. The runner talks to
// Beads only through `bd` and `beads-bridge`, so this Apache package never imports the
// AGPL bridge.

export type CommandResult = { status: number; stdout: string; stderr: string };

export type CommandRunner = (
  command: string,
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
) => CommandResult;

export type BeadsPrep = {
  beadId: string;
  cwd: string;
  prompt: string;
  systemPrompt: string;
};

type BeadRow = {
  id?: string;
  external_ref?: string | null;
  externalRef?: string | null;
};

let commandRunner: CommandRunner = defaultRunner;

export function setBeadsCommandRunner(runner: CommandRunner | null): void {
  commandRunner = runner ?? defaultRunner;
}

function defaultRunner(
  command: string,
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    env: { ...process.env, BD_NON_INTERACTIVE: '1', ...(opts.env ?? {}) },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function run(
  command: string,
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
): CommandResult {
  return commandRunner(command, args, opts);
}

function fail(command: string, args: string[], result: CommandResult): never {
  throw new Error(
    `${command} ${args.join(' ')} failed: ${result.stderr || result.stdout || `exit ${result.status}`}`,
  );
}

function gitRoot(cwd: string): string | null {
  const result = run('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

export function projectKeyFromIssue(identifier: string | null | undefined): string | null {
  if (!identifier) return null;
  const match = identifier.match(/^(.*)-\d+$/);
  const key = match?.[1]?.trim();
  return key || null;
}

export function externalRefOf(projectKey: string, issueId: number): string {
  return `flightdeck:${projectKey}:${issueId}`;
}

function parseBeads(text: string): BeadRow[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed) as BeadRow[] | { issues?: BeadRow[] };
  if (Array.isArray(parsed)) return parsed;
  return parsed.issues ?? [];
}

function unbound(result: CommandResult): boolean {
  return /not bound/i.test(`${result.stderr}\n${result.stdout}`);
}

export function prepareIssueBeads(opts: {
  cwd: string;
  issueId: number | null;
  issueIdentifier: string | null;
  prompt: string;
  systemPrompt: string;
  actor: string;
}): BeadsPrep | null {
  if (opts.issueId == null) return null;
  const root = gitRoot(opts.cwd);
  if (!root || !existsSync(join(root, '.beads'))) return null;

  const pull = run('beads-bridge', ['pull', '--repo', root], { cwd: root });
  if (pull.status !== 0) {
    if (unbound(pull)) return null;
    fail('beads-bridge', ['pull', '--repo', root], pull);
  }

  const projectKey = projectKeyFromIssue(opts.issueIdentifier);
  if (!projectKey) {
    throw new Error(
      `Beads mode needs an issue identifier to find the local bead for issue ${opts.issueId}`,
    );
  }
  const listed = run('bd', ['list', '--json', '--all'], { cwd: root });
  if (listed.status !== 0) fail('bd', ['list', '--json', '--all'], listed);
  const wanted = externalRefOf(projectKey, opts.issueId);
  const bead = parseBeads(listed.stdout).find(
    (row) => (row.external_ref ?? row.externalRef) === wanted,
  );
  if (!bead?.id) {
    throw new Error(
      `No local bead for ${opts.issueIdentifier} (${wanted}) after beads-bridge pull`,
    );
  }

  const claim = run('bd', ['update', bead.id, '--claim'], {
    cwd: root,
    env: { BEADS_ACTOR: opts.actor },
  });
  if (claim.status !== 0) fail('bd', ['update', bead.id, '--claim'], claim);

  const prime = run('bd', ['prime'], { cwd: root });
  if (prime.status !== 0) fail('bd', ['prime'], prime);
  const primeText = prime.stdout.trim();
  const systemPrompt = primeText
    ? `${opts.systemPrompt}\n\n${primeText}`.trim()
    : opts.systemPrompt;
  return {
    beadId: bead.id,
    cwd: root,
    prompt: `Work on bead ${bead.id}.\n\n${opts.prompt}`,
    systemPrompt,
  };
}

export function pushIssueBeads(cwd: string): void {
  const pushed = run('beads-bridge', ['push', '--repo', cwd], { cwd });
  if (pushed.status !== 0) fail('beads-bridge', ['push', '--repo', cwd], pushed);
}

export function beadsActorOf(name: string): string {
  return name.trim() || process.env.BEADS_ACTOR || process.env.USER || 'flightdeck-runner';
}
