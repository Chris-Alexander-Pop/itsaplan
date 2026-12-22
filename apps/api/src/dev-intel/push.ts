import { db } from '@repo/db';
import { beadsIssueLinks, repoBindings } from '@repo/db/dev-intel';
import { eq } from 'drizzle-orm';
import { listColumns } from '#modules/columns/service';
import { listIssueTypes } from '#modules/issue-types/service';
import { createIssue, getIssue, setIssueLabels, updateIssue } from '#modules/issues/service';
import { beadsPriorityToPlan, isExcludedFromFlow, resolveColumnId, resolveTypeId } from './mapping';
import { applyParentsAndEdges, recomputeReadyQueue, refreshLinkSnapshots } from './edges';
import { applyMerge } from './merge';
import {
  AUTOMATION,
  asRecord,
  baselineOf,
  beadContentHash,
  ensureLabelIds,
  findIssueByExternalRef,
  requireBindingAccess,
  resolveActor,
  snapshotIssue,
  type PushBead,
} from './shared';
import { syncAgentMemories, type MemoryInput } from './memories';

export async function pushBeads(
  bindingId: number,
  userId: string,
  beads: PushBead[],
  memories?: MemoryInput[],
) {
  const { binding, project } = await requireBindingAccess(bindingId, userId, 'edit');
  const columns = await listColumns(project.id);
  const types = await listIssueTypes(project.id);
  const existingLinks = await db
    .select()
    .from(beadsIssueLinks)
    .where(eq(beadsIssueLinks.repoBindingId, binding.id));
  const linksByBead = new Map(existingLinks.map((link) => [link.beadId, link]));
  const pendingRemote = new Set<number>();
  for (const link of existingLinks) {
    if (link.issueId == null) continue;
    const snap = await snapshotIssue(link.issueId);
    const updatedAfter =
      !link.issueUpdatedAtAtSync ||
      new Date(snap.row.updatedAt).getTime() > link.issueUpdatedAtAtSync.getTime();
    if (updatedAfter || snap.hash !== link.lastPulledHash) pendingRemote.add(link.id);
  }
  const results: { beadId: string; issueId: number; issueKey: string; remoteHash: string }[] = [];
  const mutatedIssueIds = new Set<number>();

  try {
    for (const bead of beads) {
      const contentHash = beadContentHash(bead);
      const column = resolveColumnId({
        status: bead.status,
        closeReason: bead.closeReason ?? null,
        stateMapping: binding.stateMapping,
        columns,
      });
      const type = resolveTypeId({
        beadType: bead.issueType ?? 'task',
        typeMapping: binding.typeMapping,
        types,
      });
      const actor = await resolveActor(project, binding, bead.assignee);
      const labelNames = [...(bead.labels ?? []), ...column.extraLabels, ...type.extraLabels];
      let link = linksByBead.get(bead.id);
      if (link && (link.syncState === 'orphaned' || link.issueId == null)) {
        const [updated] = await db
          .update(beadsIssueLinks)
          .set({
            rawBeadStatus: bead.status,
            rawBeadType: bead.issueType ?? 'task',
            rawBeadPriority: bead.priority,
            rawParentBeadId: bead.parent ?? null,
            rawEdges: bead.edges ?? [],
            rawLabels: bead.labels ?? [],
            lastPushedHash: contentHash,
            lastSyncedAt: new Date(),
            lastSyncDirection: 'push',
          })
          .where(eq(beadsIssueLinks.id, link.id))
          .returning();
        linksByBead.set(bead.id, updated!);
        continue;
      }
      let issueRow =
        (link?.issueId ? await getIssue(link.issueId) : null) ??
        (await findIssueByExternalRef(project.id, bead.externalRef));
      const skipIssueMutation = Boolean(link && contentHash === link.lastPushedHash);

      if (!issueRow) {
        issueRow = await createIssue(
          project,
          {
            title: bead.title,
            description: bead.description ?? '',
            columnId: column.columnId,
            typeId: type.typeId,
            priority: beadsPriorityToPlan(bead.priority),
            assigneeUserId: actor.assigneeUserId ?? null,
            delegateUserId: actor.delegateUserId ?? null,
          },
          userId,
          AUTOMATION,
        );
      } else if (!skipIssueMutation) {
        if (link) {
          const merged = await applyMerge({
            project,
            actorUserId: userId,
            bead,
            current: issueRow,
            link,
            mapped: {
              columnId: column.columnId,
              typeId: type.typeId,
              priority: beadsPriorityToPlan(bead.priority),
              assigneeUserId: actor.assigneeUserId,
              delegateUserId: actor.delegateUserId,
            },
          });
          if (merged.conflict) {
            link = { ...link, syncState: 'conflict', conflictDetails: merged.details };
          }
        } else {
          await updateIssue(
            issueRow.id,
            {
              title: bead.title,
              description: bead.description ?? '',
              columnId: column.columnId,
              typeId: type.typeId,
              priority: beadsPriorityToPlan(bead.priority),
              assigneeUserId: actor.assigneeUserId,
              delegateUserId: actor.delegateUserId,
            },
            userId,
            AUTOMATION,
          );
        }
        issueRow = (await getIssue(issueRow.id))!;
      }

      if (!skipIssueMutation) {
        const wantedLabelIds = [
          ...new Set([...issueRow.labelIds, ...(await ensureLabelIds(project.id, labelNames))]),
        ];
        if (
          wantedLabelIds.length !== issueRow.labelIds.length ||
          wantedLabelIds.some((id) => !issueRow!.labelIds.includes(id))
        ) {
          await setIssueLabels(project.id, issueRow.id, wantedLabelIds, userId);
          issueRow = (await getIssue(issueRow.id))!;
        }
      }

      if (!skipIssueMutation) mutatedIssueIds.add(issueRow.id);

      const snap = await snapshotIssue(issueRow.id);
      const keepPullMarkers = Boolean(skipIssueMutation && link && pendingRemote.has(link.id));
      const rawMetadata = {
        ...asRecord(link?.rawMetadata),
        ...(bead.metadata ?? {}),
        syncBaseline: keepPullMarkers ? (baselineOf(link) ?? snap.baseline) : snap.baseline,
      };
      const values = {
        workspaceId: binding.workspaceId,
        repoBindingId: binding.id,
        projectId: project.id,
        issueId: issueRow.id,
        beadId: bead.id,
        rawBeadStatus: bead.status,
        rawBeadType: bead.issueType ?? 'task',
        rawBeadPriority: bead.priority,
        rawAssignee: actor.rawAssignee,
        rawParentBeadId: bead.parent ?? null,
        rawEdges: bead.edges ?? [],
        rawLabels: bead.labels ?? [],
        rawMetadata,
        isExcludedFromFlow: isExcludedFromFlow(bead.status),
        syncState: link?.syncState === 'conflict' ? 'conflict' : 'synced',
        lastPushedHash: contentHash,
        lastPulledHash: keepPullMarkers ? link!.lastPulledHash : snap.hash,
        beadUpdatedAt: bead.updatedAt ? new Date(bead.updatedAt) : new Date(),
        issueUpdatedAtAtSync: keepPullMarkers
          ? link!.issueUpdatedAtAtSync
          : new Date(issueRow.updatedAt),
        lastSyncedAt: new Date(),
        lastSyncDirection: 'push',
        conflictDetails: link?.syncState === 'conflict' ? link.conflictDetails : null,
      };

      if (link) {
        const [updated] = await db
          .update(beadsIssueLinks)
          .set(values)
          .where(eq(beadsIssueLinks.id, link.id))
          .returning();
        linksByBead.set(bead.id, updated!);
      } else {
        const [created] = await db.insert(beadsIssueLinks).values(values).returning();
        linksByBead.set(bead.id, created!);
      }

      results.push({
        beadId: bead.id,
        issueId: issueRow.id,
        issueKey: issueRow.identifier,
        remoteHash: snap.hash,
      });
    }

    await applyParentsAndEdges(project, userId, linksByBead);
    await recomputeReadyQueue(binding.id);
    await refreshLinkSnapshots(binding.id, pendingRemote, mutatedIssueIds);
    await db
      .update(repoBindings)
      .set({
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastBeadsSyncAt: new Date(),
      })
      .where(eq(repoBindings.id, binding.id));
    if (memories) {
      await syncAgentMemories({ binding, project, userId, memories });
    }
    return results;
  } catch (error) {
    await db
      .update(repoBindings)
      .set({
        lastSyncStatus: 'error',
        lastSyncError: error instanceof Error ? error.message : 'push failed',
      })
      .where(eq(repoBindings.id, binding.id));
    throw error;
  }
}
