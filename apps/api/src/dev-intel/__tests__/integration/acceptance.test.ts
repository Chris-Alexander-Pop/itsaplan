import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { auth } from '@repo/auth';
import { app } from '#tests/helpers/app';
import { signUpTestUser } from '#tests/helpers/auth';
import { authedApi, createProject } from '#tests/helpers/app';
import { initRepo } from '../../../../../../packages/beads-bridge/src/init';
import { printStatus } from '../../../../../../packages/beads-bridge/src/status';
import { syncRepo } from '../../../../../../packages/beads-bridge/src/sync';
import { readBeads } from '../../../../../../packages/beads-bridge/src/bd';
import { saveConfig } from '../../../../../../packages/beads-bridge/src/config';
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

async function setupRepo() {
  const owner = await signUpTestUser();
  const asOwner = authedApi(owner.cookie);
  await createProject(asOwner, { key: 'MKT', name: 'Marketing' });
  const { key } = await auth.api.createApiKey({ body: { userId: owner.userId, name: 'bridge' } });
  const repo = tempDir('beads-bridge-repo-');
  spawnSync('git', ['init', '-q'], { cwd: repo });
  process.env.FLIGHTDECK_API_KEY = key;
  process.env.FLIGHTDECK_API_URL = 'http://localhost:3000';
  saveConfig({ apiUrl: 'http://localhost:3000', apiKey: key, bindings: [] });
  await initRepo({ cwd: repo, projectKey: 'MKT', fetchImpl: planFetch() });
  return { owner, asOwner, repo, key };
}

describe('beads-bridge acceptance', () => {
  beforeEach(async () => {
    await resetDevIntel();
    process.env.BEADS_BRIDGE_CONFIG_DIR = tempDir('beads-bridge-config-');
    process.env.BEADS_BRIDGE_STATE_DIR = tempDir('beads-bridge-state-');
  });

  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("creates an Flightdeck issue from a local bead", async () => {
    const { asOwner, repo } = await setupRepo();
    spawnSync('bd', ['create', 'From beads', '-d', 'Local', '--json'], { cwd: repo });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const rows = (await asOwner.projects({ projectKey: 'MKT' }).issues.board.get()).data!.issues;
    expect(rows.some((issue) => issue.title === 'From beads')).toBe(true);
  }, 30000);

  it('pulls remote triage back into the bead', async () => {
    const { asOwner, repo } = await setupRepo();
    spawnSync('bd', ['create', 'Triage me', '--json'], { cwd: repo });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const issue = (
      await asOwner.projects({ projectKey: 'MKT' }).issues.board.get()
    ).data!.issues.find((row) => row.title === 'Triage me')!;
    await asOwner.issues({ issueId: issue.id }).patch({ priority: 'urgent', title: 'Triaged' });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const bead = readBeads(repo).find(
      (row) => row.title === 'Triaged' || row.title === 'Triage me',
    )!;
    expect(bead.title).toBe('Triaged');
    expect(bead.priority).toBe(0);
  }, 30000);

  it("ignores a second pull of the bridge's own write as an echo", async () => {
    const { repo } = await setupRepo();
    spawnSync('bd', ['create', 'Echo', '--json'], { cwd: repo });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const before = readBeads(repo)[0]!;
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const after = readBeads(repo)[0]!;
    expect(after.title).toBe(before.title);
    expect(after.updatedAt).toBe(before.updatedAt);
  }, 30000);

  it('does not create a second bead for a remote-created issue', async () => {
    const { asOwner, repo } = await setupRepo();
    const view = (await asOwner.projects({ projectKey: 'MKT' }).get()).data!;
    await asOwner.projects({ projectKey: 'MKT' }).issues.post({
      columnId: view.columns[0]!.id,
      title: 'Remote only',
    });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    expect(readBeads(repo).filter((bead) => bead.title === 'Remote only')).toHaveLength(1);
  }, 30000);

  it('leaves an orphaned local bead in place', async () => {
    const { asOwner, repo } = await setupRepo();
    spawnSync('bd', ['create', 'Keep me', '--json'], { cwd: repo });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const issue = (
      await asOwner.projects({ projectKey: 'MKT' }).issues.board.get()
    ).data!.issues.find((row) => row.title === 'Keep me')!;
    await asOwner.issues({ issueId: issue.id }).delete();
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const bead = readBeads(repo).find((row) => row.title === 'Keep me')!;
    expect(bead.labels).toContain('beads:orphaned');
  }, 30000);

  it('records an offline error and syncs after the API returns', async () => {
    const { repo } = await setupRepo();
    spawnSync('bd', ['create', 'Offline', '--json'], { cwd: repo });
    const down: FetchLike = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    await expect(syncRepo({ cwd: repo, fetchImpl: down, force: true })).rejects.toThrow();
    const status = await printStatus({ cwd: repo, fetchImpl: down });
    expect(status.local.lastError).toBeTruthy();
    expect(readBeads(repo).some((bead) => bead.title === 'Offline')).toBe(true);
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const recovered = await printStatus({ cwd: repo, fetchImpl: planFetch() });
    expect(recovered.local.lastError).toBeNull();
  }, 30000);

  it('does not retrigger a full rewrite after external_ref write-back', async () => {
    const { repo } = await setupRepo();
    spawnSync('bd', ['create', 'Linked', '--json'], { cwd: repo });
    await syncRepo({ cwd: repo, fetchImpl: planFetch(), force: true });
    const bead = readBeads(repo)[0]!;
    expect(bead.externalRef).toMatch(/^flightdeck:MKT:\d+$/);
    const again = await syncRepo({ cwd: repo, fetchImpl: planFetch() });
    expect(again.skipped).toBe(true);
  }, 30000);
});
