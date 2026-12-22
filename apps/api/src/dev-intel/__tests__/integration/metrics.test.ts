import { beforeEach, describe, expect, it } from 'bun:test';
import { agentRun, db, issueStatus } from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { and, eq, isNull } from 'drizzle-orm';
import { api, authedApi, ownWorkspaceId, type Api, createProject } from '#tests/helpers/app';
import { signUpTestUser } from '#tests/helpers/auth';
import { createAgent } from '#tests/helpers/agents';
import { bead, pushBeads, resetDevIntel, setupBindingProject } from '../helpers';

async function setupNative() {
  const owner = await signUpTestUser();
  const asOwner = authedApi(owner.cookie);
  await createProject(asOwner, { key: 'MKT', name: 'Marketing' });
  const view = (await asOwner.projects({ projectKey: 'MKT' }).get()).data!;
  return {
    owner,
    asOwner,
    view,
    workspaceId: await ownWorkspaceId(asOwner),
    columns: Object.fromEntries(view.columns.map((column) => [column.name, column.id])),
  };
}

function createIssue(client: Api, columnId: number, patch: Record<string, unknown> = {}) {
  return client.projects({ projectKey: 'MKT' }).issues.post({ columnId, title: 'Task', ...patch });
}

function queue(client: Api, workspaceId: number, query: Record<string, unknown> = {}) {
  return client['dev-intel'].workspaces({ workspaceId })['ready-queue'].get({ query });
}

async function backdateOpenStatus(issueId: number, hoursAgo: number) {
  await db
    .update(issueStatus)
    .set({ enteredAt: new Date(Date.now() - hoursAgo * 3_600_000) })
    .where(and(eq(issueStatus.issueId, issueId), isNull(issueStatus.leftAt)));
}

