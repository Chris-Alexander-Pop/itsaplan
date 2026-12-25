import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { auth } from '@repo/auth';
import { db } from '@repo/db';
import { repoTelemetryEvents } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { app } from '#tests/helpers/app';
import { signUpTestUser } from '#tests/helpers/auth';
import { authedApi, createProject } from '#tests/helpers/app';
import { initRepo } from '../../../../../../packages/beads-bridge/src/init';
import { saveConfig } from '../../../../../../packages/beads-bridge/src/config';
import { runDaemon } from '../../../../../../packages/beads-bridge/src/daemon';
import type { FetchLike } from '../../../../../../packages/beads-bridge/src/api';
import { resetDevIntel } from '../helpers';

const temps: string[] = [];

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function planFetch(): FetchLike {
  return async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, 'http://localhost:3000');
    return app.handle(new Request(url, init));
  };
}

describe('beads-bridge git scan', () => {
  beforeEach(async () => {
    await resetDevIntel();
    process.env.BEADS_BRIDGE_CONFIG_DIR = tempDir('beads-bridge-config-');
    process.env.BEADS_BRIDGE_STATE_DIR = tempDir('beads-bridge-state-');
  });

  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('ingests a new commit even when Dolt HEAD and board rev are unchanged', async () => {
    const owner = await signUpTestUser();
    const asOwner = authedApi(owner.cookie);
    await createProject(asOwner, { key: 'MKT', name: 'Marketing' });
    const { key } = await auth.api.createApiKey({ body: { userId: owner.userId, name: 'bridge' } });
    const repo = tempDir('beads-bridge-git-');
    spawnSync('git', ['init', '-q'], { cwd: repo });
    spawnSync('git', ['remote', 'add', 'upstream', 'https://github.com/example/upstream.git'], {
      cwd: repo,
    });
    spawnSync('git', ['config', 'user.email', 'dev@example.test'], { cwd: repo });
    spawnSync('git', ['config', 'user.name', 'Dev'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), 'one\n');
    spawnSync('git', ['add', 'README.md'], { cwd: repo });
    spawnSync('git', ['commit', '-qm', 'first'], { cwd: repo });
    process.env.FLIGHTDECK_API_KEY = key;
    process.env.FLIGHTDECK_API_URL = 'http://localhost:3000';
    saveConfig({ apiUrl: 'http://localhost:3000', apiKey: key, bindings: [] });
    const binding = await initRepo({ cwd: repo, projectKey: 'MKT', fetchImpl: planFetch() });

    writeFileSync(join(repo, 'README.md'), 'two\n');
    spawnSync('git', ['add', 'README.md'], { cwd: repo });
    spawnSync('git', ['commit', '-qm', 'second without beads'], { cwd: repo });
    await runDaemon({ fetchImpl: planFetch(), once: true });

    const rows = await db
      .select()
      .from(repoTelemetryEvents)
      .where(eq(repoTelemetryEvents.repoBindingId, binding.id));
    expect(
      rows.some((row) => row.eventType === 'commit' && row.summary === 'second without beads'),
    ).toBe(true);
  }, 30000);
});
