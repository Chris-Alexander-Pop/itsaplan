import { beforeEach, describe, expect, it } from 'bun:test';
import { db } from '@repo/db';
import { repoBindings, repoTelemetryEvents } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { api } from '#tests/helpers/app';
import { bead, pushBeads, resetDevIntel, setupBindingProject } from '../helpers';

describe('beads telemetry API', () => {
  beforeEach(async () => {
    await resetDevIntel();
  });

  it('inserts commit events and skips a duplicate SHA', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const pushed = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-abc', title: 'Linked commit' }),
    ]);
    const issueId = pushed.data![0]!.issueId;
    const event = {
      eventType: 'commit',
      externalKey: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      occurredAt: '2026-12-22T08:00:00.000Z',
      summary: 'feat: linked [bd-abc]',
      branch: 'main',
      filesChanged: 2,
      insertions: 10,
      deletions: 1,
      beadId: 'bd-abc',
    };
    const first = await asOwner.beads.telemetry({ bindingId: binding.id }).post({
      events: [event],
      lastGitCursor: { heads: { main: event.externalKey } },
    });
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ inserted: 1, skipped: 0 });

    const second = await asOwner.beads.telemetry({ bindingId: binding.id }).post({
      events: [event],
      lastGitCursor: { heads: { main: event.externalKey } },
    });
    expect(second.data).toEqual({ inserted: 0, skipped: 1 });

    const rows = await db
      .select()
      .from(repoTelemetryEvents)
      .where(eq(repoTelemetryEvents.repoBindingId, binding.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: 'commit',
      externalKey: event.externalKey,
      issueId,
      beadId: 'bd-abc',
      filesChanged: 2,
    });

    const [stored] = await db.select().from(repoBindings).where(eq(repoBindings.id, binding.id));
    expect(stored!.lastGitCursor).toEqual({ heads: { main: event.externalKey } });
    expect(stored!.lastCommitScannedAt).toBeTruthy();
  });

  it('rejects an unauthenticated telemetry ingest', async () => {
    const { binding } = await setupBindingProject();
    const response = await api.beads.telemetry({ bindingId: binding.id }).post({ events: [] });
    expect(response.status).toBe(401);
  });
});
