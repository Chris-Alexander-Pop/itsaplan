import { describe, it, expect, beforeEach, afterAll } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../config';

// The config is what decides which agents a runner serves and what each one runs, and a
// wrong merge is silent: the runner starts, it just works for the wrong agent or with the
// wrong CLI.

const FLIGHTDECK_VARS = Object.keys(process.env).filter((name) => name.startsWith('FLIGHTDECK_'));
const saved = Object.fromEntries(FLIGHTDECK_VARS.map((name) => [name, process.env[name]]));

let dir: string;

beforeEach(async () => {
  for (const name of Object.keys(process.env).filter((name) => name.startsWith('FLIGHTDECK_'))) {
    delete process.env[name];
  }
  dir = await mkdtemp(join(tmpdir(), 'flightdeck-runner-'));
});

afterAll(() => {
  Object.assign(process.env, saved);
});

async function load(file: Record<string, unknown>, overrides = {}) {
  const path = join(dir, 'flightdeck-runner.json');
  await writeFile(path, JSON.stringify(file));
  return loadConfig(path, overrides);
}

const base = { url: 'http://localhost:3000/', agent: 'claude' };

describe('one agent', () => {
  it('reads the file, with no name to put in front of its log lines', async () => {
    const [config] = await load({ ...base, apiKey: 'key-a', concurrency: 4 });
    expect(config).toMatchObject({
      name: '',
      url: 'http://localhost:3000',
      apiKey: 'key-a',
      agent: 'claude',
      concurrency: 4,
    });
  });

  it('takes the key from the environment, so it stays out of the file', async () => {
    process.env.FLIGHTDECK_API_KEY = 'key-env';
    const [config] = await load(base);
    expect(config.apiKey).toBe('key-env');
  });

  it('reads ~ in the working directory as the home folder', async () => {
    const [config] = await load({ ...base, apiKey: 'key-a', cwd: '~/work/repo' });
    expect(config.cwd).toBe(`${homedir()}/work/repo`);
  });

  it('leaves beadsMode off unless the file or FLIGHTDECK_BEADS_MODE turns it on', async () => {
    const [off] = await load({ ...base, apiKey: 'key-a' });
    expect(off.beadsMode).toBe(false);
    const [on] = await load({ ...base, apiKey: 'key-a', beadsMode: true });
    expect(on.beadsMode).toBe(true);
    process.env.FLIGHTDECK_BEADS_MODE = '1';
    const [fromEnv] = await load({ ...base, apiKey: 'key-a' });
    expect(fromEnv.beadsMode).toBe(true);
  });
});

describe('several agents', () => {
  it('runs the shared setup under each key in apiKeys', async () => {
    const configs = await load({ ...base, cwd: '/work/repo', apiKeys: ['key-a', 'key-b'] });
    expect(configs.map((config) => config.apiKey)).toEqual(['key-a', 'key-b']);
    expect(configs.map((config) => config.name)).toEqual(['#1', '#2']);
    for (const config of configs) {
      expect(config).toMatchObject({ agent: 'claude', cwd: '/work/repo' });
    }
  });

  it('lets an entry replace what it names and inherit the rest', async () => {
    const [shared, own] = await load({
      ...base,
      cwd: '/work/repo',
      concurrency: 2,
      agents: [
        { apiKey: 'key-a', name: 'planner' },
        { apiKey: 'key-b', cwd: '/work/other', concurrency: 1, args: ['--model', 'opus'] },
      ],
    });
    expect(shared).toMatchObject({ name: 'planner', cwd: '/work/repo', concurrency: 2, args: [] });
    expect(own).toMatchObject({
      name: '#2',
      cwd: '/work/other',
      concurrency: 1,
      args: ['--model', 'opus'],
      agent: 'claude',
    });
  });

  it('drops the shared command when an entry names an agent, and the other way round', async () => {
    const [preset, own] = await load({
      url: base.url,
      command: 'my-agent',
      outputFormat: 'text',
      agents: [{ apiKey: 'key-a', agent: 'codex' }, { apiKey: 'key-b' }],
    });
    // The shared format described the command, so the entry that replaced it reads codex's
    // own stream instead of being handed 'text'.
    expect(preset).toMatchObject({
      agent: 'codex',
      command: undefined,
      outputFormat: 'codex-jsonl',
    });
    expect(own).toMatchObject({ agent: undefined, command: 'my-agent', outputFormat: 'text' });

    const [entry] = await load({
      ...base,
      agents: [{ apiKey: 'key-a', command: 'my-agent', outputFormat: 'text' }],
    });
    expect(entry).toMatchObject({ agent: undefined, command: 'my-agent' });
  });

  it('gives an entry priority over the environment, which describes them all', async () => {
    process.env.FLIGHTDECK_AGENT = 'codex';
    process.env.FLIGHTDECK_API_KEY = 'key-env';
    const [shared, own] = await load({
      url: base.url,
      agents: [{ apiKey: 'key-a' }, { apiKey: 'key-b', agent: 'antigravity' }],
    });
    expect(shared).toMatchObject({ apiKey: 'key-a', agent: 'codex' });
    expect(own).toMatchObject({ apiKey: 'key-b', agent: 'antigravity' });
  });

  it('refuses a config that says both, or that lists no agent at all', async () => {
    await expect(
      load({ ...base, apiKeys: ['key-a'], agents: [{ apiKey: 'key-b' }] }),
    ).rejects.toThrow('either apiKeys or agents');
    await expect(load({ ...base, apiKeys: [] })).rejects.toThrow('cannot be empty');
    // The shared key would be inherited, and both entries would poll as the one agent.
    await expect(
      load({ ...base, apiKey: 'key-shared', agents: [{ name: 'no key' }] }),
    ).rejects.toThrow('each with its own apiKey');
  });
});

