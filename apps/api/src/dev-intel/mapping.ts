import { createHash } from 'node:crypto';

export const MAX_SUBTASK_DEPTH = 8;

export type BeadsEdge = {
  issueId: string;
  dependsOnId: string;
  type: string;
};

export type SyncBaseline = {
  title: string;
  description: string;
  priority: string | null;
  columnId: number;
  typeId: number | null;
  assigneeUserId: string | null;
  delegateUserId: string | null;
  parentId: number | null;
  cycleId: number | null;
  initiativeId: number | null;
  labelIds: number[];
};

export type ColumnRef = { id: number; name: string; stateType: string };
export type TypeRef = { id: number; name: string; isDefault: boolean };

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
    labels: [...input.labels].map(normalizeLabel).sort(),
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

export function remoteIssueHash(input: SyncBaseline & { links: string[] }): string {
  return hashValue({
    ...input,
    labelIds: [...input.labelIds].sort((a, b) => a - b),
    links: [...input.links].sort(),
  });
}

export function normalizeLabel(name: string): string {
  return name.trim().toLowerCase();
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

export function isCanceledCloseReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return /(^|[^a-z])(cancelled|canceled|wontfix|won't fix|duplicate)([^a-z]|$)/i.test(reason);
}

export function statusLabels(status: string): string[] {
  if (status === 'hooked') return ['beads:hooked'];
  if (status === 'blocked') return ['beads:blocked'];
  if (status === 'deferred') return ['beads:deferred'];
  if (status === 'pinned') return ['beads:pinned'];
  return [];
}

export function isExcludedFromFlow(status: string): boolean {
  return status === 'deferred' || status === 'pinned';
}

export function resolveColumnId(input: {
  status: string;
  closeReason: string | null;
  stateMapping: Record<string, number>;
  columns: ColumnRef[];
}): { columnId: number; extraLabels: string[] } {
  const mapped = input.stateMapping[input.status];
  if (mapped && input.columns.some((column) => column.id === mapped)) {
    return { columnId: mapped, extraLabels: statusLabels(input.status) };
  }

  const byName = input.columns.find(
    (column) => column.name.toLowerCase() === input.status.toLowerCase(),
  );
  if (byName) return { columnId: byName.id, extraLabels: statusLabels(input.status) };

  const byState = (stateType: string) =>
    input.columns.find((column) => column.stateType === stateType) ?? input.columns[0]!;

  if (input.status === 'open') return { columnId: byState('unstarted').id, extraLabels: [] };
  if (input.status === 'in_progress' || input.status === 'hooked') {
    return { columnId: byState('started').id, extraLabels: statusLabels(input.status) };
  }
  if (input.status === 'blocked') {
    const blocked = input.columns.find((column) => column.name.toLowerCase() === 'blocked');
    return {
      columnId: (blocked ?? byState('unstarted')).id,
      extraLabels: blocked ? [] : ['beads:blocked'],
    };
  }
  if (input.status === 'deferred' || input.status === 'pinned') {
    const backlog = input.columns.find((column) => column.stateType === 'backlog');
    return {
      columnId: (backlog ?? byState('unstarted')).id,
      extraLabels: statusLabels(input.status),
    };
  }
  if (input.status === 'closed') {
    return {
      columnId: isCanceledCloseReason(input.closeReason)
        ? byState('canceled').id
        : byState('completed').id,
      extraLabels: [],
    };
  }
  return {
    columnId: byState('unstarted').id,
    extraLabels: [`beads:status:${input.status}`],
  };
}

export function resolveTypeId(input: {
  beadType: string;
  typeMapping: Record<string, number>;
  types: TypeRef[];
}): { typeId: number | null; extraLabels: string[] } {
  const mapped = input.typeMapping[input.beadType];
  if (mapped && input.types.some((type) => type.id === mapped)) {
    return { typeId: mapped, extraLabels: [] };
  }
  const named = input.types.find(
    (type) => type.name.toLowerCase() === input.beadType.toLowerCase(),
  );
  if (named) return { typeId: named.id, extraLabels: [] };
  const fallback = input.types.find((type) => type.isDefault) ?? input.types[0];
  return {
    typeId: fallback?.id ?? null,
    extraLabels: [`beads:type:${input.beadType}`],
  };
}

export function projectEdgeKind(type: string): 'blocks' | 'duplicates' | 'relates' | null {
  if (BLOCKING_EDGE_TYPES.has(type)) return 'blocks';
  if (type === 'duplicates') return 'duplicates';
  if (RELATES_EDGE_TYPES.has(type)) return 'relates';
  if (METADATA_EDGE_TYPES.has(type)) return null;
  return 'relates';
}

export function projectedLink(edge: BeadsEdge): {
  sourceBeadId: string;
  targetBeadId: string;
  kind: 'blocks' | 'duplicates' | 'relates';
} | null {
  const kind = projectEdgeKind(edge.type);
  if (!kind) return null;
  if (kind === 'blocks') {
    return { sourceBeadId: edge.dependsOnId, targetBeadId: edge.issueId, kind };
  }
  return { sourceBeadId: edge.issueId, targetBeadId: edge.dependsOnId, kind };
}

export function beadDepth(beadId: string, parentOf: Map<string, string | null>): number {
  let depth = 1;
  let current = parentOf.get(beadId) ?? null;
  const seen = new Set<string>([beadId]);
  while (current) {
    if (seen.has(current)) break;
    seen.add(current);
    depth += 1;
    current = parentOf.get(current) ?? null;
  }
  return depth;
}

export function ancestorAtDepth(
  beadId: string,
  parentOf: Map<string, string | null>,
  targetDepth: number,
): string | null {
  const chain = [beadId];
  let current = parentOf.get(beadId) ?? null;
  const seen = new Set<string>([beadId]);
  while (current && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  const depth = chain.length;
  if (depth <= targetDepth) return parentOf.get(beadId) ?? null;
  return chain[depth - targetDepth] ?? null;
}

export function epicAncestor(
  beadId: string,
  parentOf: Map<string, string | null>,
  typeOf: Map<string, string>,
): string | null {
  let current = parentOf.get(beadId) ?? null;
  const seen = new Set<string>([beadId]);
  while (current && !seen.has(current)) {
    if ((typeOf.get(current) ?? '') === 'epic') return current;
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  return typeOf.get(beadId) === 'epic' ? beadId : null;
}

export function isClosedStatus(status: string): boolean {
  return status === 'closed';
}

export function isReadyStatus(status: string): boolean {
  return status === 'open' || status === 'in_progress' || status === 'hooked';
}
