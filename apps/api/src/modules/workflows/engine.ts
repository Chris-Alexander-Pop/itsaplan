// Pure rule evaluation engine for workspace/project workflows.
// No database or network side effects — safe to run directly in unit tests and dry-runs.

export const WORKFLOW_TRIGGER_TYPES = [
  'issue.created',
  'issue.updated',
  'issue.status_changed',
  'pr.merged',
  'ci.failed',
] as const;

export type WorkflowTriggerType = (typeof WORKFLOW_TRIGGER_TYPES)[number];

export const WORKFLOW_CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'in',
] as const;

export type WorkflowConditionOperator = (typeof WORKFLOW_CONDITION_OPERATORS)[number];

export const WORKFLOW_ACTION_TYPES = [
  'move_column',
  'set_priority',
  'add_label',
  'delegate_agent',
  'webhook',
] as const;

export type WorkflowActionType = (typeof WORKFLOW_ACTION_TYPES)[number];

export interface WorkflowCondition {
  field: string;
  operator: WorkflowConditionOperator;
  value: unknown;
}

export interface WorkflowAction {
  type: WorkflowActionType;
  config?: Record<string, unknown>;
}

export interface WorkflowDefinition {
  id?: number;
  name: string;
  triggerType: string;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  enabled: boolean;
}

export interface WorkflowEvent {
  type: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ConditionEvaluation {
  field: string;
  operator: string;
  expected: unknown;
  actual: unknown;
  passed: boolean;
}

export interface PlannedAction {
  type: string;
  config: Record<string, unknown>;
  summary: string;
}

export interface WorkflowEvaluationResult {
  workflowId: number | null;
  workflowName: string;
  triggerType: string;
  eventType: string;
  matched: boolean;
  skippedReason: 'disabled' | 'trigger_mismatch' | 'conditions_failed' | null;
  conditionResults: ConditionEvaluation[];
  plannedActions: PlannedAction[];
}

const VALID_OPERATORS = new Set<string>(WORKFLOW_CONDITION_OPERATORS);
const VALID_ACTIONS = new Set<string>(WORKFLOW_ACTION_TYPES);

/**
 * Resolves a dot-delimited field path against an event.
 * Checks top-level event first, then falls back to `event.payload` so both
 * `{ type, priority: 'high' }` and `{ type, payload: { priority: 'high' } }` work.
 */
export function resolveEventField(event: WorkflowEvent, fieldPath: string): unknown {
  const path = fieldPath.trim();
  if (!path) return undefined;

  const direct = readPath(event, path);
  if (direct !== undefined) return direct;

  if (event.payload && typeof event.payload === 'object') {
    return readPath(event.payload, path);
  }
  return undefined;
}

function readPath(source: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = source;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function normalizeScalar(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '';
  return String(value).trim().toLowerCase();
}

function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual == null || expected == null) return actual == null && expected == null;
  if (typeof actual === 'number' || typeof expected === 'number') {
    const aNum = Number(actual);
    const eNum = Number(expected);
    if (!Number.isNaN(aNum) && !Number.isNaN(eNum)) return aNum === eNum;
  }
  if (typeof actual === 'boolean' || typeof expected === 'boolean') {
    return String(actual).toLowerCase() === String(expected).toLowerCase();
  }
  return normalizeScalar(actual) === normalizeScalar(expected);
}

/** Evaluates a single condition against a workflow event. */
export function evaluateCondition(
  rawCondition: Record<string, unknown>,
  event: WorkflowEvent,
): ConditionEvaluation {
  const field = typeof rawCondition.field === 'string' ? rawCondition.field : '';
  const operator = typeof rawCondition.operator === 'string' ? rawCondition.operator : '';
  const expected = rawCondition.value;
  const actual = resolveEventField(event, field);

  if (!field || !VALID_OPERATORS.has(operator)) {
    return { field, operator, expected, actual, passed: false };
  }

  let passed = false;

  switch (operator as WorkflowConditionOperator) {
    case 'equals':
      passed = valuesEqual(actual, expected);
      break;
    case 'not_equals':
      passed = !valuesEqual(actual, expected);
      break;
    case 'contains': {
      if (Array.isArray(actual)) {
        passed = actual.some((item) => valuesEqual(item, expected));
      } else if (typeof actual === 'string' && expected != null) {
        passed = actual.toLowerCase().includes(String(expected).toLowerCase());
      } else if (actual != null && expected != null) {
        passed = String(actual).toLowerCase().includes(String(expected).toLowerCase());
      }
      break;
    }
    case 'in': {
      const list = Array.isArray(expected)
        ? expected
        : typeof expected === 'string'
          ? expected
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      if (Array.isArray(actual)) {
        passed = actual.some((item) => list.some((candidate) => valuesEqual(item, candidate)));
      } else {
        passed = list.some((candidate) => valuesEqual(actual, candidate));
      }
      break;
    }
  }

  return { field, operator, expected, actual, passed };
}

