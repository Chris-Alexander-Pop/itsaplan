import { describe, expect, it } from 'bun:test';
import {
  extractSubmissionTitle,
  formatSubmissionMarkdown,
  normalizeFields,
  normalizeSlug,
  validateSubmission,
} from '../../service';

describe('intake forms service helpers', () => {
  it('normalizes slugs to lowercase kebab-case', () => {
    expect(normalizeSlug('Bug Report Form!')).toBe('bug-report-form');
    expect(normalizeSlug('  feature___request  ')).toBe('feature-request');
    expect(normalizeSlug('---')).toBe('');
  });

  it('normalizes fields and deduplicates names', () => {
    const fields = normalizeFields([
      { name: 'title', label: 'Title', type: 'text', required: true, mapTo: 'title' },
      { name: 'title', label: 'Duplicate', type: 'text' },
      { name: 'severity', label: 'Severity', type: 'select', options: ['low', 'high', ''] },
      { name: '', label: 'Ignored', type: 'text' },
    ]);
    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({ name: 'title', required: true, mapTo: 'title' });
    expect(fields[1]).toMatchObject({ name: 'severity', type: 'select', options: ['low', 'high'] });
  });

  describe('validateSubmission', () => {
    const fields = normalizeFields([
      { name: 'title', label: 'Title', type: 'text', required: true, mapTo: 'title' },
      { name: 'email', label: 'Email', type: 'email', required: true },
      { name: 'website', label: 'Website', type: 'url' },
      { name: 'impact', label: 'Impact score', type: 'number' },
      { name: 'severity', label: 'Severity', type: 'select', options: ['low', 'medium', 'high'] },
      { name: 'areas', label: 'Areas', type: 'multiselect', options: ['api', 'web', 'mobile'] },
      { name: 'date', label: 'Occurred on', type: 'date' },
      { name: 'consent', label: 'Confirm repro', type: 'checkbox', required: true },
    ]);

    it('accepts valid values and coerces types', () => {
      const result = validateSubmission(fields, {
        title: '  Login fails on Safari  ',
        email: 'user@example.com',
        website: 'https://example.com/path',
        impact: '42',
        severity: 'high',
        areas: ['api', 'web'],
        date: '2026-12-25',
        consent: true,
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual({});
      expect(result.cleaned).toEqual({
        title: 'Login fails on Safari',
        email: 'user@example.com',
        website: 'https://example.com/path',
        impact: 42,
        severity: 'high',
        areas: ['api', 'web'],
        date: '2026-12-25',
        consent: true,
      });
    });

    it('rejects missing required fields and invalid field values', () => {
      const result = validateSubmission(fields, {
        email: 'not-an-email',
        website: 'javascript:alert(1)',
        impact: 'abc',
        severity: 'extreme',
        areas: ['api', 'desktop'],
        date: '25-12-2026',
        consent: false,
      });
      expect(result.valid).toBe(false);
      expect(result.errors.title).toBeDefined();
      expect(result.errors.email).toBeDefined();
      expect(result.errors.website).toBeDefined();
      expect(result.errors.impact).toBeDefined();
      expect(result.errors.severity).toBeDefined();
      expect(result.errors.areas).toBeDefined();
      expect(result.errors.date).toBeDefined();
      expect(result.errors.consent).toBeDefined();
    });
  });

  it('extracts issue title from mapped field, standard names, or fallback', () => {
    const fields = normalizeFields([
      { name: 'headline', label: 'Headline', type: 'text', mapTo: 'title' },
    ]);
    expect(
      extractSubmissionTitle({ title: 'Support', fields }, { headline: 'Billing invoice missing' }),
    ).toBe('Billing invoice missing');

    const summaryFields = normalizeFields([{ name: 'summary', label: 'Summary', type: 'text' }]);
    expect(
      extractSubmissionTitle({ title: 'Support', fields: summaryFields }, { summary: 'SSO error' }),
    ).toBe('SSO error');

    expect(extractSubmissionTitle({ title: 'Bug Report', fields: [] }, {})).toBe(
      'Bug Report submission',
    );
  });

  it('formats submission values as clean markdown with intake marker', () => {
    const fields = normalizeFields([
      { name: 'title', label: 'Title', type: 'text' },
      { name: 'details', label: 'Details', type: 'textarea' },
      { name: 'areas', label: 'Areas', type: 'multiselect' },
      { name: 'urgent', label: 'Urgent?', type: 'checkbox' },
    ]);
    const md = formatSubmissionMarkdown(
      { title: 'Bug Report', slug: 'bug-report', fields },
      {
        title: 'Crash on save',
        details: 'Steps to reproduce:\n1. Click save',
        areas: ['web', 'api'],
        urgent: true,
      },
      { name: 'Alice', email: 'alice@example.com' },
    );
    expect(md).toContain('**Bug Report** (`bug-report`)');
    expect(md).toContain('Alice (alice@example.com)');
    expect(md).toContain('### Details');
    expect(md).toContain('- **Areas:** web, api');
    expect(md).toContain('- **Urgent?:** Yes');
    expect(md).toContain('<!-- intake-form:bug-report -->');
  });
});
