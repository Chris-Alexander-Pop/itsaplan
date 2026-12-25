import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareIssueBeads,
  pushIssueBeads,
  setBeadsCommandRunner,
  type CommandResult,
} from '../beads';
import { answer } from '../chat';
import { Client, type ChatMessage, type Run } from '../client';
import type { RunnerConfig } from '../config';
import { handleRun } from '../tasks';

const temps: string[] = [];

function tempRepo(withBeads: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'runner-beads-'));
  temps.push(dir);
  if (withBeads) mkdirSync(join(dir, '.beads'));
  return dir;
}

function ok(stdout = ''): CommandResult {
  return { status: 0, stdout, stderr: '' };
}

afterEach(() => {
  setBeadsCommandRunner(null);
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('runner beadsMode', () => {
  it('pulls, claims, primes, and prefixes the task for a bound issue', () => {
    const cwd = tempRepo(true);
    const calls: string[] = [];
    setBeadsCommandRunner((command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'git') return ok(`${cwd}\n`);
      if (command === 'beads-bridge' && args[0] === 'pull') return ok('Synced binding 1\n');
      if (command === 'bd' && args[0] === 'list') {
        return ok(JSON.stringify([{ id: 'bd-a3f8', external_ref: 'flightdeck:MKT:12' }]));
      }
      if (command === 'bd' && args[0] === 'update') return ok();
      if (command === 'bd' && args[0] === 'prime') return ok('remember: use JWT\n');
      return { status: 1, stdout: '', stderr: `unexpected ${command}` };
    });

    const prepared = prepareIssueBeads({
      cwd,
      issueId: 12,
      issueIdentifier: 'MKT-12',
      prompt: 'Ship it',
      systemPrompt: 'You are the agent.',
      actor: 'runner',
    });
    expect(prepared).toMatchObject({
      beadId: 'bd-a3f8',
      prompt: 'Work on bead bd-a3f8.\n\nShip it',
    });
    expect(prepared!.systemPrompt).toContain('You are the agent.');
    expect(prepared!.systemPrompt).toContain('remember: use JWT');
    expect(calls).toEqual([
      'git rev-parse --show-toplevel',
      `beads-bridge pull --repo ${cwd}`,
      'bd list --json --all',
      'bd update bd-a3f8 --claim',
      'bd prime',
    ]);
    setBeadsCommandRunner((command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      return ok();
    });
    pushIssueBeads(cwd);
    expect(calls.at(-1)).toBe(`beads-bridge push --repo ${cwd}`);
  });

  it('skips an unbound checkout and fails when a bound issue has no bead', () => {
    const unbound = tempRepo(false);
    setBeadsCommandRunner((command) => {
      if (command === 'git') return ok(`${unbound}\n`);
      return { status: 1, stdout: '', stderr: 'should not run' };
    });
    expect(
      prepareIssueBeads({
        cwd: unbound,
        issueId: 12,
        issueIdentifier: 'MKT-12',
        prompt: 'Ship it',
        systemPrompt: '',
        actor: 'runner',
      }),
    ).toBeNull();

    const bound = tempRepo(true);
    setBeadsCommandRunner((command, args) => {
      if (command === 'git') return ok(`${bound}\n`);
      if (command === 'beads-bridge' && args[0] === 'pull') return ok();
      if (command === 'bd' && args[0] === 'list') return ok('[]');
      return { status: 1, stdout: '', stderr: 'unexpected' };
    });
    expect(() =>
      prepareIssueBeads({
        cwd: bound,
        issueId: 12,
        issueIdentifier: 'MKT-12',
        prompt: 'Ship it',
        systemPrompt: '',
        actor: 'runner',
      }),
    ).toThrow('No local bead for MKT-12');
  });

  it('claims and pushes through an issue run when beadsMode is on', async () => {
    const cwd = tempRepo(true);
    const calls: string[] = [];
    setBeadsCommandRunner((command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'git') return ok(`${cwd}\n`);
      if (command === 'beads-bridge') return ok();
      if (command === 'bd' && args[0] === 'list') {
        return ok(JSON.stringify([{ id: 'bd-a3f8', external_ref: 'flightdeck:MKT:12' }]));
      }
      if (command === 'bd') return ok(args[0] === 'prime' ? 'prime\n' : '');
      return { status: 1, stdout: '', stderr: `unexpected ${command}` };
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({ nextOffset: 0, truncated: false })) as unknown as typeof fetch;
    const config: RunnerConfig = {
      name: 'runner',
      url: 'http://plan.test',
      apiKey: 'test',
      command: "printf 'Done'",
      args: [],
      cwd,
      env: {},
      concurrency: 1,
      pollIntervalMs: 1000,
      timeoutMs: 5000,
      outputFormat: 'text',
      beadsMode: true,
    };
    const run: Run = {
      id: 2,
      attempts: 1,
      trigger: 'delegation',
      prompt: 'Task',
      systemPrompt: 'Sys',
      issueId: 12,
      issueIdentifier: 'MKT-12',
    };
    try {
      await handleRun(config, new Client(config), () => {}, run);
      expect(calls).toContain(`beads-bridge pull --repo ${cwd}`);
      expect(calls).toContain('bd update bd-a3f8 --claim');
      expect(calls).toContain('bd prime');
      expect(calls).toContain(`beads-bridge push --repo ${cwd}`);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not claim when beadsMode is off, and chat skips Beads', async () => {
    const cwd = tempRepo(true);
    const calls: string[] = [];
    setBeadsCommandRunner((command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      return ok();
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({ nextOffset: 0, truncated: false })) as unknown as typeof fetch;
    const config: RunnerConfig = {
      name: '',
      url: 'http://plan.test',
      apiKey: 'test',
      command: "printf 'Done'",
      args: [],
      cwd,
      env: {},
      concurrency: 1,
      pollIntervalMs: 1000,
      timeoutMs: 5000,
      outputFormat: 'text',
      beadsMode: false,
    };
    const run: Run = {
      id: 1,
      attempts: 1,
      trigger: 'manual',
      prompt: 'Task',
      systemPrompt: '',
      issueId: 12,
      issueIdentifier: 'MKT-12',
    };
    const message: ChatMessage = {
      id: 7,
      attempts: 1,
      threadId: 't',
      prompt: 'Hello',
      systemPrompt: '',
      sessionId: null,
    };
    try {
      await handleRun(config, new Client(config), () => {}, run);
      await answer(config, new Client(config), message, new AbortController());
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
