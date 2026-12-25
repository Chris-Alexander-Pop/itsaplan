import { db, team } from '@repo/db';
import { httpTools } from '@repo/db/dev-intel';
import { decryptSecret, encryptSecret, type EncryptedSecret } from '@repo/crypto';
import { pinnedFetch, UrlNotAllowedError } from '@repo/net';
import { and, desc, eq } from 'drizzle-orm';
import { HttpError, iso, rethrowDuplicate } from '#shared/lib';

export const HTTP_TOOL_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpToolMethod = (typeof HTTP_TOOL_METHODS)[number];

export const MAX_TIMEOUT_MS = 120_000;
export const MIN_TIMEOUT_MS = 500;
export const MAX_TEST_BODY_CHARS = 16_384;
export const MAX_TEST_RESPONSE_BYTES = 64 * 1024;

const TEMPLATE_PARAM_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface HttpToolRow {
  id: number;
  workspaceId: number;
  teamId: number | null;
  name: string;
  slug: string;
  description: string;
  method: HttpToolMethod;
  urlTemplate: string;
  templateParams: string[];
  headerKeys: string[];
  hasHeaders: boolean;
  inputSchema: Record<string, unknown>;
  timeoutMs: number;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateHttpToolInput {
  teamId?: number | null;
  name: string;
  slug?: string;
  description?: string;
  method?: HttpToolMethod;
  urlTemplate: string;
  headers?: Record<string, string> | null;
  inputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface UpdateHttpToolInput {
  teamId?: number | null;
  name?: string;
  slug?: string;
  description?: string;
  method?: HttpToolMethod;
  urlTemplate?: string;
  headers?: Record<string, string> | null;
  inputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface TestHttpToolInput {
  params?: Record<string, unknown>;
  body?: unknown;
  overrideHeaders?: Record<string, string>;
}

export interface TestHttpToolResult {
  ok: boolean;
  status: number | null;
  statusText: string;
  latencyMs: number;
  url: string;
  method: HttpToolMethod;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  error?: string;
}

export function isHttpToolMethod(value: string): value is HttpToolMethod {
  return (HTTP_TOOL_METHODS as readonly string[]).includes(value);
}

// Generates a URL-safe tool slug from arbitrary input text.
export function normalizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned || !SLUG_RE.test(cleaned)) {
    throw new HttpError(400, 'Slug must contain only lowercase letters, numbers, hyphens, or underscores');
  }
  return cleaned;
}

// Extracts unique `{{param}}` names from a URL template in order of appearance.
export function extractTemplateParams(template: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of template.matchAll(TEMPLATE_PARAM_RE)) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

// Validates that a URL template uses http(s) and produces a syntactically valid URL
// once placeholders are filled with dummy tokens.
export function validateUrlTemplate(template: string): string {
  const trimmed = template.trim();
  if (!trimmed) throw new HttpError(400, 'URL template is required');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new HttpError(400, 'URL template must start with http:// or https://');
  }
  const sample = trimmed.replace(TEMPLATE_PARAM_RE, 'placeholder');
  let parsed: URL;
  try {
    parsed = new URL(sample);
  } catch {
    throw new HttpError(400, 'URL template must form a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, 'URL template must use http:// or https://');
  }
  return trimmed;
}

// Interpolates `{{param}}` placeholders in a URL template with URL-encoded values
// and validates the final URL.
export function interpolateUrlTemplate(
  template: string,
  params: Record<string, unknown> = {},
): string {
  const trimmed = validateUrlTemplate(template);
  const missing: string[] = [];

  const resolved = trimmed.replace(TEMPLATE_PARAM_RE, (_full, key: string) => {
    const value = params[key];
    if (value === undefined || value === null || String(value) === '') {
      missing.push(key);
      return '';
    }
    return encodeURIComponent(String(value));
  });

  if (missing.length > 0) {
    throw new HttpError(400, `Missing required URL parameter(s): ${[...new Set(missing)].join(', ')}`);
  }

  let parsed: URL;
  try {
    parsed = new URL(resolved);
  } catch {
    throw new HttpError(400, 'Interpolated URL is invalid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Interpolated URL must use http:// or https://');
  }

  return parsed.toString();
}

// Validates header names and rejects CR/LF characters to prevent header injection.
export function validateHeadersMap(headers: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (!HEADER_NAME_RE.test(key)) {
      throw new HttpError(400, `Invalid header name: "${key}"`);
    }
    if (typeof rawValue !== 'string') {
      throw new HttpError(400, `Header "${key}" value must be a string`);
    }
    if (/[\r\n]/.test(rawValue)) {
      throw new HttpError(400, `Header "${key}" value must not contain newlines`);
    }
    cleaned[key] = rawValue;
  }
  return cleaned;
}