function asConfig(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config)) {
    return raw.config as Record<string, unknown>;
  }
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'type') rest[k] = v;
  }
  return rest;
}

function describeAction(type: string, config: Record<string, unknown>): string {
  switch (type as WorkflowActionType) {
    case 'move_column':
      return `Move issue to column ${String(config.columnName ?? config.columnId ?? 'unknown')}`;
    case 'set_priority':
      return `Set priority to ${String(config.priority ?? 'unknown')}`;
    case 'add_label':
      return `Add label "${String(config.label ?? config.labelName ?? config.labelId ?? 'unknown')}"`;
    case 'delegate_agent':
      return `Delegate to agent ${String(config.agentName ?? config.agentId ?? 'unknown')}`;
    case 'webhook':
      return `POST webhook to ${String(config.url ?? 'unconfigured')}`;
    default:
      return `Execute action ${type}`;
  }
}

/**
 * Pure workflow rule evaluator.
 * Checks enabled flag, trigger match, all conditions (AND), and resolves planned actions.
 */
export function evaluateWorkflow(
  workflow: WorkflowDefinition,
  event: WorkflowEvent,
): WorkflowEvaluationResult {
  const base: WorkflowEvaluationResult = {
    workflowId: workflow.id ?? null,
    workflowName: workflow.name,
    triggerType: workflow.triggerType,
    eventType: event.type,
    matched: false,
    skippedReason: null,
    conditionResults: [],
    plannedActions: [],
  };

  if (!workflow.enabled) {
    return { ...base, skippedReason: 'disabled' };
  }

  if (workflow.triggerType !== event.type) {
    return { ...base, skippedReason: 'trigger_mismatch' };
  }

  const conditions = Array.isArray(workflow.conditions) ? workflow.conditions : [];
  const conditionResults = conditions.map((c) => evaluateCondition(c, event));
  const allPassed = conditionResults.every((r) => r.passed);

  if (!allPassed) {
    return {
      ...base,
      conditionResults,
      skippedReason: 'conditions_failed',
    };
  }

  const actions = Array.isArray(workflow.actions) ? workflow.actions : [];
  const plannedActions: PlannedAction[] = actions
    .filter((a) => typeof a.type === 'string' && VALID_ACTIONS.has(a.type))
    .map((a) => {
      const type = String(a.type);
      const config = asConfig(a);
      return {
        type,
        config,
        summary: describeAction(type, config),
      };
    });

  return {
    ...base,
    matched: true,
    conditionResults,
    plannedActions,
  };
}

/** Returns a realistic default sample event payload for testing a given trigger type. */
export function sampleEventForTrigger(triggerType: string): WorkflowEvent {
  switch (triggerType) {
    case 'issue.created':
      return {
        type: 'issue.created',
        payload: {
          issue: { key: 'DEMO-42', title: 'Checkout button unresponsive on Safari', priority: 'high' },
          priority: 'high',
          labels: ['bug', 'frontend'],
          status: 'backlog',
        },
      };
    case 'issue.updated':
      return {
        type: 'issue.updated',
        payload: {
          issue: { key: 'DEMO-42', title: 'Update billing webhook retry', priority: 'urgent' },
          priority: 'urgent',
          labels: ['backend'],
          changedFields: ['priority'],
        },
      };
    case 'issue.status_changed':
      return {
        type: 'issue.status_changed',
        payload: {
          issue: { key: 'DEMO-42', title: 'Ship onboarding wizard', priority: 'medium' },
          fromStatus: 'in_progress',
          toStatus: 'review',
          status: 'review',
          labels: ['feature'],
        },
      };
    case 'pr.merged':
      return {
        type: 'pr.merged',
        payload: {
          pr: { number: 128, title: 'feat: add caching layer', branch: 'main' },
          branch: 'main',
          repository: 'acme/flightdeck',
        },
      };
    case 'ci.failed':
      return {
        type: 'ci.failed',
        payload: {
          workflowName: 'CI / Test & Build',
          branch: 'main',
          repository: 'acme/flightdeck',
          status: 'failure',
        },
      };
    default:
      return { type: triggerType, payload: {} };
  }
}
