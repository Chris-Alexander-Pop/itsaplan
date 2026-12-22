import { beforeEach, describe, expect, it } from 'bun:test';
import { db, projectDocument } from '@repo/db';
import { repoTelemetryEvents } from '@repo/db/dev-intel';
import { and, eq } from 'drizzle-orm';
import { AGENT_MEMORY_TITLE } from '../../memories';
import { bead, pushBeads, resetDevIntel, setupBindingProject } from '../helpers';

describe('beads memory mirror', () => {
  beforeEach(async () => {
    await resetDevIntel();
  });

  it('creates then updates the Agent Memory doc from pushed memories', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const first = await pushBeads(
      asOwner,
      binding.id,
      [bead({ id: 'bd-1', title: 'Memory host' })],
      [{ key: 'auth-jwt', content: 'auth module uses JWT' }],
    );
    expect(first.status).toBe(200);

    const listed = (await asOwner.projects({ projectKey: 'MKT' }).documents.get()).data!;
    const created = listed.find((doc) => doc.title === AGENT_MEMORY_TITLE);
    expect(created).toBeTruthy();
    const page = (await asOwner.documents({ documentId: created!.id }).get()).data!;
    expect(page.content).toContain('auth-jwt');
    expect(page.content).toContain('auth module uses JWT');

    const second = await pushBeads(
      asOwner,
      binding.id,
      [bead({ id: 'bd-1', title: 'Memory host' })],
      [
        { key: 'auth-jwt', content: 'auth module uses JWT not sessions' },
        { key: 'dolt-phantoms', content: 'Dolt phantom DBs hide in three places' },
      ],
    );
    expect(second.status).toBe(200);
    const updated = (await asOwner.documents({ documentId: created!.id }).get()).data!;
    expect(updated.content).toContain('auth module uses JWT not sessions');
    expect(updated.content).toContain('dolt-phantoms');
    expect(updated.version).toBeGreaterThan(page.version);

    const synced = await db
      .select()
      .from(repoTelemetryEvents)
      .where(
        and(
          eq(repoTelemetryEvents.repoBindingId, binding.id),
          eq(repoTelemetryEvents.eventType, 'memory_synced'),
        ),
      );
    expect(synced.length).toBeGreaterThanOrEqual(2);
  });

  it('leaves bead sync succeeding when the Agent Memory doc is locked', async () => {
    const { asOwner, binding } = await setupBindingProject();
    await pushBeads(
      asOwner,
      binding.id,
      [bead({ id: 'bd-1', title: 'Memory host' })],
      [{ key: 'one', content: 'first' }],
    );
    const listed = (await asOwner.projects({ projectKey: 'MKT' }).documents.get()).data!;
    const created = listed.find((doc) => doc.title === AGENT_MEMORY_TITLE)!;
    const page = (await asOwner.documents({ documentId: created.id }).get()).data!;
    const locked = await asOwner.documents({ documentId: created.id }).lock.post({
      version: page.version,
    });
    expect(locked.status).toBe(200);

    const again = await pushBeads(
      asOwner,
      binding.id,
      [bead({ id: 'bd-1', title: 'Memory host' })],
      [{ key: 'one', content: 'changed after lock' }],
    );
    expect(again.status).toBe(200);
    const [row] = await db
      .select({ content: projectDocument.content })
      .from(projectDocument)
      .where(eq(projectDocument.id, created.id));
    expect(row!.content).toContain('first');
    expect(row!.content).not.toContain('changed after lock');
  });
});