// Validates an HTTP tool's JSON input schema object.
export function validateInputSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema) return {};
  if (typeof schema !== 'object' || Array.isArray(schema)) {
    throw new HttpError(400, 'inputSchema must be a JSON object');
  }
  return schema;
}

// Encrypts a headers map using @repo/crypto AES-256-GCM.
export function encryptHeaders(headers: Record<string, string> | null | undefined): string | null {
  if (!headers) return null;
  const cleaned = validateHeadersMap(headers);
  if (Object.keys(cleaned).length === 0) return null;
  const encrypted = encryptSecret(JSON.stringify(cleaned));
  return JSON.stringify(encrypted);
}

// Decrypts an encrypted headers payload stored in `http_tools.headers_encrypted`.
export function decryptHeaders(headersEncrypted: string | null): Record<string, string> {
  if (!headersEncrypted) return {};
  let parsed: EncryptedSecret;
  try {
    parsed = JSON.parse(headersEncrypted) as EncryptedSecret;
  } catch {
    throw new HttpError(500, 'Stored tool headers are corrupted');
  }
  if (!parsed?.ciphertext || !parsed?.iv || !parsed?.authTag) {
    throw new HttpError(500, 'Stored tool headers are invalid');
  }
  const plaintext = decryptSecret(parsed);
  const record = JSON.parse(plaintext) as unknown;
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new HttpError(500, 'Stored tool headers must decode to an object');
  }
  return record as Record<string, string>;
}

// Returns only header names (never secret values) for safe API serialization.
export function maskHeaderKeys(headersEncrypted: string | null): string[] {
  if (!headersEncrypted) return [];
  try {
    return Object.keys(decryptHeaders(headersEncrypted));
  } catch {
    return [];
  }
}

export function truncateBody(
  body: string,
  maxChars: number = MAX_TEST_BODY_CHARS,
): { body: string; truncated: boolean } {
  if (body.length <= maxChars) return { body, truncated: false };
  return { body: body.slice(0, maxChars), truncated: true };
}

function toDto(row: typeof httpTools.$inferSelect): HttpToolRow {
  const method: HttpToolMethod = isHttpToolMethod(row.method) ? row.method : 'POST';
  const headerKeys = maskHeaderKeys(row.headersEncrypted);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    teamId: row.teamId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    method,
    urlTemplate: row.urlTemplate,
    templateParams: extractTemplateParams(row.urlTemplate),
    headerKeys,
    hasHeaders: Boolean(row.headersEncrypted),
    inputSchema: row.inputSchema ?? {},
    timeoutMs: row.timeoutMs,
    enabled: row.enabled,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function assertTeamInWorkspace(workspaceId: number, teamId: number | null | undefined): Promise<void> {
  if (teamId == null) return;
  const [found] = await db
    .select({ id: team.id })
    .from(team)
    .where(and(eq(team.id, teamId), eq(team.workspaceId, workspaceId)))
    .limit(1);
  if (!found) throw new HttpError(400, 'Team does not belong to this workspace');
}

export async function listHttpTools(workspaceId: number, teamId?: number): Promise<HttpToolRow[]> {
  const condition =
    teamId != null
      ? and(eq(httpTools.workspaceId, workspaceId), eq(httpTools.teamId, teamId))
      : eq(httpTools.workspaceId, workspaceId);

  const rows = await db
    .select()
    .from(httpTools)
    .where(condition)
    .orderBy(desc(httpTools.createdAt), desc(httpTools.id));

  return rows.map(toDto);
}

export async function getHttpTool(workspaceId: number, toolId: number): Promise<HttpToolRow | null> {
  const [row] = await db
    .select()
    .from(httpTools)
    .where(and(eq(httpTools.id, toolId), eq(httpTools.workspaceId, workspaceId)))
    .limit(1);
  return row ? toDto(row) : null;
}

export async function createHttpTool(
  workspaceId: number,
  createdBy: string | null,
  input: CreateHttpToolInput,
): Promise<HttpToolRow> {
  const name = input.name.trim();
  if (!name) throw new HttpError(400, 'Tool name is required');
  const slug = normalizeSlug(input.slug ?? name);
  const method: HttpToolMethod = input.method ?? 'POST';
  if (!isHttpToolMethod(method)) throw new HttpError(400, 'Unsupported HTTP method');
  const urlTemplate = validateUrlTemplate(input.urlTemplate);
  const inputSchema = validateInputSchema(input.inputSchema);
  const timeoutMs = input.timeoutMs ?? 15_000;
  if (timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new HttpError(400, `Timeout must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms`);
  }

  await assertTeamInWorkspace(workspaceId, input.teamId);
  const headersEncrypted = encryptHeaders(input.headers);

  try {
    const [created] = await db
      .insert(httpTools)
      .values({
        workspaceId,
        teamId: input.teamId ?? null,
        name,
        slug,
        description: input.description?.trim() ?? '',
        method,
        urlTemplate,
        headersEncrypted,
        inputSchema,
        timeoutMs: Math.round(timeoutMs),
        enabled: input.enabled ?? true,
        createdBy,
      })
      .returning();
    return toDto(created!);
  } catch (err) {
    rethrowDuplicate(err, 'HTTP tool');
  }
}

export async function updateHttpTool(
  workspaceId: number,
  toolId: number,
  patch: UpdateHttpToolInput,
): Promise<HttpToolRow | null> {
  const [existing] = await db
    .select()
    .from(httpTools)
    .where(and(eq(httpTools.id, toolId), eq(httpTools.workspaceId, workspaceId)))
    .limit(1);
  if (!existing) return null;

  const updates: Partial<typeof httpTools.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (patch.teamId !== undefined) {
    await assertTeamInWorkspace(workspaceId, patch.teamId);
    updates.teamId = patch.teamId;
  }
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new HttpError(400, 'Tool name cannot be empty');
    updates.name = trimmed;
  }
  if (patch.slug !== undefined) updates.slug = normalizeSlug(patch.slug);
  if (patch.description !== undefined) updates.description = patch.description.trim();
  if (patch.method !== undefined) {
    if (!isHttpToolMethod(patch.method)) throw new HttpError(400, 'Unsupported HTTP method');
    updates.method = patch.method;
  }
  if (patch.urlTemplate !== undefined) updates.urlTemplate = validateUrlTemplate(patch.urlTemplate);
  if (patch.headers !== undefined) updates.headersEncrypted = encryptHeaders(patch.headers);
  if (patch.inputSchema !== undefined) updates.inputSchema = validateInputSchema(patch.inputSchema);
  if (patch.timeoutMs !== undefined) {
    if (patch.timeoutMs < MIN_TIMEOUT_MS || patch.timeoutMs > MAX_TIMEOUT_MS) {
      throw new HttpError(400, `Timeout must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms`);
    }
    updates.timeoutMs = Math.round(patch.timeoutMs);
  }
  if (patch.enabled !== undefined) updates.enabled = patch.enabled;

  try {
    const [updated] = await db
      .update(httpTools)
      .set(updates)
      .where(and(eq(httpTools.id, toolId), eq(httpTools.workspaceId, workspaceId)))
      .returning();
    return updated ? toDto(updated) : null;
  } catch (err) {
    rethrowDuplicate(err, 'HTTP tool');
  }
}