describe('listen', () => {
  it('reads the port and the secret, from the file or the environment', async () => {
    const [config] = await load({
      ...base,
      apiKey: 'key-a',
      listen: 4000,
      signingSecret: 'whsec_a',
    });
    expect(config).toMatchObject({ listen: 4000, signingSecret: 'whsec_a' });

    process.env.FLIGHTDECK_LISTEN = '4100';
    process.env.FLIGHTDECK_SIGNING_SECRET = 'whsec_env';
    const [fromEnv] = await load({ ...base, apiKey: 'key-a' });
    expect(fromEnv).toMatchObject({ listen: 4100, signingSecret: 'whsec_env' });
  });

  it('leaves an agent without listen to the polling', async () => {
    const [config] = await load({ ...base, apiKey: 'key-a' });
    expect(config.listen).toBeUndefined();
  });

  it('refuses listen without a secret, and a port that is not one', async () => {
    await expect(load({ ...base, apiKey: 'key-a', listen: 4000 })).rejects.toThrow(
      'signingSecret is required',
    );
    for (const listen of [0, 70000, 'abc', 40.5]) {
      await expect(
        load({ ...base, apiKey: 'key-a', listen, signingSecret: 'whsec_a' }),
      ).rejects.toThrow('listen must be a port');
    }
  });

  it('accepts new presets and resolves harness aliases to canonical names', async () => {
    const [grok] = await load({ ...base, agent: 'agent', apiKey: 'key-a' });
    expect(grok).toMatchObject({ agent: 'grok', outputFormat: 'grok-plain' });

    const [gemini] = await load({ ...base, agent: 'gemini-cli', apiKey: 'key-a' });
    expect(gemini).toMatchObject({ agent: 'gemini', outputFormat: 'gemini-stream-json' });

    const [aider] = await load({ ...base, agent: 'aider', apiKey: 'key-a' });
    expect(aider).toMatchObject({ agent: 'aider', outputFormat: 'aider-plain' });

    const [goose] = await load({ ...base, agent: 'goose', apiKey: 'key-a' });
    expect(goose).toMatchObject({ agent: 'goose', outputFormat: 'goose-plain' });

    const [amp] = await load({ ...base, agent: 'amp', apiKey: 'key-a' });
    expect(amp).toMatchObject({ agent: 'amp', outputFormat: 'amp-stream-json' });

    const [agy] = await load({ ...base, agent: 'agy', apiKey: 'key-a' });
    expect(agy).toMatchObject({ agent: 'antigravity', outputFormat: 'antigravity-stream-json' });
  });

  it('needs a secret of its own for each agent on a port', async () => {
    await expect(
      load({ ...base, apiKeys: ['key-a', 'key-b'], listen: 4000, signingSecret: 'whsec_shared' }),
    ).rejects.toThrow('its own signingSecret');

    const configs = await load({
      ...base,
      listen: 4000,
      agents: [
        { apiKey: 'key-a', signingSecret: 'whsec_a' },
        { apiKey: 'key-b', signingSecret: 'whsec_b' },
      ],
    });
    expect(configs.map((config) => config.signingSecret)).toEqual(['whsec_a', 'whsec_b']);
  });
});
