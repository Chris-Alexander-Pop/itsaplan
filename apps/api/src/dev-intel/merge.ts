import { type ProjectRow } from '#modules/projects/service';
import { updateIssue, type IssueRow } from '#modules/issues/service';
import { createComment } from '#modules/issues/activity';
import { AUTOMATION, baselineOf, type LinkRow, type PushBead } from './shared';

export async function applyMerge(input: {
  project: ProjectRow;
  actorUserId: string;
  bead: PushBead;
  current: IssueRow;
  link: LinkRow;
  mapped: {
    columnId: number;
    typeId: number | null;
    priority: string | null;
    assigneeUserId?: string | null;
    delegateUserId?: string | null;
  };
}): Promise<{ conflict: boolean; details: Record<string, unknown> | null }> {
  const baseline = baselineOf(input.link);
  const remoteChanged =
    !input.link.issueUpdatedAtAtSync ||
    new Date(input.current.updatedAt).getTime() > input.link.issueUpdatedAtAtSync.getTime();
  const patch: Parameters<typeof updateIssue>[1] = {};

  patch.columnId = input.mapped.columnId;
  if (input.mapped.typeId != null) patch.typeId = input.mapped.typeId;
  if (!remoteChanged) {
    patch.priority = input.mapped.priority;
    if (input.mapped.assigneeUserId !== undefined)
      patch.assigneeUserId = input.mapped.assigneeUserId;
    if (input.mapped.delegateUserId !== undefined)
      patch.delegateUserId = input.mapped.delegateUserId;
  } else {
    if (baseline && input.current.priority === baseline.priority) {
      patch.priority = input.mapped.priority;
    }
    if (
      baseline &&
      input.current.assigneeUserId === baseline.assigneeUserId &&
      input.mapped.assigneeUserId !== undefined
    ) {
      patch.assigneeUserId = input.mapped.assigneeUserId;
    }
    if (
      baseline &&
      input.current.delegateUserId === baseline.delegateUserId &&
      input.mapped.delegateUserId !== undefined
    ) {
      patch.delegateUserId = input.mapped.delegateUserId;
    }
  }

  let conflict = false;
  const details: Record<string, unknown> = {};
  const localTitle = input.bead.title;
  const localDescription = input.bead.description ?? '';
  const baseTitle = baseline?.title ?? input.current.title;
  const baseDescription = baseline?.description ?? input.current.description;
  const localTitleChanged = localTitle !== baseTitle;
  const remoteTitleChanged = input.current.title !== baseTitle;
  const localDescriptionChanged = localDescription !== baseDescription;
  const remoteDescriptionChanged = input.current.description !== baseDescription;

  if (localTitleChanged && remoteTitleChanged && localTitle !== input.current.title) {
    conflict = true;
    const beadNewer =
      input.bead.updatedAt &&
      new Date(input.bead.updatedAt).getTime() >= new Date(input.current.updatedAt).getTime();
    details.title = {
      local: localTitle,
      remote: input.current.title,
      kept: beadNewer ? 'local' : 'remote',
    };
    if (beadNewer) {
      patch.title = localTitle;
      await createComment({
        issueId: input.current.id,
        actorUserId: input.actorUserId,
        body: `[Sync Conflict Backup]\n\n${input.current.title}`,
        quiet: true,
      });
    } else {
      await createComment({
        issueId: input.current.id,
        actorUserId: input.actorUserId,
        body: `[Sync Conflict Backup]\n\n${localTitle}`,
        quiet: true,
      });
    }
  } else if (localTitleChanged) {
    patch.title = localTitle;
  }

  if (
    localDescriptionChanged &&
    remoteDescriptionChanged &&
    localDescription !== input.current.description
  ) {
    conflict = true;
    const beadNewer =
      input.bead.updatedAt &&
      new Date(input.bead.updatedAt).getTime() >= new Date(input.current.updatedAt).getTime();
    details.description = {
      local: localDescription,
      remote: input.current.description,
      kept: beadNewer ? 'local' : 'remote',
    };
    if (beadNewer) {
      patch.description = localDescription;
      await createComment({
        issueId: input.current.id,
        actorUserId: input.actorUserId,
        body: `[Sync Conflict Backup]\n\n${input.current.description}`,
        quiet: true,
      });
    } else {
      await createComment({
        issueId: input.current.id,
        actorUserId: input.actorUserId,
        body: `[Sync Conflict Backup]\n\n${localDescription}`,
        quiet: true,
      });
    }
  } else if (localDescriptionChanged) {
    patch.description = localDescription;
  }

  if (Object.keys(patch).length > 0) {
    await updateIssue(input.current.id, patch, input.actorUserId, AUTOMATION);
  }
  return { conflict, details: conflict ? details : null };
}
