import { describe, expect, it } from 'bun:test';
import {
  SYSTEM_DEFAULT_BOARD_VIEW,
  normalizeBoardViewPatch,
  resolveEffectiveBoardDefaults,
  sanitizeStoredBoardViewLayer,
} from '../../board-defaults';

describe('resolveEffectiveBoardDefaults', () => {
  it('returns system defaults when all layers are absent', () => {
    expect(resolveEffectiveBoardDefaults(null, null, null)).toEqual(SYSTEM_DEFAULT_BOARD_VIEW);
    expect(resolveEffectiveBoardDefaults(undefined, undefined, undefined)).toEqual(
      SYSTEM_DEFAULT_BOARD_VIEW,
    );
    expect(resolveEffectiveBoardDefaults({}, {}, {})).toEqual(SYSTEM_DEFAULT_BOARD_VIEW);
  });

  it('does not share mutable arrays or objects with SYSTEM_DEFAULT_BOARD_VIEW', () => {
    const resolved = resolveEffectiveBoardDefaults(null, null, null);
    resolved.visibleFields.push('created');
    resolved.hiddenColumns.push('backlog');
    resolved.defaultFilter.priority = 'urgent';

    expect(SYSTEM_DEFAULT_BOARD_VIEW.visibleFields).toEqual([
      'priority',
      'assignee',
      'labels',
      'dueDate',
    ]);
    expect(SYSTEM_DEFAULT_BOARD_VIEW.hiddenColumns).toEqual([]);
    expect(SYSTEM_DEFAULT_BOARD_VIEW.defaultFilter).toEqual({});
  });

  it('applies full precedence: project > user > workspace > system', () => {
    const workspaceDefault = {
      layout: 'table',
      groupBy: 'priority',
      sortBy: 'priority',
      showEmptyColumns: false,
      hiddenColumns: ['archived'],
      visibleFields: ['id', 'priority', 'assignee'],
      defaultFilter: { status: 'open', team: 'core' },
    };
    const userDefault = {
      layout: 'list',
      sortBy: 'dueDate',
      visibleFields: ['priority', 'dueDate', 'labels'],
      defaultFilter: { assignee: 'me' },
    };
    const projectOverride = {
      layout: 'calendar',
      groupBy: 'none',
      showEmptyColumns: true,
      defaultFilter: { team: null, label: 'release' },
    };

    const resolved = resolveEffectiveBoardDefaults(
      workspaceDefault,
      userDefault,
      projectOverride,
    );

    expect(resolved).toEqual({
      layout: 'calendar',
      groupBy: 'none',
      sortBy: 'dueDate',
      showEmptyColumns: true,
      hiddenColumns: ['archived'],
      visibleFields: ['priority', 'dueDate', 'labels'],
      defaultFilter: {
        status: 'open',
        assignee: 'me',
        label: 'release',
      },
    });
  });

  it('replaces arrays instead of concatenating them across layers', () => {
    const resolved = resolveEffectiveBoardDefaults(
      { visibleFields: ['id', 'status', 'priority'], hiddenColumns: ['c1', 'c2'] },
      { visibleFields: ['labels'] },
      { hiddenColumns: [] },
    );

    expect(resolved.visibleFields).toEqual(['labels']);
    expect(resolved.hiddenColumns).toEqual([]);
  });

  it('safely ignores invalid values inside stored JSONB layers', () => {
    const resolved = resolveEffectiveBoardDefaults(
      {
        layout: 'unknown-layout',
        groupBy: 'invalid',
        sortBy: 123,
        showEmptyColumns: 'nope',
        hiddenColumns: ['done', 42, '  done  ', ''],
        visibleFields: ['priority', 'not_a_real_field', 'cf:7', 'priority'],
        defaultFilter: ['not', 'an', 'object'],
      },
      null,
      null,
    );

    expect(resolved).toEqual({
      layout: 'kanban',
      groupBy: 'state',
      sortBy: 'manual',
      showEmptyColumns: true,
      hiddenColumns: ['done'],
      visibleFields: ['priority', 'cf:7'],
      defaultFilter: {},
    });
  });

  it('supports falsy boolean overrides (showEmptyColumns: false)', () => {
    const resolved = resolveEffectiveBoardDefaults(
      { showEmptyColumns: true },
      { showEmptyColumns: false },
      null,
    );
    expect(resolved.showEmptyColumns).toBe(false);
  });
});

