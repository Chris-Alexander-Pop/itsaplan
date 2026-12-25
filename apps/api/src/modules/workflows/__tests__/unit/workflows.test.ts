import { describe, expect, it } from 'bun:test';
import {
  WORKFLOW_ACTION_TYPES,
  WORKFLOW_CONDITION_OPERATORS,
  WORKFLOW_TRIGGER_TYPES,
  evaluateCondition,
  evaluateWorkflow,
  resolveEventField,
  sampleEventForTrigger,
} from '../../engine';

describe('workflow engine', () => {
  it('supports all required trigger types, operators, and action types', () => {
    expect([...WORKFLOW_TRIGGER_TYPES]).toEqual([
      'issue.created',
      'issue.updated',
      'issue.status_changed',
      'pr.merged',
      'ci.failed',
    ]);
    expect([...WORKFLOW_CONDITION_OPERATORS]).toEqual([
      'equals',
      'not_equals',
      'contains',
      'in',
    ]);
    expect([...WORKFLOW_ACTION_TYPES]).toEqual([
      'move_column',
      'set_priority',
      'add_label',
      'delegate_agent',
      'webhook',
    ]);
  });

  it('resolves nested fields from both top-level event and payload', () => {
    const event = {
      type: 'issue.created',
      payload: {
        issue: { key: 'FD-1', priority: 'urgent' },
        labels: ['bug', 'p0'],
      },
    };
    expect(resolveEventField(event, 'type')).toBe('issue.created');
    expect(resolveEventField(event, 'issue.priority')).toBe('urgent');
    expect(resolveEventField(event, 'payload.issue.key')).toBe('FD-1');
    expect(resolveEventField(event, 'labels')).toEqual(['bug', 'p0']);
    expect(resolveEventField(event, 'missing.path')).toBeUndefined();
  });

  describe('evaluateCondition', () => {
    const event = {
      type: 'issue.created',
      payload: {
        title: 'Critical Checkout Timeout',
        priority: 'high',
        retries: 3,
        labels: ['bug', 'payments'],
        isPublic: true,
      },
    };

    it('evaluates equals operator', () => {
      expect(evaluateCondition({ field: 'priority', operator: 'equals', value: 'high' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'priority', operator: 'equals', value: 'HIGH' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'retries', operator: 'equals', value: 3 }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'isPublic', operator: 'equals', value: 'true' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'priority', operator: 'equals', value: 'low' }, event).passed).toBe(false);
    });

    it('evaluates not_equals operator', () => {
      expect(evaluateCondition({ field: 'priority', operator: 'not_equals', value: 'low' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'priority', operator: 'not_equals', value: 'high' }, event).passed).toBe(false);
    });

    it('evaluates contains operator on strings and arrays', () => {
      expect(evaluateCondition({ field: 'title', operator: 'contains', value: 'checkout' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'title', operator: 'contains', value: 'billing' }, event).passed).toBe(false);
      expect(evaluateCondition({ field: 'labels', operator: 'contains', value: 'payments' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'labels', operator: 'contains', value: 'docs' }, event).passed).toBe(false);
    });

    it('evaluates in operator with arrays and comma-separated strings', () => {
      expect(evaluateCondition({ field: 'priority', operator: 'in', value: ['urgent', 'high'] }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'priority', operator: 'in', value: 'urgent, high' }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'priority', operator: 'in', value: ['low', 'medium'] }, event).passed).toBe(false);
      expect(evaluateCondition({ field: 'labels', operator: 'in', value: ['security', 'bug'] }, event).passed).toBe(true);
      expect(evaluateCondition({ field: 'labels', operator: 'in', value: ['security', 'docs'] }, event).passed).toBe(false);
    });
  });

  describe('evaluateWorkflow', () => {
    it('skips disabled workflows', () => {
      const result = evaluateWorkflow(
        {
          id: 1,
          name: 'Disabled rule',
          triggerType: 'issue.created',
          conditions: [],
          actions: [{ type: 'set_priority', config: { priority: 'urgent' } }],
          enabled: false,
        },
        sampleEventForTrigger('issue.created'),
      );
      expect(result.matched).toBe(false);
      expect(result.skippedReason).toBe('disabled');
      expect(result.plannedActions).toHaveLength(0);
    });

    it('skips on trigger mismatch', () => {
      const result = evaluateWorkflow(
        {
          id: 2,
          name: 'CI rule',
          triggerType: 'ci.failed',
          conditions: [],
          actions: [{ type: 'add_label', config: { label: 'ci' } }],
          enabled: true,
        },
        sampleEventForTrigger('pr.merged'),
      );
      expect(result.matched).toBe(false);
      expect(result.skippedReason).toBe('trigger_mismatch');
    });

    it('fails when any AND condition fails', () => {
      const result = evaluateWorkflow(
        {
          id: 3,
          name: 'Triage bugs',
          triggerType: 'issue.created',
          conditions: [
            { field: 'priority', operator: 'equals', value: 'high' },
            { field: 'labels', operator: 'contains', value: 'mobile' },
          ],
          actions: [{ type: 'move_column', config: { columnName: 'Triage' } }],
          enabled: true,
        },
        sampleEventForTrigger('issue.created'),
      );
      expect(result.matched).toBe(false);
      expect(result.skippedReason).toBe('conditions_failed');
      expect(result.conditionResults).toHaveLength(2);
      expect(result.conditionResults[0]?.passed).toBe(true);
      expect(result.conditionResults[1]?.passed).toBe(false);
    });

    it('matches and plans all 5 action types', () => {
      const result = evaluateWorkflow(
        {
          id: 4,
          name: 'Full automation',
          triggerType: 'ci.failed',
          conditions: [
            { field: 'branch', operator: 'in', value: ['main', 'release'] },
            { field: 'workflowName', operator: 'contains', value: 'CI' },
          ],
          actions: [
            { type: 'move_column', config: { columnName: 'Urgent' } },
            { type: 'set_priority', config: { priority: 'urgent' } },
            { type: 'add_label', config: { label: 'ci-failure' } },
            { type: 'delegate_agent', config: { agentName: 'Fixer Bot' } },
            { type: 'webhook', config: { url: 'https://hooks.example.com/ci' } },
          ],
          enabled: true,
        },
        sampleEventForTrigger('ci.failed'),
      );
      expect(result.matched).toBe(true);
      expect(result.skippedReason).toBeNull();
      expect(result.plannedActions).toHaveLength(5);
      expect(result.plannedActions.map((a) => a.type)).toEqual([
        'move_column',
        'set_priority',
        'add_label',
        'delegate_agent',
        'webhook',
      ]);
      expect(result.plannedActions[0]?.summary).toContain('Urgent');
      expect(result.plannedActions[4]?.summary).toContain('https://hooks.example.com/ci');
    });

    it('generates sample events for every trigger type', () => {
      for (const trigger of WORKFLOW_TRIGGER_TYPES) {
        const sample = sampleEventForTrigger(trigger);
        expect(sample.type).toBe(trigger);
        expect(sample.payload).toBeDefined();
      }
    });
  });
});
