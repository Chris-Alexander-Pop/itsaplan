import { db } from '@repo/db';
import { beadsIssueLinks, repoBindings, repoTelemetryEvents } from '@repo/db/dev-intel';
import { and, eq, inArray } from 'drizzle-orm';
import { HttpError } from '#shared/lib';
import { requireBindingAccess } from './shared';

const EVENT_TYPES = new Set([
  'commit',
  'sync_run',
  'bead_claimed',
  'bead_closed',
  'agent_run',
  'memory_synced',
]);

export type TelemetryEventInput = {
  eventType: string;
  externalKey: string;
  occurredAt: string;
  summary?: string | null;
  branch?: string | null;
  filesChanged?: number | null;
  insertions?: number | null;
  deletions?: number | null;
  beadId?: string | null;
  actorKind?: 'human' | 'agent' | 'system';
  actorName?: string | null;
  payload?: Record<string, unknown>;
};

export type TelemetryIngestInput = {
  events: TelemetryEventInput[];
  lastGitCursor?: Record<string, unknown>;
};

function occurredAtOf(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, 'occurredAt must be an ISO timestamp');
  return date;
}

export async function ingestTelemetry(
  bindingId: number,
  userId: string,
  input: TelemetryIngestInput,
) {
  const { binding, project } = await requireBindingAccess(bindingId, userId, 'edit');
  const events = input.events ?? [];
  for (const event of events) {
    if (!EVENT_TYPES.has(event.eventType)) {
      throw new HttpError(400, `Unsupported telemetry event type: ${event.eventType}`);
    }
    if (!event.externalKey.trim()) throw new HttpError(400, 'externalKey is required');
  }

  const beadIds = [...new Set(events.flatMap((event) => (event.beadId ? [event.beadId] : [])))];
  const links =
    beadIds.length === 0
      ? []
      : await db
          .select({ beadId: beadsIssueLinks.beadId, issueId: beadsIssueLinks.issueId })
          .from(beadsIssueLinks)
          .where(
            and(
              eq(beadsIssueLinks.repoBindingId, binding.id),
              inArray(beadsIssueLinks.beadId, beadIds),
            ),
          );
  const issueByBead = new Map(
    links.flatMap((link) => (link.issueId != null ? [[link.beadId, link.issueId] as const] : [])),
  );

  let inserted = 0;
  if (events.length > 0) {
    const rows = await db
      .insert(repoTelemetryEvents)
      .values(
        events.map((event) => ({
          workspaceId: binding.workspaceId,
          repoBindingId: binding.id,
          projectId: project.id,
          issueId: event.beadId ? (issueByBead.get(event.beadId) ?? null) : null,
          beadId: event.beadId ?? null,
          eventType: event.eventType,
          externalKey: event.externalKey,
          occurredAt: occurredAtOf(event.occurredAt),
          actorKind: event.actorKind ?? 'human',
          actorName: event.actorName ?? null,
          branch: event.branch ?? null,
          summary: event.summary ?? null,
          filesChanged: event.filesChanged ?? null,
          insertions: event.insertions ?? null,
          deletions: event.deletions ?? null,
          payload: event.payload ?? {},
        })),
      )
      .onConflictDoNothing()
      .returning({ id: repoTelemetryEvents.id });
    inserted = rows.length;
  }

  const patch: {
    lastCommitScannedAt: Date;
    lastGitCursor?: Record<string, unknown>;
  } = { lastCommitScannedAt: new Date() };
  if (input.lastGitCursor) patch.lastGitCursor = input.lastGitCursor;
  await db.update(repoBindings).set(patch).where(eq(repoBindings.id, binding.id));

  return { inserted, skipped: events.length - inserted };
}
