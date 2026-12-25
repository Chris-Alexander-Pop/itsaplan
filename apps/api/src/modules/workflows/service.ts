import { db, project, team } from '@repo/db';
import { workflowRuns, workflows } from '@repo/db/dev-intel';
import { and, desc, eq } from 'drizzle-orm';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { evaluateWorkflow, sampleEventForTrigger, type WorkflowEvent } from './engine';

export interface WorkflowDto {
  id: number;
  workspaceId: number;
  projectId: number | null;
  name: string;
  description: string;
  triggerType: string;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunDto {
  id: number;
  workflowId: number;
  workspaceId: number;
  status: string;
  triggerEvent: Record<string, unknown>;
  result: Record<string, unknown>;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}

function mapWorkflow(row: typeof workflows.$inferSelect): WorkflowDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    triggerType: row.triggerType,
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
    actions: Array.isArray(row.actions) ? row.actions : [],
    enabled: row.enabled,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function mapWorkflowRun(row: typeof workflowRuns.$inferSelect): WorkflowRunDto {
  return {
    id: Number(row.id),
    workflowId: row.workflowId,
    workspaceId: row.workspaceId,
    status: row.status,
    triggerEvent: row.triggerEvent ?? {},
    result: row.result ?? {},
    error: row.error,
    startedAt: iso(row.startedAt),
    completedAt: row.completedAt ? iso(row.completedAt) : null,
  };
}

async function assertWorkspaceMember(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You do not have access to this workspace');
  }
}

async function assertProjectInWorkspace(workspaceId: number, projectId: number): Promise<void> {
  const [row] = await db
    .select({ id: project.id })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(and(eq(project.id, projectId), eq(team.workspaceId, workspaceId)));
  if (!row) {
    throw new HttpError(400, 'Project does not belong to this workspace');
  }
}

export async function listWorkflows(workspaceId: number, userId: string): Promise<WorkflowDto[]> {
  await assertWorkspaceMember(workspaceId, userId);
  const rows = await db
    .select()
    .from(workflows)
    .where(eq(workflows.workspaceId, workspaceId))
    .orderBy(desc(workflows.updatedAt), desc(workflows.id));
  return rows.map(mapWorkflow);
}

export async function createWorkflow(
  workspaceId: number,
  userId: string,
  input: {
    projectId?: number | null;
    name: string;
    description?: string;
    triggerType: string;
    conditions?: Array<Record<string, unknown>>;
    actions?: Array<Record<string, unknown>>;
    enabled?: boolean;
  },
): Promise<WorkflowDto> {
  await assertWorkspaceMember(workspaceId, userId);
  if (input.projectId != null) {
    await assertProjectInWorkspace(workspaceId, input.projectId);
  }
  const [row] = await db
    .insert(workflows)
    .values({
      workspaceId,
      projectId: input.projectId ?? null,
      name: input.name.trim(),
      description: input.description ?? '',
      triggerType: input.triggerType,
      conditions: input.conditions ?? [],
      actions: input.actions ?? [],
      enabled: input.enabled ?? true,
      createdBy: userId,
    })
    .returning();
  return mapWorkflow(row);
}

export async function updateWorkflow(
  workspaceId: number,
  workflowId: number,
  userId: string,
  patch: {
    projectId?: number | null;
    name?: string;
    description?: string;
    triggerType?: string;
    conditions?: Array<Record<string, unknown>>;
    actions?: Array<Record<string, unknown>>;
    enabled?: boolean;
  },
): Promise<WorkflowDto> {
  await assertWorkspaceMember(workspaceId, userId);
  if (patch.projectId != null) {
    await assertProjectInWorkspace(workspaceId, patch.projectId);
  }
  const set: Partial<typeof workflows.$inferInsert> = { updatedAt: new Date() };
  if (patch.projectId !== undefined) set.projectId = patch.projectId;
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.triggerType !== undefined) set.triggerType = patch.triggerType;
  if (patch.conditions !== undefined) set.conditions = patch.conditions;
  if (patch.actions !== undefined) set.actions = patch.actions;
  if (patch.enabled !== undefined) set.enabled = patch.enabled;

  const [row] = await db
    .update(workflows)
    .set(set)
    .where(and(eq(workflows.id, workflowId), eq(workflows.workspaceId, workspaceId)))
    .returning();
  if (!row) throw new HttpError(404, 'Workflow not found');
  return mapWorkflow(row);
}

export async function deleteWorkflow(
  workspaceId: number,
  workflowId: number,
  userId: string,
): Promise<void> {
  await assertWorkspaceMember(workspaceId, userId);
  const [deleted] = await db
    .delete(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.workspaceId, workspaceId)))
    .returning({ id: workflows.id });
  if (!deleted) throw new HttpError(404, 'Workflow not found');
}

export async function testWorkflow(
  workspaceId: number,
  workflowId: number,
  userId: string,
  eventInput?: WorkflowEvent,
) {
  await assertWorkspaceMember(workspaceId, userId);
  const [workflow] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.workspaceId, workspaceId)));
  if (!workflow) throw new HttpError(404, 'Workflow not found');

  const event: WorkflowEvent =
    eventInput && typeof eventInput.type === 'string' && eventInput.type.trim()
      ? eventInput
      : sampleEventForTrigger(workflow.triggerType);

  const startedAt = new Date();
  const evaluation = evaluateWorkflow(
    {
      id: workflow.id,
      name: workflow.name,
      triggerType: workflow.triggerType,
      conditions: Array.isArray(workflow.conditions) ? workflow.conditions : [],
      actions: Array.isArray(workflow.actions) ? workflow.actions : [],
      enabled: workflow.enabled,
    },
    event,
  );
  const completedAt = new Date();

  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      workspaceId,
      status: evaluation.matched ? 'matched' : 'skipped',
      triggerEvent: event as Record<string, unknown>,
      result: {
        dryRun: true,
        matched: evaluation.matched,
        skippedReason: evaluation.skippedReason,
        conditionResults: evaluation.conditionResults,
        plannedActions: evaluation.plannedActions,
      },
      error: null,
      startedAt,
      completedAt,
    })
    .returning();

  return {
    evaluation,
    run: mapWorkflowRun(run),
  };
}

export async function listWorkflowRuns(
  workspaceId: number,
  workflowId: number,
  userId: string,
  limit = 50,
): Promise<WorkflowRunDto[]> {
  await assertWorkspaceMember(workspaceId, userId);
  const [workflow] = await db
    .select({ id: workflows.id })
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.workspaceId, workspaceId)));
  if (!workflow) throw new HttpError(404, 'Workflow not found');

  const rows = await db
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.workflowId, workflowId), eq(workflowRuns.workspaceId, workspaceId)))
    .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
    .limit(Math.max(1, Math.min(200, limit)));
  return rows.map(mapWorkflowRun);
}
