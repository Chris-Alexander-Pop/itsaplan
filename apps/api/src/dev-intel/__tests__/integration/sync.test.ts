import { beforeEach, describe, expect, it } from 'bun:test';
import { db, agentRun } from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { createAgent } from '#tests/helpers/agents';
import { bead, pullBeads, pushBeads, resetDevIntel, setupBindingProject } from '../helpers';

describe('beads sync API', () => {
  beforeEach(async () => {
    await resetDevIntel();
  });

  it('creates an issue from a local bead and stays idempotent', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const first = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-1', title: 'Local create' }),
    ]);
    expect(first.status).toBe(200);
    expect(first.data).toHaveLength(1);
    const issue = (await asOwner.issues({ issueId: first.data![0]!.issueId }).get()).data!;
    expect(issue.title).toBe('Local create');

    const second = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-1', title: 'Local create' }),
    ]);
    expect(second.data![0]!.issueId).toBe(first.data![0]!.issueId);
    const listed = (await asOwner.projects({ projectKey: 'MKT' }).issues.board.get()).data!.issues;
    expect(listed).toHaveLength(1);
  });

  it('reattaches through external_ref instead of creating a second issue', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const created = await pushBeads(asOwner, binding.id, [bead({ id: 'bd-1', title: 'Linked' })]);
    const issueId = created.data![0]!.issueId;
    await db.delete(beadsIssueLinks);
    const again = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-9', title: 'Linked', externalRef: `flightdeck:MKT:${issueId}` }),
    ]);
    expect(again.data![0]!.issueId).toBe(issueId);
    const rows = (await asOwner.projects({ projectKey: 'MKT' }).issues.board.get()).data!.issues;
    expect(rows).toHaveLength(1);
  });

  it('projects dependency edges and keeps raw types', async () => {
    const { asOwner, binding } = await setupBindingProject();
    await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-a', title: 'Blocker' }),
      bead({
        id: 'bd-b',
        title: 'Blocked',
        edges: [{ issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' }],
      }),
      bead({
        id: 'bd-c',
        title: 'Dup',
        edges: [{ issueId: 'bd-c', dependsOnId: 'bd-a', type: 'duplicates' }],
      }),
      bead({
        id: 'bd-d',
        title: 'Related',
        edges: [{ issueId: 'bd-d', dependsOnId: 'bd-a', type: 'discovered-from' }],
      }),
    ]);
    const links = await db.select().from(beadsIssueLinks);
    const blocked = links.find((link) => link.beadId === 'bd-b')!;
    expect(blocked.rawEdges).toEqual([{ issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' }]);
    const issue = (await asOwner.issues({ issueId: blocked.issueId! }).get()).data!;
    expect(issue.links.some((link) => link.kind === 'blocks')).toBe(true);
  });

  it('clamps depth greater than 8 and keeps the true parent', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const beads = Array.from({ length: 9 }, (_, index) =>
      bead({
        id: `bd-${index + 1}`,
        title: `Depth ${index + 1}`,
        parent: index === 0 ? null : `bd-${index}`,
      }),
    );
    const pushed = await pushBeads(asOwner, binding.id, beads);
    const deepest = pushed.data!.find((row) => row.beadId === 'bd-9')!;
    const issue = (await asOwner.issues({ issueId: deepest.issueId }).get()).data!;
    const depth7 = pushed.data!.find((row) => row.beadId === 'bd-7')!;
    expect(issue.parentId).toBe(depth7.issueId);
    const [link] = await db
      .select()
      .from(beadsIssueLinks)
      .where(eq(beadsIssueLinks.beadId, 'bd-9'));
    expect(link!.depthClamped).toBe(true);
    expect(link!.rawParentBeadId).toBe('bd-8');
    expect(issue.links.some((item) => item.kind === 'relates')).toBe(true);
  });

  it('writes a conflict backup when title and description both diverge', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const created = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-1', title: 'Original', description: 'Base' }),
    ]);
    const issueId = created.data![0]!.issueId;
    await asOwner.issues({ issueId }).patch({ title: 'Remote title', description: 'Remote body' });
    await pushBeads(asOwner, binding.id, [
      bead({
        id: 'bd-1',
        title: 'Local title',
        description: 'Local body',
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ]);
    const [link] = await db
      .select()
      .from(beadsIssueLinks)
      .where(eq(beadsIssueLinks.beadId, 'bd-1'));
    expect(link!.syncState).toBe('conflict');
    const feed = (await asOwner.issues({ issueId }).feed.get()).data!;
    expect(
      feed.items.some(
        (item) => item.kind === 'comment' && item.body?.includes('[Sync Conflict Backup]'),
      ),
    ).toBe(true);
  });

  it('does not clobber a remote planning edit when the local bead hash is unchanged', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const created = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-1', title: 'Plan me', priority: 2 }),
    ]);
    const issueId = created.data![0]!.issueId;
    await asOwner.issues({ issueId }).patch({ priority: 'urgent', title: 'Triaged' });
    await pushBeads(asOwner, binding.id, [bead({ id: 'bd-1', title: 'Plan me', priority: 2 })]);
    const issue = (await asOwner.issues({ issueId }).get()).data!;
    expect(issue.priority).toBe('urgent');
    expect(issue.title).toBe('Triaged');
  });

  it('recomputes Ready Queue fields when a blocker closes outside the delta', async () => {
    const { asOwner, binding } = await setupBindingProject();
    await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-a', title: 'Blocker' }),
      bead({
        id: 'bd-b',
        title: 'Blocked',
        edges: [{ issueId: 'bd-b', dependsOnId: 'bd-a', type: 'blocks' }],
      }),
    ]);
    let [dependent] = await db
      .select()
      .from(beadsIssueLinks)
      .where(eq(beadsIssueLinks.beadId, 'bd-b'));
    expect(dependent!.isReady).toBe(false);
    expect(dependent!.blockerCount).toBe(1);

    await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-a', title: 'Blocker', status: 'closed' }),
    ]);
    [dependent] = await db.select().from(beadsIssueLinks).where(eq(beadsIssueLinks.beadId, 'bd-b'));
    expect(dependent!.blockerCount).toBe(0);
    expect(dependent!.isReady).toBe(true);
  });

  it('does not enqueue automation when the bridge writes a delegate or column', async () => {
    const { asOwner, binding, view } = await setupBindingProject();
    const agent = (
      await createAgent(asOwner, 'MKT', { name: 'Runner', username: 'runner', kind: 'internal' })
    ).data!.agent;
    const teamId = (await asOwner.projects.get()).data!.find(
      (project) => project.key === 'MKT',
    )!.teamId;
    await asOwner
      .teams({ teamId })
      ['ai-agents']({ agentId: agent.id })
      .patch({ triggerOnAssign: true });
    const started = view.columns.find((column) => column.stateType === 'started')!;
    await asOwner.projects({ projectKey: 'MKT' })['agent-schedules'].post({
      agentId: agent.id,
      name: 'On start',
      type: 'status',
      columnId: started.id,
    });
    await asOwner.projects({ projectKey: 'MKT' }).settings.subtasks.patch({
      completeParent: false,
      closeSubtasks: true,
    });

    const pushed = await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-parent', title: 'Parent' }),
      bead({ id: 'bd-child', title: 'Child', parent: 'bd-parent' }),
    ]);
    await pushBeads(asOwner, binding.id, [
      bead({
        id: 'bd-parent',
        title: 'Parent',
        status: 'closed',
        assignee: 'runner',
      }),
      bead({ id: 'bd-child', title: 'Child', parent: 'bd-parent' }),
    ]);

    const runs = await db.select().from(agentRun);
    expect(runs).toHaveLength(0);
    const child = pushed.data!.find((row) => row.beadId === 'bd-child')!;
    const childIssue = (await asOwner.issues({ issueId: child.issueId }).get()).data!;
    const done = view.columns.find((column) => column.stateType === 'completed')!;
    expect(childIssue.columnId).not.toBe(done.id);
  });

  it('returns orphaned links after the remote issue is deleted', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const created = await pushBeads(asOwner, binding.id, [bead({ id: 'bd-1', title: 'Gone' })]);
    await asOwner.issues({ issueId: created.data![0]!.issueId }).delete();
    const pulled = await pullBeads(asOwner, binding.id, '0');
    expect(pulled.data!.orphaned).toEqual([{ beadId: 'bd-1', issueId: null }]);
  });

  it('short-circuits pull when the board rev is unchanged', async () => {
    const { asOwner, binding, view } = await setupBindingProject();
    await pushBeads(asOwner, binding.id, [bead({ id: 'bd-1', title: 'Once' })]);
    const rev = (await asOwner.sync.rev.get({ query: { scopes: `board:${view.project.id}` } }))
      .data!.revs[`board:${view.project.id}`]!;
    const pulled = await pullBeads(asOwner, binding.id, rev);
    expect(pulled.data!.unchanged).toBe(true);
  });
});
