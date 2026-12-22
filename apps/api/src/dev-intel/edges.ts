import { db } from '@repo/db';
import { beadsIssueLinks } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { HttpError } from '#shared/lib';
import { type ProjectRow } from '#modules/projects/service';
import { getIssue, setIssueLabels, updateIssue } from '#modules/issues/service';
import { addIssueLink, removeIssueLink } from '#modules/issues/links';
import {
  ancestorAtDepth,
  beadDepth,
  epicAncestor,
  isClosedStatus,
  isExcludedFromFlow,
  isReadyStatus,
  projectedLink,
  type BeadsEdge,
} from './mapping';
import {
  AUTOMATION,
  asRecord,
  ensureLabelIds,
  issueLinksFor,
  linkKey,
  snapshotIssue,
  type LinkRow,
} from './shared';

export async function applyParentsAndEdges(
  project: ProjectRow,
  userId: string,
  linksByBead: Map<string, LinkRow>,
) {
  const links = [...linksByBead.values()].filter((link) => link.issueId != null);
  const issueByBead = new Map(links.map((link) => [link.beadId, link.issueId!]));
  const parentOf = new Map(links.map((link) => [link.beadId, link.rawParentBeadId]));
  const typeOf = new Map(links.map((link) => [link.beadId, link.rawBeadType]));
  const desiredClampRelates: { source: number; target: number }[] = [];

  for (const link of links) {
    const depth = beadDepth(link.beadId, parentOf);
    const trueParent = link.rawParentBeadId;
    let parentIssueId: number | null = trueParent ? (issueByBead.get(trueParent) ?? null) : null;
    let depthClamped = false;
    const extraLabels: string[] = [];
    if (trueParent && depth > 8) {
      const ancestor = ancestorAtDepth(link.beadId, parentOf, 7);
      parentIssueId = ancestor ? (issueByBead.get(ancestor) ?? null) : parentIssueId;
      depthClamped = true;
      extraLabels.push('beads:depth-clamped');
    }
    const current = await getIssue(link.issueId!);
    if (current && current.parentId !== parentIssueId) {
      await updateIssue(link.issueId!, { parentId: parentIssueId }, userId, AUTOMATION);
    }
    if (extraLabels.length > 0 && current) {
      const ids = await ensureLabelIds(project.id, extraLabels);
      await setIssueLabels(
        project.id,
        link.issueId!,
        [...new Set([...current.labelIds, ...ids])],
        userId,
      );
    }
    if (depthClamped && trueParent) {
      const trueParentIssue = issueByBead.get(trueParent);
      if (trueParentIssue && trueParentIssue !== link.issueId) {
        desiredClampRelates.push({ source: link.issueId!, target: trueParentIssue });
      }
    }
    await db
      .update(beadsIssueLinks)
      .set({
        beadDepth: depth,
        depthClamped,
        epicBeadId: epicAncestor(link.beadId, parentOf, typeOf),
      })
      .where(eq(beadsIssueLinks.id, link.id));
  }

  const desired = new Map<
    string,
    { source: number; target: number; kind: 'blocks' | 'duplicates' | 'relates' }
  >();
  for (const link of links) {
    for (const edge of (link.rawEdges as BeadsEdge[]) ?? []) {
      const projected = projectedLink(edge);
      if (!projected) continue;
      const source = issueByBead.get(projected.sourceBeadId);
      const target = issueByBead.get(projected.targetBeadId);
      if (!source || !target || source === target) continue;
      desired.set(linkKey(projected.kind, source, target), {
        source,
        target,
        kind: projected.kind,
      });
    }
  }
  for (const item of desiredClampRelates) {
    desired.set(linkKey('relates', item.source, item.target), {
      source: item.source,
      target: item.target,
      kind: 'relates',
    });
  }

  const issueIds = links.map((link) => link.issueId!);
  const existing = await issueLinksFor(issueIds);
  const linkedIssueIds = new Set(issueIds);
  for (const row of existing) {
    if (!linkedIssueIds.has(row.sourceIssueId) || !linkedIssueIds.has(row.targetIssueId)) continue;
    const key = linkKey(row.kind, row.sourceIssueId, row.targetIssueId);
    if (!desired.has(key)) {
      await removeIssueLink(row.sourceIssueId, row.id, userId);
    } else {
      desired.delete(key);
    }
  }
  for (const item of desired.values()) {
    try {
      await addIssueLink(item.source, item.target, item.kind, userId);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 409) throw error;
    }
  }
}

export async function refreshLinkSnapshots(
  bindingId: number,
  pendingRemote: Set<number>,
  mutatedIssueIds: Set<number>,
) {
  const links = await db
    .select()
    .from(beadsIssueLinks)
    .where(eq(beadsIssueLinks.repoBindingId, bindingId));
  for (const link of links) {
    if (link.issueId == null) continue;
    if (pendingRemote.has(link.id) && !mutatedIssueIds.has(link.issueId)) continue;
    const snap = await snapshotIssue(link.issueId);
    await db
      .update(beadsIssueLinks)
      .set({
        lastPulledHash: snap.hash,
        issueUpdatedAtAtSync: new Date(snap.row.updatedAt),
        rawMetadata: { ...asRecord(link.rawMetadata), syncBaseline: snap.baseline },
      })
      .where(eq(beadsIssueLinks.id, link.id));
  }
}

export async function recomputeReadyQueue(bindingId: number) {
  const links = await db
    .select()
    .from(beadsIssueLinks)
    .where(eq(beadsIssueLinks.repoBindingId, bindingId));
  const statusOf = new Map(links.map((link) => [link.beadId, link.rawBeadStatus]));
  const blockers = new Map<string, Set<string>>();
  const unblocks = new Map<string, Set<string>>();
  for (const link of links) {
    blockers.set(link.beadId, new Set());
    unblocks.set(link.beadId, new Set());
  }
  for (const link of links) {
    for (const edge of (link.rawEdges as BeadsEdge[]) ?? []) {
      const projected = projectedLink(edge);
      if (!projected || projected.kind !== 'blocks') continue;
      blockers.get(projected.targetBeadId)?.add(projected.sourceBeadId);
      unblocks.get(projected.sourceBeadId)?.add(projected.targetBeadId);
    }
  }

  for (const link of links) {
    const openBlockers = [...(blockers.get(link.beadId) ?? [])].filter(
      (beadId) => !isClosedStatus(statusOf.get(beadId) ?? 'closed'),
    );
    const excluded = isExcludedFromFlow(link.rawBeadStatus);
    const ready =
      isReadyStatus(link.rawBeadStatus) &&
      openBlockers.length === 0 &&
      !excluded &&
      link.syncState !== 'orphaned';
    await db
      .update(beadsIssueLinks)
      .set({
        blockerCount: openBlockers.length,
        unblocksCount: unblocks.get(link.beadId)?.size ?? 0,
        isReady: ready,
        isExcludedFromFlow: excluded,
      })
      .where(eq(beadsIssueLinks.id, link.id));
  }
}
