import { db, issue, user } from '@repo/db';
import { beadsIssueLinks, repoBindings } from '@repo/db/dev-intel';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { listColumns } from '#modules/columns/service';
import { listIssueTypes } from '#modules/issue-types/service';
import { listLabels } from '#modules/labels/service';
import {
  boardRev,
  issueLinksFor,
  requireBindingAccess,
  snapshotIssue,
  type BindingRow,
  type LinkRow,
} from './shared';

async function remoteCreateEnabled(binding: BindingRow): Promise<boolean> {
  if (binding.syncMode !== 'bidirectional' || !binding.syncEnabled) return false;
  const siblings = await db
    .select({ id: repoBindings.id })
    .from(repoBindings)
    .where(and(eq(repoBindings.projectId, binding.projectId), eq(repoBindings.syncEnabled, true)));
  return siblings.length === 1;
}

async function pullIssuePayload(
  issueId: number,
  link: LinkRow | undefined,
  labelsById: Map<number, string>,
  beadByIssue: Map<number, string>,
  columns: { id: number; name: string; stateType: string }[],
  types: { id: number; name: string }[],
) {
  const snap = await snapshotIssue(issueId);
  const column = columns.find((item) => item.id === snap.row.columnId);
  const type = types.find((item) => item.id === snap.row.typeId);
  const links = await issueLinksFor([issueId]);
  const personIds = [snap.row.assigneeUserId, snap.row.delegateUserId].filter(
    (id): id is string => !!id,
  );
  const people =
    personIds.length === 0
      ? []
      : await db
          .select({ id: user.id, name: user.name, username: user.username })
          .from(user)
          .where(inArray(user.id, personIds));
  const nameOf = (id: string | null) => {
    if (!id) return null;
    const person = people.find((row) => row.id === id);
    return person?.username ?? person?.name ?? null;
  };
  return {
    issueId: snap.row.id,
    issueKey: snap.row.identifier,
    beadId: link?.beadId ?? null,
    title: snap.row.title,
    description: snap.row.description,
    priority: snap.row.priority,
    columnId: snap.row.columnId,
    columnName: column?.name ?? '',
    stateType: column?.stateType ?? 'unstarted',
    typeId: snap.row.typeId,
    typeName: type?.name ?? null,
    assigneeUserId: snap.row.assigneeUserId,
    assigneeName: nameOf(snap.row.assigneeUserId),
    delegateUserId: snap.row.delegateUserId,
    delegateName: nameOf(snap.row.delegateUserId),
    parentIssueId: snap.row.parentId,
    parentBeadId: snap.row.parentId ? (beadByIssue.get(snap.row.parentId) ?? null) : null,
    cycleId: snap.row.cycle?.id ?? null,
    initiativeId: snap.row.initiative?.id ?? null,
    labels: snap.row.labelIds.map((id) => labelsById.get(id) ?? '').filter(Boolean),
    links: links.map((row) => {
      const targetIssueId = row.sourceIssueId === issueId ? row.targetIssueId : row.sourceIssueId;
      return {
        kind: row.kind,
        targetIssueId,
        targetBeadId: beadByIssue.get(targetIssueId) ?? null,
      };
    }),
    updatedAt: snap.row.updatedAt,
    remoteHash: snap.hash,
    rawBeadStatus: link?.rawBeadStatus ?? null,
    depthClamped: link?.depthClamped ?? false,
    syncState: link?.syncState ?? 'synced',
  };
}

export async function pullBeads(bindingId: number, userId: string, sinceRev?: string) {
  const { binding, project } = await requireBindingAccess(bindingId, userId, 'read');
  const currentRev = await boardRev(project.id);
  const remoteCreate = await remoteCreateEnabled(binding);
  if (sinceRev && sinceRev === currentRev) {
    return {
      unchanged: true,
      currentRev,
      remoteCreate,
      issues: [],
      unlinked: [],
      orphaned: [],
    };
  }

  const links = await db
    .select()
    .from(beadsIssueLinks)
    .where(eq(beadsIssueLinks.repoBindingId, binding.id));
  const labels = await listLabels(project.id);
  const labelsById = new Map(labels.map((label) => [label.id, label.name]));
  const columns = await listColumns(project.id);
  const types = await listIssueTypes(project.id);
  const beadByIssue = new Map(
    links.filter((link) => link.issueId != null).map((link) => [link.issueId!, link.beadId]),
  );

  const issues = [];
  for (const link of links) {
    if (link.syncState === 'orphaned' || link.issueId == null) continue;
    const snap = await snapshotIssue(link.issueId);
    const updatedAfter =
      !link.issueUpdatedAtAtSync ||
      new Date(snap.row.updatedAt).getTime() > link.issueUpdatedAtAtSync.getTime();
    if (updatedAfter || snap.hash !== link.lastPulledHash) {
      issues.push(
        await pullIssuePayload(link.issueId, link, labelsById, beadByIssue, columns, types),
      );
    }
  }

  const unlinked = [];
  if (remoteCreate) {
    const linkedIds = new Set(
      (
        await db
          .select({ issueId: beadsIssueLinks.issueId })
          .from(beadsIssueLinks)
          .where(eq(beadsIssueLinks.projectId, project.id))
      )
        .map((row) => row.issueId)
        .filter((id): id is number => id != null),
    );
    const projectIssues = await db
      .select({ id: issue.id })
      .from(issue)
      .where(and(eq(issue.projectId, project.id), isNull(issue.archivedAt)));
    for (const row of projectIssues) {
      if (linkedIds.has(row.id)) continue;
      unlinked.push(
        await pullIssuePayload(row.id, undefined, labelsById, beadByIssue, columns, types),
      );
    }
  }

  const orphaned = links
    .filter((link) => link.syncState === 'orphaned' || link.issueId == null)
    .map((link) => ({ beadId: link.beadId, issueId: link.issueId }));

  return {
    unchanged: false,
    currentRev,
    remoteCreate,
    issues,
    unlinked,
    orphaned,
  };
}
