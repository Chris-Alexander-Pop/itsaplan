import { beforeAll, describe, expect, it } from 'bun:test';
import {
  decryptHeaders,
  encryptHeaders,
  extractTemplateParams,
  interpolateUrlTemplate,
  maskHeaderKeys,
  normalizeSlug,
  truncateBody,
  validateHeadersMap,
  validateInputSchema,
  validateUrlTemplate,
} from '#modules/agents/http-tools/service';

beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY ?? 'test-encryption-key-for-http-tools';
});

describe('extractTemplateParams', () => {
  it('extracts unique placeholders in appearance order', () => {
    expect(
      extractTemplateParams('https://api.example.com/v1/{{org}}/repos/{{ repo }}/issues/{{org}}'),
    ).toEqual(['org', 'repo']);
  });

  it('returns empty array when no placeholders exist', () => {
    expect(extractTemplateParams('https://api.example.com/health')).toEqual([]);
  });
});

describe('validateUrlTemplate', () => {
  it('accepts valid http and https templates', () => {
    expect(validateUrlTemplate('https://api.example.com/{{id}}/status')).toBe(
      'https://api.example.com/{{id}}/status',
    );
    expect(validateUrlTemplate('http://example.com/items?q={{query}}')).toBe(
      'http://example.com/items?q={{query}}',
    );
  });

  it('rejects non-http(s) schemes and malformed URLs', () => {
    expect(() => validateUrlTemplate('file:///etc/passwd')).toThrow();
    expect(() => validateUrlTemplate('ftp://example.com/file')).toThrow();
    expect(() => validateUrlTemplate('not-a-url')).toThrow();
    expect(() => validateUrlTemplate('   ')).toThrow();
  });
});

describe('interpolateUrlTemplate', () => {
  it('encodes path and query parameters safely', () => {
    const resolved = interpolateUrlTemplate(
      'https://api.example.com/users/{{userId}}/search?q={{query}}',
      { userId: 'alice/bob', query: 'hello world & more' },
    );
    expect(resolved).toBe(
      'https://api.example.com/users/alice%2Fbob/search?q=hello%20world%20%26%20more',
    );
  });

  it('throws when required parameters are missing or empty', () => {
    expect(() =>
      interpolateUrlTemplate('https://api.example.com/{{org}}/{{repo}}', { org: 'acme' }),
    ).toThrow(/repo/);
    expect(() =>
      interpolateUrlTemplate('https://api.example.com/{{org}}', { org: '' }),
    ).toThrow(/org/);
  });

  it('handles templates with no parameters', () => {
    expect(interpolateUrlTemplate('https://api.example.com/ping', {})).toBe(
      'https://api.example.com/ping',
    );
  });
});

describe('normalizeSlug', () => {
  it('normalizes tool names into valid slugs', () => {
    expect(normalizeSlug('Create Linear Issue!')).toBe('create-linear-issue');
    expect(normalizeSlug('  sync_users_v2  ')).toBe('sync_users_v2');
  });

  it('rejects empty or punctuation-only slugs', () => {
    expect(() => normalizeSlug('!!!')).toThrow();
  });
});

describe('validateHeadersMap', () => {
  it('trims valid header names and keeps values', () => {
    expect(
      validateHeadersMap({ ' Authorization ': 'Bearer secret', 'X-Custom': '123' }),
    ).toEqual({ Authorization: 'Bearer secret', 'X-Custom': '123' });
  });

  it('rejects invalid header names and CR/LF injection attempts', () => {
    expect(() => validateHeadersMap({ 'Bad Header': 'value' })).toThrow(/Invalid header name/);
    expect(() => validateHeadersMap({ 'X-Test': 'ok\r\nX-Evil: 1' })).toThrow(/newlines/);
  });
});

describe('validateInputSchema', () => {
  it('accepts object schemas and defaults undefined to {}', () => {
    expect(validateInputSchema(undefined)).toEqual({});
    expect(validateInputSchema({ type: 'object', properties: { id: { type: 'string' } } })).toEqual(
      { type: 'object', properties: { id: { type: 'string' } } },
    );
  });

  it('rejects arrays as inputSchema', () => {
    expect(() => validateInputSchema([] as unknown as Record<string, unknown>)).toThrow();
  });
});

describe('header encryption', () => {
  it('encrypts, decrypts, and masks header keys without exposing values', () => {
    const encrypted = encryptHeaders({
      Authorization: 'Bearer super-secret-token',
      'X-API-Key': 'key-123',
    });
    expect(encrypted).toBeTruthy();
    expect(encrypted).not.toContain('super-secret-token');
    expect(maskHeaderKeys(encrypted)).toEqual(['Authorization', 'X-API-Key']);
    expect(decryptHeaders(encrypted)).toEqual({
      Authorization: 'Bearer super-secret-token',
      'X-API-Key': 'key-123',
    });
  });

  it('returns null when encrypting empty or null headers', () => {
    expect(encryptHeaders(null)).toBeNull();
    expect(encryptHeaders({})).toBeNull();
    expect(maskHeaderKeys(null)).toEqual([]);
    expect(decryptHeaders(null)).toEqual({});
  });
});

describe('truncateBody', () => {
  it('leaves short bodies intact and truncates long ones', () => {
    expect(truncateBody('hello', 10)).toEqual({ body: 'hello', truncated: false });
    expect(truncateBody('abcdefghij', 4)).toEqual({ body: 'abcd', truncated: true });
  });
});
