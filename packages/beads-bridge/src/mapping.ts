import { createHash } from 'node:crypto';

export type BeadsEdge = {
  issueId: string;
  dependsOnId: string;
  type: string;
};

const PRIORITY_TO_PLAN: Record<number, string | null> = {
  0: 'urgent',
  1: 'high',
  2: 'medium',
  3: 'low',
  4: null,
};

const BLOCKING_EDGE_TYPES = new Set(['blocks', 'conditional-blocks', 'waits-for']);
const RELATES_EDGE_TYPES = new Set([
  'relates-to',
  'related',
  'supersedes',
  'discovered-from',
  'tracks',
  'caused-by',
  'validates',
]);
const METADATA_EDGE_TYPES = new Set(['replies-to', 'until', 'parent-child']);

export function hashValue(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return Object.fromEntries(entries.map(([key, nested]) => [key, sortValue(nested)]));
  }
  return value;
}

export function beadsPriorityToPlan(priority: number): string | null {
  return PRIORITY_TO_PLAN[priority] ?? null;
}

export function planPriorityToBeads(priority: string | null | undefined): number {
  if (priority === 'urgent') return 0;
  if (priority === 'high') return 1;
  if (priority === 'medium') return 2;
  if (priority === 'low') return 3;
  return 4;
}

export function localBeadHash(input: {
  title: string;
  description: string;
  status: string;
  priority: number;
  type: string;
  assignee: string | null;
  parent: string | null;
  labels: string[];
  edges: BeadsEdge[];
  closeReason: string | null;
}): string {
  return hashValue({
    title: input.title,
    description: input.description,
    status: input.status,
    priority: input.priority,
    type: input.type,
    assignee: input.assignee,
    parent: input.parent,
    labels: [...input.labels].map((name) => name.trim().toLowerCase()).sort(),
    edges: [...input.edges]
      .map((edge) => ({
        issueId: edge.issueId,
        dependsOnId: edge.dependsOnId,
        type: edge.type,
      }))
      .sort((a, b) =>
        `${a.issueId}:${a.dependsOnId}:${a.type}`.localeCompare(
          `${b.issueId}:${b.dependsOnId}:${b.type}`,
        ),
      ),
    closeReason: input.closeReason,
  });
}

export function parseExternalRef(
  value: string | null | undefined,
): { key: string; issueId: number } | null {
  if (!value) return null;
  const match = /^flightdeck:([A-Z][A-Z0-9]{0,9}):(\d+)$/.exec(value);
  if (!match) return null;
  return { key: match[1]!, issueId: Number(match[2]) };
}

export function formatExternalRef(key: string, issueId: number): string {
  return `flightdeck:${key}:${issueId}`;
}

export function planStateToBeadsStatus(stateType: string, rawBeadStatus: string | null): string {
  if (rawBeadStatus) {
    if (
      stateType === 'started' &&
      (rawBeadStatus === 'in_progress' || rawBeadStatus === 'hooked')
    ) {
      return rawBeadStatus;
    }
    if (
      (stateType === 'unstarted' || stateType === 'backlog') &&
      (rawBeadStatus === 'open' ||
        rawBeadStatus === 'blocked' ||
        rawBeadStatus === 'deferred' ||
        rawBeadStatus === 'pinned')
    ) {
      return rawBeadStatus;
    }
    if ((stateType === 'completed' || stateType === 'canceled') && rawBeadStatus === 'closed') {
      return rawBeadStatus;
    }
  }
  if (stateType === 'started') return 'in_progress';
  if (stateType === 'completed' || stateType === 'canceled') return 'closed';
  if (stateType === 'backlog') return 'deferred';
  return 'open';
}

export function projectEdgeKind(type: string): 'blocks' | 'duplicates' | 'relates' | null {
  if (BLOCKING_EDGE_TYPES.has(type)) return 'blocks';
  if (type === 'duplicates') return 'duplicates';
  if (RELATES_EDGE_TYPES.has(type)) return 'relates';
  if (METADATA_EDGE_TYPES.has(type)) return null;
  return 'relates';
}

export function isSystemLabel(name: string): boolean {
  return name.trim().toLowerCase().startsWith('beads:');
}

export function remoteMappedHash(input: {
  title: string;
  description: string;
  priority: string | null;
  stateType: string;
  typeName: string | null;
  assigneeName: string | null;
  parentBeadId: string | null;
  labels: string[];
}): string {
  return hashValue({
    title: input.title,
    description: input.description,
    priority: input.priority,
    stateType: input.stateType,
    typeName: input.typeName,
    assigneeName: input.assigneeName,
    parentBeadId: input.parentBeadId,
    labels: [...input.labels].map((name) => name.trim().toLowerCase()).sort(),
  });
}
