import { db } from '@repo/db';
import { repoBindings } from '@repo/db/dev-intel';
import { and, eq } from 'drizzle-orm';
import { HttpError, iso } from '#shared/lib';
import { getProjectAccess } from '#shared/access';
import { hasPermission } from '#shared/permissions';
import { getProjectByRef } from '#modules/projects/service';
import { createIssueType, listIssueTypes } from '#modules/issue-types/service';
import {
  assertActorMapping,
  requireBindingAccess,
  type ActorMapping,
  type BindingRow,
} from './shared';

const SEED_TYPES = ['Task', 'Bug', 'Feature', 'Chore', 'Epic'] as const;

async function seedProjectTypes(projectId: number): Promise<Record<string, number>> {
  const existing = await listIssueTypes(projectId);
  const mapping: Record<string, number> = {};
  for (const name of SEED_TYPES) {
    const found = existing.find((type) => type.name.toLowerCase() === name.toLowerCase());
    const row = found ?? (await createIssueType({ projectId, name }));
    mapping[name.toLowerCase()] = row.id;
  }
  return mapping;
}

function mapBinding(binding: BindingRow, projectKey: string) {
  return {
    id: binding.id,
    workspaceId: binding.workspaceId,
    projectId: binding.projectId,
    projectKey,
    repoKey: binding.repoKey,
    displayName: binding.displayName,
    localPaths: binding.localPaths,
    beadsPrefix: binding.beadsPrefix,
    syncEnabled: binding.syncEnabled,
    syncMode: binding.syncMode,
    stateMapping: binding.stateMapping,
    typeMapping: binding.typeMapping,
    actorMapping: binding.actorMapping,
    lastSyncStatus: binding.lastSyncStatus,
    lastSyncError: binding.lastSyncError,
    lastBeadsSyncAt: binding.lastBeadsSyncAt ? iso(binding.lastBeadsSyncAt) : null,
    lastGitCursor: binding.lastGitCursor ?? {},
    lastCommitScannedAt: binding.lastCommitScannedAt ? iso(binding.lastCommitScannedAt) : null,
  };
}

export async function upsertBinding(
  userId: string,
  input: {
    projectKey: string;
    repoKey: string;
    displayName: string;
    hostname?: string;
    localPath?: string;
    doltRemoteUrl?: string | null;
    beadsPrefix?: string;
    syncMode?: string;
    stateMapping?: Record<string, number>;
    typeMapping?: Record<string, number>;
    actorMapping?: ActorMapping;
    seedTypes?: boolean;
  },
) {
  const project = await getProjectByRef(input.projectKey, userId);
  if (!project) throw new HttpError(404, 'Project not found');
  const access = await getProjectAccess(project.id, userId);
  if (!access || !hasPermission(access.permissions, 'work_items', 'edit')) {
    throw new HttpError(403, 'Forbidden');
  }

  assertActorMapping(input.actorMapping);
  const typeMapping = {
    ...(input.seedTypes === false ? {} : await seedProjectTypes(project.id)),
    ...(input.typeMapping ?? {}),
  };
  const localPaths = input.hostname && input.localPath ? { [input.hostname]: input.localPath } : {};

  const [existing] = await db
    .select()
    .from(repoBindings)
    .where(
      and(
        eq(repoBindings.workspaceId, project.workspaceId),
        eq(repoBindings.repoKey, input.repoKey),
      ),
    );

  if (existing) {
    const [updated] = await db
      .update(repoBindings)
      .set({
        projectId: project.id,
        displayName: input.displayName,
        doltRemoteUrl: input.doltRemoteUrl ?? existing.doltRemoteUrl,
        beadsPrefix: input.beadsPrefix ?? existing.beadsPrefix,
        syncMode: input.syncMode ?? existing.syncMode,
        stateMapping: input.stateMapping ?? existing.stateMapping,
        typeMapping: { ...existing.typeMapping, ...typeMapping },
        actorMapping: input.actorMapping ?? existing.actorMapping,
        localPaths: { ...existing.localPaths, ...localPaths },
      })
      .where(eq(repoBindings.id, existing.id))
      .returning();
    return mapBinding(updated!, project.key);
  }

  const [created] = await db
    .insert(repoBindings)
    .values({
      workspaceId: project.workspaceId,
      projectId: project.id,
      repoKey: input.repoKey,
      displayName: input.displayName,
      doltRemoteUrl: input.doltRemoteUrl ?? null,
      beadsPrefix: input.beadsPrefix ?? 'bd',
      syncMode: input.syncMode ?? 'bidirectional',
      stateMapping: input.stateMapping ?? {},
      typeMapping,
      actorMapping: input.actorMapping ?? {},
      localPaths,
    })
    .returning();
  return mapBinding(created!, project.key);
}

export async function getBinding(bindingId: number, userId: string) {
  const { binding, project } = await requireBindingAccess(bindingId, userId, 'read');
  return mapBinding(binding, project.key);
}
