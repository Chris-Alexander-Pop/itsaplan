import { db } from '@repo/db';
import { agentExecutionDefaults, runExecutionModes } from '@repo/db/dev-intel';
import { eq, inArray } from 'drizzle-orm';

export type ExecutionMode = 'headless' | 'interactive';
export type ExecutionTerminal = 'ghostty' | 'tmux' | 'kitty' | 'custom';

export const EXECUTION_MODES = ['headless', 'interactive'] as const;
export const EXECUTION_TERMINALS = ['ghostty', 'tmux', 'kitty', 'custom'] as const;

export interface AgentExecutionDefault {
  agentId: number;
  executionMode: ExecutionMode;
  harness: string | null;
  terminal: ExecutionTerminal | null;
  updatedAt: string;
}

export interface RunExecutionModeRecord {
  runId: number;
  agentId: number;
  executionMode: ExecutionMode;
  harness: string | null;
  createdAt: string;
}

export interface ResolvedExecutionMode {
  executionMode: ExecutionMode;
  harness: string | null;
  terminal: ExecutionTerminal | null;
  source: 'run' | 'agent' | 'default';
}

export function normalizeExecutionMode(value: string | null | undefined): ExecutionMode {
  return value === 'interactive' ? 'interactive' : 'headless';
}

export function normalizeExecutionTerminal(
  value: string | null | undefined,
): ExecutionTerminal | null {
  if (!value) return null;
  return EXECUTION_TERMINALS.includes(value as ExecutionTerminal)
    ? (value as ExecutionTerminal)
    : null;
}

