// Leverage Score math for the Command Center ready queue. The DAG walk and the
// four score parts live here so the metrics queries can stay about loading rows.

export const DEFAULT_WEIGHTS = { wp: 3, wu: 2.5, wd: 2, ws: 0.75 } as const;

export type LeverageWeights = {
  wp: number;
  wu: number;
  wd: number;
  ws: number;
};

export type ScoreParts = {
  priority: number;
  unblocks: number;
  urgency: number;
  staleness: number;
  score: number;
};

const NATIVE_PRIORITY: Record<string, number> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
};

export function nativePriority(priority: string | null | undefined): number {
  if (!priority) return 0;
  return NATIVE_PRIORITY[priority] ?? 0;
}

// Beads stores 0 as the most urgent. The score wants 4 at the top of [0, 4].
export function beadPriority(raw: number): number {
  return Math.max(0, Math.min(4, 4 - raw));
}

export function daysUntil(date: string | null | undefined, today: string): number | null {
  if (!date) return null;
  const start = Date.parse(`${today}T00:00:00Z`);
  const end = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.round((end - start) / 86_400_000);
}

// none / >14d → 0, 8–14d → 1, 2–7d → 2, <=1d or overdue → 3.
export function urgencyFromDays(days: number | null): number {
  if (days == null || days > 14) return 0;
  if (days >= 8) return 1;
  if (days >= 2) return 2;
  return 3;
}

export function soonestDays(dates: Array<string | null | undefined>, today: string): number | null {
  let soonest: number | null = null;
  for (const date of dates) {
    const days = daysUntil(date, today);
    if (days == null) continue;
    if (soonest == null || days < soonest) soonest = days;
  }
  return soonest;
}

export function stalenessFromAge(inActiveCycle: boolean, updatedAt: Date, now: Date): number {
  if (!inActiveCycle) return 0;
  const days = (now.getTime() - updatedAt.getTime()) / 86_400_000;
  if (days <= 2) return 0;
  if (days <= 7) return 1;
  return 2;
}

// Distinct downstream nodes reachable on `blocks` edges. Cycles stop at the
// visited set; the source itself is never counted.
export function downstreamCount(start: number, graph: Map<number, number[]>): number {
  const seen = new Set<number>();
  const stack = [...(graph.get(start) ?? [])];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node === start || seen.has(node)) continue;
    seen.add(node);
    for (const next of graph.get(node) ?? []) stack.push(next);
  }
  return seen.size;
}

export function addEdge(graph: Map<number, number[]>, from: number, to: number): void {
  if (from === to) return;
  const next = graph.get(from);
  if (next) {
    if (!next.includes(to)) next.push(to);
  } else {
    graph.set(from, [to]);
  }
}

export function leverageScore(
  parts: { priority: number; unblocks: number; urgency: number; staleness: number },
  weights: LeverageWeights = DEFAULT_WEIGHTS,
): ScoreParts {
  const score =
    weights.wp * parts.priority +
    weights.wu * Math.log2(1 + parts.unblocks) +
    weights.wd * parts.urgency +
    weights.ws * parts.staleness;
  return { ...parts, score };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

export function hoursBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / 3_600_000);
}
