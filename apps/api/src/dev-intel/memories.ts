import { createHash } from 'node:crypto';
import { db, projectDocument } from '@repo/db';
import { repoTelemetryEvents } from '@repo/db/dev-intel';
import { and, eq } from 'drizzle-orm';
import { getProjectAccess } from '#shared/access';
import { hasPermission } from '#shared/permissions';
import { HttpError } from '#shared/lib';
import { createDocument, updateDocument } from '#modules/documents/service';
import { projectSpace } from '#modules/documents/space';
import type { ProjectRow } from '#modules/projects/service';
import type { BindingRow } from './shared';

export const AGENT_MEMORY_TITLE = 'Agent Memory (Auto-Synced)';

export type MemoryInput = { key: string; content: string };

export function renderMemoryDocument(memories: MemoryInput[]): string {
  const sorted = [...memories].sort((left, right) => left.key.localeCompare(right.key));
  if (sorted.length === 0) {
    return `# ${AGENT_MEMORY_TITLE}\n\nNo memories yet.\n`;
  }
  const sections = sorted.map((memory) => `## ${memory.key}\n\n${memory.content.trim()}\n`);
  return `# ${AGENT_MEMORY_TITLE}\n\nOne-way mirror of Beads memories.\n\n${sections.join('\n')}`;
}

export function memoryCorpusKey(memories: MemoryInput[]): string {
  const canonical = [...memories]
    .sort((left, right) => left.key.localeCompare(right.key))
    .map((memory) => `${memory.key}\n${memory.content}`)
    .join('\n\n');
  return createHash('sha256').update(canonical).digest('hex');
}

async function canEditDocuments(projectId: number, userId: string): Promise<boolean> {
  const access = await getProjectAccess(projectId, userId);
  return Boolean(access && hasPermission(access.permissions, 'documents', 'edit'));
}

async function findMemoryDocument(projectId: number) {
  const rows = await db
    .select({
      id: projectDocument.id,
      version: projectDocument.version,
      isLocked: projectDocument.isLocked,
      archivedAt: projectDocument.archivedAt,
      content: projectDocument.content,
    })
    .from(projectDocument)
    .where(
      and(eq(projectDocument.projectId, projectId), eq(projectDocument.title, AGENT_MEMORY_TITLE)),
    );
  return {
    active: rows.find((row) => row.archivedAt == null) ?? null,
    archived: rows.some((row) => row.archivedAt != null),
  };
}

export async function syncAgentMemories(opts: {
  binding: BindingRow;
  project: ProjectRow;
  userId: string;
  memories: MemoryInput[];
}): Promise<void> {
  if (!(await canEditDocuments(opts.project.id, opts.userId))) return;

  const content = renderMemoryDocument(opts.memories);
  const found = await findMemoryDocument(opts.project.id);
  const existing = found.active;
  const space = projectSpace(opts.project);

  try {
    if (!existing) {
      if (found.archived) return;
      const access = await getProjectAccess(opts.project.id, opts.userId);
      if (!access || !hasPermission(access.permissions, 'documents', 'create')) return;
      await createDocument({
        space,
        userId: opts.userId,
        title: AGENT_MEMORY_TITLE,
        content,
      });
    } else if (existing.isLocked) {
      return;
    } else if (existing.content !== content) {
      await updateDocument(space, existing.id, opts.userId, {
        version: existing.version,
        content,
      });
    }
  } catch (error) {
    if (error instanceof HttpError && (error.status === 409 || error.status === 403)) return;
    throw error;
  }

  await db
    .insert(repoTelemetryEvents)
    .values({
      workspaceId: opts.binding.workspaceId,
      repoBindingId: opts.binding.id,
      projectId: opts.project.id,
      eventType: 'memory_synced',
      externalKey: memoryCorpusKey(opts.memories),
      occurredAt: new Date(),
      actorKind: 'system',
      summary: `${opts.memories.length} memories`,
      payload: { count: opts.memories.length },
    })
    .onConflictDoNothing();
}