export async function deleteHttpTool(workspaceId: number, toolId: number): Promise<boolean> {
  const deleted = await db
    .delete(httpTools)
    .where(and(eq(httpTools.id, toolId), eq(httpTools.workspaceId, workspaceId)))
    .returning({ id: httpTools.id });
  return deleted.length > 0;
}

// Executes a live SSRF-safe test request against a configured HTTP tool.
export async function testHttpTool(
  workspaceId: number,
  toolId: number,
  input: TestHttpToolInput = {},
): Promise<TestHttpToolResult> {
  const [tool] = await db
    .select()
    .from(httpTools)
    .where(and(eq(httpTools.id, toolId), eq(httpTools.workspaceId, workspaceId)))
    .limit(1);
  if (!tool) throw new HttpError(404, 'HTTP tool not found');

  const method: HttpToolMethod = isHttpToolMethod(tool.method) ? tool.method : 'POST';
  const url = interpolateUrlTemplate(tool.urlTemplate, input.params ?? {});

  const storedHeaders = tool.headersEncrypted ? decryptHeaders(tool.headersEncrypted) : {};
  const extraHeaders = input.overrideHeaders ? validateHeadersMap(input.overrideHeaders) : {};
  const headers: Record<string, string> = { ...storedHeaders, ...extraHeaders };

  const canSendBody = method !== 'GET' && method !== 'DELETE';
  let serializedBody: string | undefined;
  if (canSendBody && input.body !== undefined) {
    serializedBody = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const startedAt = Date.now();
  try {
    const res = await pinnedFetch(url, {
      method,
      headers,
      body: serializedBody,
      timeoutMs: tool.timeoutMs,
      maxBytes: MAX_TEST_RESPONSE_BYTES,
      truncateBody: true,
    });
    const rawBody = await res.text();
    const { body, truncated } = truncateBody(rawBody, MAX_TEST_BODY_CHARS);
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      latencyMs: Date.now() - startedAt,
      url,
      method,
      headers: responseHeaders,
      body,
      truncated,
    };
  } catch (err) {
    if (err instanceof UrlNotAllowedError) {
      throw new HttpError(400, err.message);
    }
    const message = err instanceof Error ? err.message : 'Request failed';
    return {
      ok: false,
      status: null,
      statusText: '',
      latencyMs: Date.now() - startedAt,
      url,
      method,
      headers: {},
      body: '',
      truncated: false,
      error: message,
    };
  }
}
