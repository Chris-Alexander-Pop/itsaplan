import { db, aiAgent, type DbExecutor } from '@repo/db';
import { eq, inArray } from 'drizzle-orm';

// Model ids the harness and the internal runtime accept. Longer values are cut
// rather than refused, so a pasted id still stores.
export const MODEL_ID_MAX = 200;
// Large enough for a tool catalog such as Oh My Pi, which can list several hundred ids.
const HARNESS_MODEL_LIMIT = 1000;

export function normalizeModelId(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MODEL_ID_MAX);
}

export function normalizeHarnessModels(models: unknown): string[] {
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of models) {
    if (typeof item !== 'string') continue;
    const id = normalizeModelId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= HARNESS_MODEL_LIMIT) break;
  }
  return out;
}

export function harnessModelsOf(value: unknown): string[] {
  return normalizeHarnessModels(value);
}

// The agent's stored default, used when a dispatch does not name a model.
export async function defaultModelForAgent(
  agentId: number,
  executor: DbExecutor = db,
): Promise<string | null> {
  const [row] = await executor
    .select({ model: aiAgent.model })
    .from(aiAgent)
    .where(eq(aiAgent.id, agentId))
    .limit(1);
  return normalizeModelId(row?.model);
}

export async function defaultModelForAgentUser(
  userId: string,
  executor: DbExecutor = db,
): Promise<string | null> {
  const [row] = await executor
    .select({ model: aiAgent.model })
    .from(aiAgent)
    .where(eq(aiAgent.userId, userId))
    .limit(1);
  return normalizeModelId(row?.model);
}

export async function defaultModelsForAgents(
  agentIds: number[],
  executor: DbExecutor = db,
): Promise<Map<number, string | null>> {
  const models = new Map<number, string | null>();
  if (agentIds.length === 0) return models;
  const rows = await executor
    .select({ id: aiAgent.id, model: aiAgent.model })
    .from(aiAgent)
    .where(inArray(aiAgent.id, agentIds));
  for (const row of rows) models.set(row.id, normalizeModelId(row.model));
  return models;
}