describe('dev-intel metrics', () => {
  beforeEach(async () => {
    await resetDevIntel();
  });

  it('ranks native ready issues with default leverage and honors weight overrides', async () => {
    const { asOwner, workspaceId, columns } = await setupNative();
    const urgent = (
      await createIssue(asOwner, columns.Todo, { title: 'Urgent', priority: 'urgent' })
    ).data!;
    const low = (await createIssue(asOwner, columns.Todo, { title: 'Low', priority: 'low' })).data!;

    const defaults = await queue(asOwner, workspaceId);
    expect(defaults.status).toBe(200);
    expect(defaults.data!.items.map((row) => row.issueId)).toEqual([urgent.id, low.id]);
    expect(defaults.data!.items[0]!.parts.priority).toBe(4);
    expect(defaults.data!.weights).toEqual({ wp: 3, wu: 2.5, wd: 2, ws: 0.75 });

    const flattened = await queue(asOwner, workspaceId, { wp: 0, wu: 0, wd: 0, ws: 0 });
    expect(flattened.data!.items.every((row) => row.parts.score === 0)).toBe(true);
  });

  it('counts recursive downstream work beyond the direct unblocks count', async () => {
    const { asOwner, workspaceId, columns } = await setupNative();
    const a = (await createIssue(asOwner, columns.Todo, { title: 'A' })).data!;
    const b = (await createIssue(asOwner, columns.Todo, { title: 'B' })).data!;
    const c = (await createIssue(asOwner, columns.Todo, { title: 'C' })).data!;
    await asOwner.issues({ issueId: a.id }).links.post({ targetIssueId: b.id, kind: 'blocks' });
    await asOwner.issues({ issueId: b.id }).links.post({ targetIssueId: c.id, kind: 'blocks' });

    const ready = await queue(asOwner, workspaceId);
    expect(ready.data!.items.find((item) => item.issueId === a.id)?.parts.unblocks).toBe(2);
    expect(ready.data!.items.some((item) => item.issueId === b.id)).toBe(false);
    expect(ready.data!.items.some((item) => item.issueId === c.id)).toBe(false);
  });

  it('excludes deferred and pinned beads from the ready queue', async () => {
    const { asOwner, binding } = await setupBindingProject();
    const workspaceId = await ownWorkspaceId(asOwner);
    await pushBeads(asOwner, binding.id, [
      bead({ id: 'bd-open', title: 'Open' }),
      bead({ id: 'bd-deferred', title: 'Deferred', status: 'deferred' }),
      bead({ id: 'bd-pinned', title: 'Pinned', status: 'pinned' }),
    ]);

    const ready = await queue(asOwner, workspaceId);
    expect(ready.data!.items.map((row) => row.beadId)).toEqual(['bd-open']);
  });

  it('lists native unlinked ready issues when the workspace has no bindings', async () => {
    const { asOwner, workspaceId, columns } = await setupNative();
    const created = (await createIssue(asOwner, columns.Todo, { title: 'Native' })).data!;
    const ready = await queue(asOwner, workspaceId);
    expect(ready.data!.items).toHaveLength(1);
    expect(ready.data!.items[0]).toMatchObject({
      issueId: created.id,
      beadId: null,
      claimCommand: null,
    });
  });

  it('flags a stall after 48h and clears it when an agent run lands', async () => {
    const { asOwner, workspaceId, columns, view } = await setupNative();
    const started = (await createIssue(asOwner, columns['In Progress'], { title: 'Aging' })).data!;
    await backdateOpenStatus(started.id, 49);

    const stalled = await asOwner['dev-intel'].workspaces({ workspaceId }).momentum.get();
    expect(stalled.status).toBe(200);
    expect(stalled.data!.projects[0]!.health).toBe('Stalled');

    const agent = (await createAgent(asOwner, 'MKT', { name: 'Runner', username: 'runner', kind: 'external' }))
      .data!.agent;
    await db.insert(agentRun).values({
      agentId: agent.id,
      projectId: view.project.id,
      issueId: started.id,
      prompt: 'nudge',
      threadId: 'stall-test',
      status: 'success',
    });

    const recovered = await asOwner['dev-intel'].workspaces({ workspaceId }).momentum.get();
    expect(recovered.data!.projects[0]!.health).toBe('Active');
  });

  it('ignores pinned beads when measuring cycle time', async () => {
    const { asOwner, binding, view } = await setupBindingProject();
    const workspaceId = await ownWorkspaceId(asOwner);
    const columns = Object.fromEntries(view.columns.map((column) => [column.name, column.id]));
    const native = (await createIssue(asOwner, columns.Todo, { title: 'Native done' })).data!;
    await asOwner.issues({ issueId: native.id }).patch({ columnId: columns['In Progress'] });
    await asOwner.issues({ issueId: native.id }).patch({ columnId: columns.Done });

    const pushed = await pushBeads(asOwner, binding.id, [bead({ id: 'bd-pin', title: 'Pinned done' })]);
    const pinnedId = pushed.data![0]!.issueId;
    await asOwner.issues({ issueId: pinnedId }).patch({ columnId: columns['In Progress'] });
    await asOwner.issues({ issueId: pinnedId }).patch({ columnId: columns.Done });
    await db
      .update(issueStatus)
      .set({ enteredAt: new Date(Date.now() - 100 * 3_600_000) })
      .where(and(eq(issueStatus.issueId, pinnedId), eq(issueStatus.stateType, 'started')));
    await db
      .update(beadsIssueLinks)
      .set({ rawBeadStatus: 'pinned', isExcludedFromFlow: true, isReady: false })
      .where(eq(beadsIssueLinks.issueId, pinnedId));

    const nativeOnly = await asOwner['dev-intel'].workspaces({ workspaceId }).flow.get();
    expect(nativeOnly.status).toBe(200);
    expect(nativeOnly.data!.cycleTime.p90).toBeLessThan(24);
  });

  it('requires a session, hides a foreign workspace, and filters projects', async () => {
    const { asOwner, workspaceId, columns, view } = await setupNative();
    await createIssue(asOwner, columns.Todo, { title: 'Visible' });
    await createProject(asOwner, { key: 'OPS', name: 'Operations' });
    const ops = (await asOwner.projects({ projectKey: 'OPS' }).get()).data!;
    await asOwner.projects({ projectKey: 'OPS' }).issues.post({
      columnId: ops.columns[1]!.id,
      title: 'Ops task',
    });

    expect((await api['dev-intel'].workspaces({ workspaceId })['ready-queue'].get()).status).toBe(401);

    const outsider = authedApi((await signUpTestUser()).cookie);
    expect((await queue(outsider, workspaceId)).status).toBe(403);

    const filtered = await queue(asOwner, workspaceId, { projectIds: String(view.project.id) });
    expect(filtered.data!.items.every((row) => row.projectId === view.project.id)).toBe(true);
    expect(filtered.data!.items.some((row) => row.title === 'Ops task')).toBe(false);
  });

  it('looks up a linked bead and returns empty fields when the issue is unlinked', async () => {
    const { asOwner, binding, view } = await setupBindingProject();
    const pushed = await pushBeads(asOwner, binding.id, [bead({ id: 'bd-badge', title: 'Linked' })]);
    const linkedId = pushed.data![0]!.issueId;
    const linked = await asOwner['dev-intel'].issues({ issueId: linkedId }).bead.get();
    expect(linked.status).toBe(200);
    expect(linked.data).toEqual({ beadId: 'bd-badge', status: 'open', isReady: true });

    const native = (
      await asOwner.projects({ projectKey: 'MKT' }).issues.post({
        columnId: view.columns[1]!.id,
        title: 'Unlinked',
      })
    ).data!;
    const unlinked = await asOwner['dev-intel'].issues({ issueId: native.id }).bead.get();
    expect(unlinked.data).toEqual({ beadId: null, status: null, isReady: false });
  });

  it('returns empty windows instead of errors', async () => {
    const { asOwner, workspaceId } = await setupNative();
    const flow = await asOwner['dev-intel'].workspaces({ workspaceId }).flow.get();
    const agents = await asOwner['dev-intel'].workspaces({ workspaceId }).agents.get();
    const momentum = await asOwner['dev-intel'].workspaces({ workspaceId }).momentum.get();
    expect(flow.status).toBe(200);
    expect(flow.data!.cycleTime).toEqual({ median: 0, p90: 0 });
    expect(agents.status).toBe(200);
    expect(agents.data!.success).toBe(0);
    expect(momentum.status).toBe(200);
    expect(momentum.data!.projects[0]!.sparkline).toHaveLength(14);
  });
});
