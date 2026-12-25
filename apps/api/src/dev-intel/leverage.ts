// Leverage Score math for the Command Center ready queue. The DAG walk, score
// parts, project priority/deadline boosts, and rank explanations live here so
// the metrics queries can stay about loading rows.

export const DEFAULT_WEIGHTS = { wp: 3, wu: 2.5, wd: 2, ws: 0.75, w_proj: 2.0 } as const;

export type LeverageWeights = {
  wp: number;
  wu: number;
  wd: number;
  ws: number;
  w_proj?: number;
};

export type ScoreParts = {
  priority: number;
  unblocks: number;
  urgency: number;
  staleness: number;
  projectBoost?: number;
  score: number;
};

export type LeverageInput = {
  priority: number;
  unblocks: number;
  urgency: number;
  staleness: number;
  projectPriority?: number | null;
  projectDeadlineAt?: string | Date | null;
  now?: Date;
};

export type LeverageExplainInput = {
  priority: number;
  unblocks: number;
  urgency: number;
  staleness: number;
  projectPriority?: number | null;
  projectDeadlineAt?: string | Date | null;
  now?: Date;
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

// Project portfolio priority is 0 (P0 highest) .. 4 (P4 lowest), normalized to [0, 1].
export function projectPriorityBoost(raw: number | null | undefined): number {
  if (raw == null || Number.isNaN(raw)) return 0;
  const clamped = Math.max(0, Math.min(4, raw));
  return (4 - clamped) / 4;
}

export function daysUntil(date: string | null | undefined, today: string): number | null {
  if (!date) return null;
  const start = Date.parse(`${today}T00:00:00Z`);
  const end = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.round((end - start) / 86_400_000);
}

export function deadlineDaysUntil(
  deadline: string | Date | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!deadline) return null;
  const today = now.toISOString().slice(0, 10);
  const start = Date.parse(`${today}T00:00:00Z`);
  const raw =
    deadline instanceof Date
      ? deadline.toISOString().slice(0, 10)
      : deadline.length === 10
        ? deadline
        : new Date(deadline).toISOString().slice(0, 10);
  if (!raw || raw === 'Invalid Date') return null;
  const end = Date.parse(`${raw}T00:00:00Z`);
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
  parts: LeverageInput,
  weights: LeverageWeights = DEFAULT_WEIGHTS,
): ScoreParts {
  const projectBoost =
    parts.projectPriority != null ? projectPriorityBoost(parts.projectPriority) : 0;
  const deadlineDays =
    parts.projectDeadlineAt != null ? deadlineDaysUntil(parts.projectDeadlineAt, parts.now) : null;
  const effectiveUrgency =
    deadlineDays != null ? Math.max(parts.urgency, urgencyFromDays(deadlineDays)) : parts.urgency;
  const wProj = weights.w_proj ?? DEFAULT_WEIGHTS.w_proj;
  const score =
    weights.wp * parts.priority +
    weights.wu * Math.log2(1 + parts.unblocks) +
    weights.wd * effectiveUrgency +
    weights.ws * parts.staleness +
    wProj * projectBoost;

  const base: ScoreParts = {
    priority: parts.priority,
    unblocks: parts.unblocks,
    urgency: effectiveUrgency,
    staleness: parts.staleness,
    score,
  };
  if (parts.projectPriority != null) {
    base.projectBoost = projectBoost;
  }
  return base;
}

export function explainLeverage(input: LeverageExplainInput): string[] {
  const reasons: string[] = [];

  if (input.projectPriority === 0) {
    reasons.push('P0 project');
  } else if (input.projectPriority === 1) {
    reasons.push('P1 project');
  }

  let deadlineDays: number | null = null;
  if (input.projectDeadlineAt != null) {
    deadlineDays = deadlineDaysUntil(input.projectDeadlineAt, input.now);
    if (deadlineDays != null) {
      if (deadlineDays < 0) {
        reasons.push(`Project overdue by ${Math.abs(deadlineDays)}d`);
      } else if (deadlineDays === 0) {
        reasons.push('Project deadline today');
      } else if (deadlineDays <= 14) {
        reasons.push(`Project deadline in ${deadlineDays}d`);
      }
    }
  }

  if (input.priority >= 4) {
    reasons.push('Urgent issue');
  } else if (input.priority === 3) {
    reasons.push('High priority');
  }

  if (input.unblocks === 1) {
    reasons.push('Unblocks 1 task');
  } else if (input.unblocks > 1) {
    reasons.push(`Unblocks ${input.unblocks} tasks`);
  }

  if (input.urgency >= 3 && !(deadlineDays != null && deadlineDays <= 1)) {
    reasons.push('Due soon');
  } else if (input.urgency === 2 && !(deadlineDays != null && deadlineDays <= 7)) {
    reasons.push('Due this week');
  }

  if (input.staleness >= 2) {
    reasons.push('Stale ready');
  } else if (input.staleness === 1) {
    reasons.push('Aging ready');
  }

  return reasons;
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
