import { describe, expect, test } from 'bun:test';
import {
  escapeCsvCell,
  formatAuditCsv,
  normalizeAuditFilters,
  type AuditLogEntryDto,
} from '../../service';
import {
  buildStarterTemplates,
  normalizeTemplateCategory,
  STARTER_DOCUMENT_TEMPLATES,
  TEMPLATE_CATEGORIES,
} from '../../../documents/templates-service';

describe('normalizeAuditFilters', () => {
  test('returns sensible defaults when called with empty input', () => {
    expect(normalizeAuditFilters({})).toEqual({
      action: null,
      resourceType: null,
      actorKind: null,
      q: null,
      limit: 50,
      offset: 0,
    });
  });

  test('trims string filters and turns blank values into null', () => {
    expect(
      normalizeAuditFilters({
        action: '  git.push  ',
        resourceType: '   ',
        actorKind: 'agent',
        q: '  deploy ',
      }),
    ).toEqual({
      action: 'git.push',
      resourceType: null,
      actorKind: 'agent',
      q: 'deploy',
      limit: 50,
      offset: 0,
    });
  });

  test('ignores unsupported actorKind values', () => {
    expect(normalizeAuditFilters({ actorKind: 'robot' }).actorKind).toBeNull();
    expect(normalizeAuditFilters({ actorKind: 'human' }).actorKind).toBe('human');
    expect(normalizeAuditFilters({ actorKind: 'system' }).actorKind).toBe('system');
  });

  test('clamps limit and offset to safe bounds', () => {
    expect(normalizeAuditFilters({ limit: 500, offset: -10 })).toMatchObject({
      limit: 200,
      offset: 0,
    });
    expect(normalizeAuditFilters({ limit: 0, offset: 25 })).toMatchObject({
      limit: 1,
      offset: 25,
    });
    expect(normalizeAuditFilters({ limit: 'not-a-number', offset: 'oops' })).toMatchObject({
      limit: 50,
      offset: 0,
    });
  });
});

describe('CSV export escaping', () => {
  test('handles plain values, nullish values, quotes, commas, and newlines', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
    expect(escapeCsvCell('simple')).toBe('simple');
    expect(escapeCsvCell('hello, world')).toBe('"hello, world"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell({ branch: 'main', count: 2 })).toBe('"{""branch"":""main"",""count"":2}"');
  });

  test('formats audit log entries with RFC 4180 header and escaped metadata', () => {
    const entries: AuditLogEntryDto[] = [
      {
        id: 42,
        workspaceId: 7,
        actorUserId: 'usr_1',
        actorName: 'Ada, Lovelace',
        actorKind: 'human',
        action: 'budget.updated',
        resourceType: 'agent_budget',
        resourceId: '9',
        summary: 'Raised cap to "$100"',
        metadata: { oldLimit: 50, newLimit: 100 },
        occurredAt: '2026-12-25T00:00:00.000Z',
      },
    ];

    const csv = formatAuditCsv(entries);
    const lines = csv.split('\n');
    expect(lines[0]).toBe(
      'id,occurredAt,actorKind,actorName,actorUserId,action,resourceType,resourceId,summary,metadata',
    );
    expect(lines[1]).toBe(
      '42,2026-12-25T00:00:00.000Z,human,"Ada, Lovelace",usr_1,budget.updated,agent_budget,9,"Raised cap to ""$100""","{""oldLimit"":50,""newLimit"":100}"',
    );
  });
});

describe('document starter templates', () => {
  test('provides one starter template for every supported category', () => {
    const categories = new Set(STARTER_DOCUMENT_TEMPLATES.map((t) => t.category));
    for (const category of TEMPLATE_CATEGORIES) {
      expect(categories.has(category)).toBe(true);
    }
  });

  test('starter templates have unique ids, titles, and non-empty markdown content', () => {
    const ids = new Set(STARTER_DOCUMENT_TEMPLATES.map((t) => t.id));
    const titles = new Set(STARTER_DOCUMENT_TEMPLATES.map((t) => t.title));
    expect(ids.size).toBe(STARTER_DOCUMENT_TEMPLATES.length);
    expect(titles.size).toBe(STARTER_DOCUMENT_TEMPLATES.length);

    for (const tpl of buildStarterTemplates(99, 12)) {
      expect(tpl.workspaceId).toBe(99);
      expect(tpl.projectId).toBe(12);
      expect(tpl.isBuiltIn).toBe(true);
      expect(tpl.id).toBeLessThan(0);
      expect(tpl.content.trim().startsWith('#')).toBe(true);
    }
  });

  test('normalizes unknown template categories to general', () => {
    expect(normalizeTemplateCategory('RFC')).toBe('rfc');
    expect(normalizeTemplateCategory('  postmortem ')).toBe('postmortem');
    expect(normalizeTemplateCategory('unknown')).toBe('general');
    expect(normalizeTemplateCategory(null)).toBe('general');
  });
});
