import { db, issueLink, revision, user, aiAgent } from '@repo/db';
import { beadsIssueLinks, repoBindings } from '@repo/db/dev-intel';
import { eq, inArray, or } from 'drizzle-orm';
import { HttpError } from '#shared/lib';
import { getProjectAccess } from '#shared/access';
import { hasPermission } from '#shared/permissions';
import { getProjectById, type ProjectRow } from '#modules/projects/service';
import { createLabel, listLabels } from '#modules/labels/service';
import { listAllMembers } from '#modules/members/service';
import { getIssue, type IssueRow } from '#modules/issues/service';
import {
  localBeadHash,
  parseExternalRef,
  remoteIssueHash,
  type BeadsEdge,
  type SyncBaseline,
} from './mapping';

export const AUTOMATION = { suppressAutomation: true, skipWipLimit: true, skipStatusRuns: true };

export type ActorMapping = Record<string, { kind: 'agent' | 'human'; id: string }>;

export type PushBead = {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: number;
  issueType?: string;
  assignee?: string | null;
  parent?: string | null;
  labels?: string[];
  edges?: BeadsEdge[];
  externalRef?: string | null;
  closeReason?: string | null;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
};

export type BindingRow = typeof repoBindings.$inferSelect;
export type LinkRow = typeof beadsIssueLinks.$inferSelect;

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function baselineOf(link: LinkRow | undefined): SyncBaseline | null {
  const raw = asRecord(link?.rawMetadata).syncBaseline;
  if (!raw || typeof raw !== 'object') return null;
  return raw as SyncBaseline;
}

export async function requireBindingAccess(
  bindingId: number,
  userId: string,
  action: 'read' | 'edit',
) {
  const [binding] = await db.select().from(repoBindings).where(eq(repoBindings.id, bindingId));
  if (!binding) throw new HttpError(404, 'Binding not found');
  const access = await getProjectAccess(binding.projectId, userId);
  if (!access || !hasPermission(access.permissions, 'work_items', action)) {
    throw new HttpError(404, 'Binding not found');
  }
  const project = await getProjectById(binding.projectId);
  if (!project) throw new HttpError(404, 'Project not found');
  return { binding, project };
}

export async function boardRev(projectId: number): Promise<string> {
  const [row] = await db
    .select({ rev: revision.rev })
    .from(revision)
    .where(eq(revision.scope, `board:${projectId}`));
  return row ? String(row.rev) : '0';
}

export async function ensureLabelIds(projectId: number, names: string[]): Promise<number[]> {
  const existing = await listLabels(projectId);
  const ids: number[] = [];
  for (const name of names) {
    const found = existing.find((label) => label.name.toLowerCase() === name.toLowerCase());
    if (found) {
      ids.push(found.id);
      continue;
    }
    const created = await createLabel({ projectId, name });
    existing.push(created);
    ids.push(created.id);
  }
  return ids;
}

export async function resolveActor(
  project: ProjectRow,
  binding: BindingRow,
  assignee: string | null | undefined,
): Promise<{
  assigneeUserId?: string | null;
  delegateUserId?: string | null;
  rawAssignee: string | null;
}> {
  if (!assignee) return { rawAssignee: null };
  const mapped = binding.actorMapping[assignee] ?? binding.actorMapping[assignee.toLowerCase()];
  if (mapped?.kind === 'agent') return { delegateUserId: mapped.id, rawAssignee: assignee };
  if (mapped?.kind === 'human') return { assigneeUserId: mapped.id, rawAssignee: assignee };

  const agents = await db
    .select({
      userId: aiAgent.userId,
      username: aiAgent.username,
      name: user.name,
    })
    .from(aiAgent)
    .innerJoin(user, eq(user.id, aiAgent.userId))
    .where(eq(aiAgent.teamId, project.teamId));
  const agent = agents.find(
    (row) =>
      row.username.toLowerCase() === assignee.toLowerCase() ||
      row.name.toLowerCase() === assignee.toLowerCase(),
  );
  if (agent) return { delegateUserId: agent.userId, rawAssignee: assignee };

  const members = await listAllMembers(project.id);
  const human = members.find(
    (member) =>
      !member.isAgent &&
      (member.username?.toLowerCase() === assignee.toLowerCase() ||
        member.email.toLowerCase() === assignee.toLowerCase() ||
        member.name.toLowerCase() === assignee.toLowerCase()),
  );
  if (human) return { assigneeUserId: human.userId, rawAssignee: assignee };
  return { rawAssignee: assignee };
}

export async function issueLinksFor(issueIds: number[]) {
  if (issueIds.length === 0) return [];
  return db
    .select()
    .from(issueLink)
    .where(
      or(inArray(issueLink.sourceIssueId, issueIds), inArray(issueLink.targetIssueId, issueIds)),
    );
}

export function assertActorMapping(mapping: ActorMapping | undefined) {
  if (!mapping) return;
  for (const [name, value] of Object.entries(mapping)) {
    if (!name.trim()) throw new HttpError(400, 'actor_mapping keys must be non-empty');
    if (value.kind !== 'agent' && value.kind !== 'human') {
      throw new HttpError(400, 'actor_mapping kind must be agent or human');
    }
    if (typeof value.id !== 'string' || value.id.length === 0) {
      throw new HttpError(400, 'actor_mapping ids must be text user ids');
    }
  }
}

export function linkKey(kind: string, a: number, b: number) {
  return `${kind}:${Math.min(a, b)}:${Math.max(a, b)}`;
}

export async function snapshotIssue(issueId: number): Promise<{
  row: IssueRow;
  baseline: SyncBaseline;
  hash: string;
  links: string[];
}> {
  const row = await getIssue(issueId);
  if (!row) throw new HttpError(404, 'Issue not found');
  const links = (await issueLinksFor([issueId])).map(
    (link) => `${link.kind}:${link.sourceIssueId}:${link.targetIssueId}`,
  );
  const baseline: SyncBaseline = {
    title: row.title,
    description: row.description,
    priority: row.priority,
    columnId: row.columnId,
    typeId: row.typeId,
    assigneeUserId: row.assigneeUserId,
    delegateUserId: row.delegateUserId,
    parentId: row.parentId,
    cycleId: row.cycle?.id ?? null,
    initiativeId: row.initiative?.id ?? null,
    labelIds: row.labelIds,
  };
  return { row, baseline, hash: remoteIssueHash({ ...baseline, links }), links };
}

export async function findIssueByExternalRef(
  projectId: number,
  externalRef: string | null | undefined,
): Promise<IssueRow | null> {
  const parsed = parseExternalRef(externalRef);
  if (!parsed) return null;
  const row = await getIssue(parsed.issueId);
  if (!row || row.projectId !== projectId) return null;
  return row;
}

export function beadContentHash(bead: PushBead): string {
  return localBeadHash({
    title: bead.title,
    description: bead.description ?? '',
    status: bead.status,
    priority: bead.priority,
    type: bead.issueType ?? 'task',
    assignee: bead.assignee ?? null,
    parent: bead.parent ?? null,
    labels: bead.labels ?? [],
    edges: bead.edges ?? [],
    closeReason: bead.closeReason ?? null,
  });
}