function normalizeHarness(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export async function getAgentExecutionDefault(
  agentId: number,
): Promise<AgentExecutionDefault | null> {
  const [row] = await db
    .select({
      agentId: agentExecutionDefaults.agentId,
      executionMode: agentExecutionDefaults.executionMode,
      harness: agentExecutionDefaults.harness,
      terminal: agentExecutionDefaults.terminal,
      updatedAt: agentExecutionDefaults.updatedAt,
    })
    .from(agentExecutionDefaults)
    .where(eq(agentExecutionDefaults.agentId, agentId))
    .limit(1);
  if (!row) return null;
  return {
    agentId: row.agentId,
    executionMode: normalizeExecutionMode(row.executionMode),
    harness: normalizeHarness(row.harness),
    terminal: normalizeExecutionTerminal(row.terminal),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function setAgentExecutionDefault(
  agentId: number,
  input: {
    executionMode: ExecutionMode;
    harness?: string | null;
    terminal?: string | null;
  },
): Promise<AgentExecutionDefault> {
  const existing = input.harness === undefined || input.terminal === undefined
    ? await getAgentExecutionDefault(agentId)
    : null;
  const executionMode = normalizeExecutionMode(input.executionMode);
  const harness =
    input.harness === undefined ? (existing?.harness ?? null) : normalizeHarness(input.harness);
  const terminal =
    input.terminal === undefined
      ? (existing?.terminal ?? null)
      : normalizeExecutionTerminal(input.terminal);
  const updatedAt = new Date();
  const [row] = await db
    .insert(agentExecutionDefaults)
    .values({
      agentId,
      executionMode,
      harness,
      terminal,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: agentExecutionDefaults.agentId,
      set: {
        executionMode,
        harness,
        terminal,
        updatedAt,
      },
    })
    .returning({
      agentId: agentExecutionDefaults.agentId,
      executionMode: agentExecutionDefaults.executionMode,
      harness: agentExecutionDefaults.harness,
      terminal: agentExecutionDefaults.terminal,
      updatedAt: agentExecutionDefaults.updatedAt,
    });
  return {
    agentId: row!.agentId,
    executionMode: normalizeExecutionMode(row!.executionMode),
    harness: normalizeHarness(row!.harness),
    terminal: normalizeExecutionTerminal(row!.terminal),
    updatedAt: row!.updatedAt.toISOString(),
  };
}

export async function setRunExecutionMode(
  runId: number,
  agentId: number,
  executionMode: ExecutionMode,
  harness?: string | null,
): Promise<RunExecutionModeRecord> {
  const mode = normalizeExecutionMode(executionMode);
  const normalizedHarness = harness === undefined ? null : normalizeHarness(harness);
  const [row] = await db
    .insert(runExecutionModes)
    .values({
      runId,
      agentId,
      executionMode: mode,
      harness: normalizedHarness,
    })
    .onConflictDoUpdate({
      target: runExecutionModes.runId,
      set: {
        agentId,
        executionMode: mode,
        ...(harness !== undefined ? { harness: normalizedHarness } : {}),
      },
    })
    .returning({
      runId: runExecutionModes.runId,
      agentId: runExecutionModes.agentId,
      executionMode: runExecutionModes.executionMode,
      harness: runExecutionModes.harness,
      createdAt: runExecutionModes.createdAt,
    });
  return {
    runId: row!.runId,
    agentId: row!.agentId,
    executionMode: normalizeExecutionMode(row!.executionMode),
    harness: normalizeHarness(row!.harness),
    createdAt: row!.createdAt.toISOString(),
  };
}

export async function resolveRunExecutionMode(
  runId: number,
  agentId: number,
): Promise<ResolvedExecutionMode> {
  const [override] = await db
    .select({
      executionMode: runExecutionModes.executionMode,
      harness: runExecutionModes.harness,
    })
    .from(runExecutionModes)
    .where(eq(runExecutionModes.runId, runId))
    .limit(1);
  const agentDefault = await getAgentExecutionDefault(agentId);
  if (override) {
    return {
      executionMode: normalizeExecutionMode(override.executionMode),
      harness: normalizeHarness(override.harness) ?? agentDefault?.harness ?? null,
      terminal: agentDefault?.terminal ?? null,
      source: 'run',
    };
  }
  if (agentDefault) {
    return {
      executionMode: agentDefault.executionMode,
      harness: agentDefault.harness,
      terminal: agentDefault.terminal,
      source: 'agent',
    };
  }
  return {
    executionMode: 'headless',
    harness: null,
    terminal: null,
    source: 'default',
  };
}

export async function getRunExecutionModeMap(
  runIds: number[],
): Promise<Map<number, { executionMode: ExecutionMode; harness: string | null }>> {
  const out = new Map<number, { executionMode: ExecutionMode; harness: string | null }>();
  if (runIds.length === 0) return out;
  const rows = await db
    .select({
      runId: runExecutionModes.runId,
      executionMode: runExecutionModes.executionMode,
      harness: runExecutionModes.harness,
    })
    .from(runExecutionModes)
    .where(inArray(runExecutionModes.runId, runIds));
  for (const row of rows) {
    out.set(row.runId, {
      executionMode: normalizeExecutionMode(row.executionMode),
      harness: normalizeHarness(row.harness),
    });
  }
  return out;
}

export async function getAgentExecutionDefaultsMap(
  agentIds: number[],
): Promise<Map<number, AgentExecutionDefault>> {
  const out = new Map<number, AgentExecutionDefault>();
  if (agentIds.length === 0) return out;
  const rows = await db
    .select({
      agentId: agentExecutionDefaults.agentId,
      executionMode: agentExecutionDefaults.executionMode,
      harness: agentExecutionDefaults.harness,
      terminal: agentExecutionDefaults.terminal,
      updatedAt: agentExecutionDefaults.updatedAt,
    })
    .from(agentExecutionDefaults)
    .where(inArray(agentExecutionDefaults.agentId, agentIds));
  for (const row of rows) {
    out.set(row.agentId, {
      agentId: row.agentId,
      executionMode: normalizeExecutionMode(row.executionMode),
      harness: normalizeHarness(row.harness),
      terminal: normalizeExecutionTerminal(row.terminal),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return out;
}