describe('normalizeBoardViewPatch', () => {
  it('accepts valid full patches and normalizes whitespace/duplicates', () => {
    const patch = normalizeBoardViewPatch({
      layout: 'table',
      groupBy: 'cf:42',
      sortBy: 'updated',
      showEmptyColumns: false,
      hiddenColumns: ['  col-a ', 'col-a', 'col-b', ''],
      visibleFields: ['priority', 'dueDate', 'priority', 'cf:12'],
      defaultFilter: { priority: ['high'], assignee: null },
    });

    expect(patch).toEqual({
      layout: 'table',
      groupBy: 'cf:42',
      sortBy: 'updated',
      showEmptyColumns: false,
      hiddenColumns: ['col-a', 'col-b'],
      visibleFields: ['priority', 'dueDate', 'cf:12'],
      defaultFilter: { priority: ['high'], assignee: null },
    });
  });

  it('accepts partial patches with a single field', () => {
    expect(normalizeBoardViewPatch({ layout: 'list' })).toEqual({ layout: 'list' });
    expect(normalizeBoardViewPatch({ showEmptyColumns: false })).toEqual({
      showEmptyColumns: false,
    });
    expect(normalizeBoardViewPatch({})).toEqual({});
  });

  it('rejects non-object payloads', () => {
    expect(() => normalizeBoardViewPatch(null)).toThrow(/JSON object/i);
    expect(() => normalizeBoardViewPatch([])).toThrow(/JSON object/i);
    expect(() => normalizeBoardViewPatch('kanban')).toThrow(/JSON object/i);
  });

  it('rejects invalid enum and primitive values', () => {
    expect(() => normalizeBoardViewPatch({ layout: 'gantt' })).toThrow(/layout/i);
    expect(() => normalizeBoardViewPatch({ groupBy: 'nonexistent' })).toThrow(/groupBy/i);
    expect(() => normalizeBoardViewPatch({ sortBy: 'random' })).toThrow(/sortBy/i);
    expect(() => normalizeBoardViewPatch({ showEmptyColumns: 'true' })).toThrow(
      /showEmptyColumns/i,
    );
    expect(() => normalizeBoardViewPatch({ hiddenColumns: 'backlog' })).toThrow(/hiddenColumns/i);
    expect(() => normalizeBoardViewPatch({ hiddenColumns: ['ok', 9] })).toThrow(/hiddenColumns/i);
    expect(() => normalizeBoardViewPatch({ visibleFields: ['bogus'] })).toThrow(/visibleFields/i);
    expect(() => normalizeBoardViewPatch({ defaultFilter: ['a'] })).toThrow(/defaultFilter/i);
  });
});

describe('sanitizeStoredBoardViewLayer', () => {
  it('returns null for empty or non-object blobs', () => {
    expect(sanitizeStoredBoardViewLayer(null)).toBeNull();
    expect(sanitizeStoredBoardViewLayer({})).toBeNull();
    expect(sanitizeStoredBoardViewLayer('bad')).toBeNull();
    expect(sanitizeStoredBoardViewLayer({ layout: 'invalid' })).toBeNull();
  });

  it('keeps recognized fields and drops unknown ones', () => {
    expect(
      sanitizeStoredBoardViewLayer({
        layout: 'kanban',
        unknownKey: true,
        groupBy: 'status',
      }),
    ).toEqual({
      layout: 'kanban',
      groupBy: 'status',
    });
  });
});
