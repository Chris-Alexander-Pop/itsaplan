import { db, integrationCredential } from '@repo/db';
import { multigitSnapshots, remoteGitCommands, repoBindings } from '@repo/db/dev-intel';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { getProviderConfig } from '@mastra/core/llm';
import { getProjectAccess, readableProjectIds } from '#shared/access';
import { hasPermission } from '#shared/permissions';
import { HttpError, iso } from '#shared/lib';
import { recordAuditEvent } from '#modules/audit-log/service';
import { AI_PROVIDERS } from '#modules/agents/integrations/llm-providers';
import { getCredentialSecret } from '#modules/agents/integrations/service';

export const REMOTE_GIT_ACTIONS = [
  'diff_preview',
  'commit',
  'push',
  'pull',
  'sync_upstream',
] as const;

export type RemoteGitAction = (typeof REMOTE_GIT_ACTIONS)[number];
export type RemoteGitCommandStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'rejected';

export const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release']);
export const MAX_COMMIT_MESSAGE_LENGTH = 4000;
export const MAX_OUTPUT_CHARS = 64 * 1024;

const ALLOWED_ACTION_SET = new Set<string>(REMOTE_GIT_ACTIONS);
const AI_PROVIDER_KEYS = new Set(AI_PROVIDERS.map((p) => p.key));
const LLM_TIMEOUT_MS = 8_000;

export type RemoteGitCommandDto = {
  id: number;
  workspaceId: number;
  repoBindingId: number;
  projectId: number;
  machineId: string;
  requestedByUserId: string;
  action: string;
  payload: Record<string, unknown>;
  status: string;
  stdout: string | null;
  stderr: string | null;
  exitCode: number | null;
  createdAt: string;
  completedAt: string | null;
};

export type CommitDraftResult = {
  message: string;
  subject: string;
  body: string;
  filesChanged: number;
  mode: 'deterministic' | 'llm';
};

type ValidationResult =
  | { ok: true; action: RemoteGitAction; payload: Record<string, unknown> }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeBranchName(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch;
}

function validateSafePath(raw: unknown): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Each path must be a string' };
  const value = raw.trim();
  if (!value) return { ok: false, error: 'Paths must not be empty' };
  if (/[\0\r\n]/.test(value)) {
    return { ok: false, error: `Invalid control character in path "${value}"` };
  }
  if (value.startsWith('-')) {
    return { ok: false, error: `Path "${value}" must not start with "-"` };
  }
  if (value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:/.test(value)) {
    return { ok: false, error: `Absolute path "${value}" is not allowed` };
  }
  if (value.split(/[\\/]/).includes('..')) {
    return { ok: false, error: `Path traversal ("..") is not allowed in "${value}"` };
  }
  return { ok: true, path: value };
}

function validatePathsArray(
  raw: unknown,
): { ok: true; paths: string[] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, paths: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: 'paths must be an array of strings' };
  const paths: string[] = [];
  for (const item of raw) {
    const check = validateSafePath(item);
    if (!check.ok) return check;
    paths.push(check.path);
  }
  return { ok: true, paths };
}

function validateSafeRefToken(
  raw: unknown,
  label: 'remote' | 'branch',
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
  if (typeof raw !== 'string') return { ok: false, error: `${label} must be a string` };
  if (raw.startsWith('-')) return { ok: false, error: `${label} must not start with "-"` };
  if (raw.startsWith('+')) {
    return { ok: false, error: `${label} must not start with "+" (force refspecs are forbidden)` };
  }
  if (/\s/.test(raw)) return { ok: false, error: `${label} must not contain whitespace` };
  if (/[\0\r\n:~^?*[\]\\]/.test(raw) || raw.includes('..') || raw.includes('@{')) {
    return { ok: false, error: `${label} contains forbidden characters` };
  }
  if (raw.endsWith('.') || raw.endsWith('.lock') || raw.endsWith('/') || raw.startsWith('/')) {
    return { ok: false, error: `${label} is not a valid git ref name` };
  }
  if (label === 'remote' && raw.includes('/')) {
    return { ok: false, error: 'remote name must not contain "/"' };
  }
  return { ok: true, value: raw };
}

function hasForbiddenForceFlag(payload: Record<string, unknown>): boolean {
  return (
    payload.force === true ||
    payload.forceWithLease === true ||
    payload['force-with-lease'] === true ||
    payload['--force'] === true ||
    payload.f === true
  );
}

/** Validates remote Git action type and payload before queueing or executing. */
export function validateRemoteGitAction(action: unknown, payload?: unknown): ValidationResult {
  if (typeof action !== 'string' || !ALLOWED_ACTION_SET.has(action)) {
    return {
      ok: false,
      error: `Action "${String(action)}" is not allowed. Allowed actions: ${REMOTE_GIT_ACTIONS.join(', ')}`,
    };
  }

  let data: Record<string, unknown> = {};
  if (payload !== undefined && payload !== null) {
    if (!isPlainObject(payload)) return { ok: false, error: 'payload must be an object' };
    data = payload;
  }

  if (data.args !== undefined || data.flags !== undefined || data.command !== undefined) {
    return { ok: false, error: 'Arbitrary git args, flags, and command overrides are not allowed' };
  }

  switch (action as RemoteGitAction) {
    case 'diff_preview': {
      const pathsCheck = validatePathsArray(data.paths);
      if (!pathsCheck.ok) return pathsCheck;
      return {
        ok: true,
        action: 'diff_preview',
        payload: pathsCheck.paths && pathsCheck.paths.length > 0 ? { paths: pathsCheck.paths } : {},
      };
    }

    case 'commit': {
      if (typeof data.message !== 'string') {
        return { ok: false, error: 'Commit message is required' };
      }
      const message = data.message.trim();
      if (!message) return { ok: false, error: 'Commit message must not be empty' };
      if (message.length > MAX_COMMIT_MESSAGE_LENGTH) {
        return {
          ok: false,
          error: `Commit message must be at most ${MAX_COMMIT_MESSAGE_LENGTH} characters`,
        };
      }
      if (data.stageAll !== undefined && typeof data.stageAll !== 'boolean') {
        return { ok: false, error: 'stageAll must be a boolean' };
      }
      const pathsCheck = validatePathsArray(data.paths);
      if (!pathsCheck.ok) return pathsCheck;
      const hasPaths = Boolean(pathsCheck.paths && pathsCheck.paths.length > 0);
      const stageAll = data.stageAll ?? !hasPaths;
      return {
        ok: true,
        action: 'commit',
        payload: {
          message,
          stageAll,
          ...(hasPaths ? { paths: pathsCheck.paths } : {}),
        },
      };
    }

    case 'push': {
      const remoteCheck = validateSafeRefToken(data.remote, 'remote');
      if (!remoteCheck.ok) return remoteCheck;
      const branchCheck = validateSafeRefToken(data.branch, 'branch');
      if (!branchCheck.ok) return branchCheck;

      if (hasForbiddenForceFlag(data)) {
        const normalized = branchCheck.value ? normalizeBranchName(branchCheck.value) : null;
        if (normalized && PROTECTED_BRANCHES.has(normalized)) {
          return {
            ok: false,
            error: `Force push is strictly forbidden on protected branch "${normalized}"`,
          };
        }
        return {
          ok: false,
          error: 'Force push flags (--force, -f, --force-with-lease) are not allowed',
        };
      }

      return {
        ok: true,
        action: 'push',
        payload: {
          ...(remoteCheck.value ? { remote: remoteCheck.value } : {}),
          ...(branchCheck.value ? { branch: branchCheck.value } : {}),
        },
      };
    }

    case 'pull': {
      const remoteCheck = validateSafeRefToken(data.remote, 'remote');
      if (!remoteCheck.ok) return remoteCheck;
      const branchCheck = validateSafeRefToken(data.branch, 'branch');
      if (!branchCheck.ok) return branchCheck;
      if (hasForbiddenForceFlag(data)) {
        return { ok: false, error: 'Force flags are not allowed for pull' };
      }
      return {
        ok: true,
        action: 'pull',
        payload: {
          ...(remoteCheck.value ? { remote: remoteCheck.value } : {}),
          ...(branchCheck.value ? { branch: branchCheck.value } : {}),
        },
      };
    }

    case 'sync_upstream':
      return { ok: true, action: 'sync_upstream', payload: {} };
  }
}

function isTestFile(path: string): boolean {
  return /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function isDocFile(path: string): boolean {
  return /\.md$|^docs\/|\/docs\/|README/i.test(path);
}

function isCiFile(path: string): boolean {
  return /^\.github\/workflows\/|\.gitlab-ci\.ya?ml$|^\.circleci\//.test(path);
}

function isConfigFile(path: string): boolean {
  return (
    /(^|\/)(package\.json|bun\.lock|pnpm-lock\.yaml|package-lock\.json|tsconfig[^/]*\.json|eslint\.config\.[^/]+|\.gitignore)$/.test(
      path,
    ) || /\.(toml|ya?ml|ini)$/.test(path)
  );
}

function inferScope(files: string[]): string | null {
  if (files.length === 0) return null;
  const counts = new Map<string, number>();
  for (const file of files) {
    const parts = file.split('/').filter(Boolean);
    let scope: string | null = null;
    if (parts[0] === 'packages' && parts[1]) {
      scope = parts[1];
    } else if (parts[0] === 'apps' && parts[1]) {
      if (parts[2] === 'src' && parts[3] && !parts[3].includes('.')) {
        scope = parts[3];
      } else {
        scope = parts[1];
      }
    } else if (parts[0] === 'src' && parts[1] && !parts[1].includes('.')) {
      scope = parts[1];
    } else if (parts.length > 1) {
      scope = parts[0]!;
    }
    if (scope) {
      counts.set(scope, (counts.get(scope) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return null;
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [topScope, topCount] = ranked[0]!;
  if (topCount / files.length >= 0.5) return topScope;
  return null;
}

function parseDiffStats(diff: string): {
  files: string[];
  addedFiles: string[];
  deletedFiles: string[];
  insertions: number;
  deletions: number;
  hasFixSignal: boolean;
} {
  const fileSet = new Set<string>();
  const addedSet = new Set<string>();
  const deletedSet = new Set<string>();
  let insertions = 0;
  let deletions = 0;
  let inAdded = false;
  let hasFixSignal = false;
  let currentFile: string | null = null;

  for (const rawLine of diff.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      if (match) {
        currentFile = match[2]!;
        fileSet.add(currentFile);
      }
      inAdded = false;
      continue;
    }
    if (rawLine.startsWith('new file mode ')) {
      if (currentFile) addedSet.add(currentFile);
      inAdded = true;
      continue;
    }
    if (rawLine.startsWith('deleted file mode ')) {
      if (currentFile) deletedSet.add(currentFile);
      continue;
    }
    if (rawLine.startsWith('+++ b/')) {
      const file = rawLine.slice('+++ b/'.length).trim();
      if (file && file !== '/dev/null') {
        fileSet.add(file);
        if (inAdded) addedSet.add(file);
      }
      continue;
    }
    if (/^[MADRCU?]{1,2}\s+\S/.test(rawLine)) {
      const status = rawLine.slice(0, 2);
      const pathPart = rawLine.slice(2).trim();
      if (pathPart && !pathPart.startsWith('===') && !pathPart.includes(' ')) {
        fileSet.add(pathPart);
        if (status.includes('A') || status.includes('?')) addedSet.add(pathPart);
        if (status.includes('D')) deletedSet.add(pathPart);
      }
      continue;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      insertions += 1;
      if (/\b(fix(es|ed)?|bug|error|guard|fallback|patch|null check)\b/i.test(rawLine)) {
        hasFixSignal = true;
      }
      continue;
    }
    if (rawLine.startsWith('-') && !rawLine.startsWith('---')) {
      deletions += 1;
    }
  }

  return {
    files: [...fileSet],
    addedFiles: [...addedSet],
    deletedFiles: [...deletedSet],
    insertions,
    deletions,
    hasFixSignal,
  };
}

/** Deterministically drafts a concise conventional commit message from a git diff preview. */
export function draftCommitMessageFromDiff(diff: string): CommitDraftResult {
  const trimmed = diff.trim();
  if (!trimmed) {
    return {
      message: 'chore: update workspace',
      subject: 'chore: update workspace',
      body: '',
      filesChanged: 0,
      mode: 'deterministic',
    };
  }

  const stats = parseDiffStats(trimmed);
  const { files, addedFiles, deletedFiles, insertions, deletions, hasFixSignal } = stats;

  let type = 'chore';
  if (files.length > 0 && files.every(isTestFile)) {
    type = 'test';
  } else if (files.length > 0 && files.every(isDocFile)) {
    type = 'docs';
  } else if (files.length > 0 && files.every(isCiFile)) {
    type = 'ci';
  } else if (files.length > 0 && files.every(isConfigFile)) {
    type = 'chore';
  } else if (hasFixSignal && addedFiles.length === 0 && insertions <= Math.max(40, deletions * 3)) {
    type = 'fix';
  } else if (addedFiles.length > 0 || insertions > deletions * 2 + 5) {
    type = 'feat';
  } else if (files.length > 0 && deletions > 0 && insertions > 0) {
    type = 'refactor';
  }

  const scope = inferScope(files);
  const prefix = scope ? `${type}(${scope})` : type;

  let summary: string;
  if (files.length === 0) {
    summary = 'update changes';
  } else if (files.length === 1) {
    const fileName = files[0]!.split('/').at(-1) ?? files[0]!;
    if (addedFiles.includes(files[0]!)) {
      summary = `add ${fileName}`;
    } else if (deletedFiles.includes(files[0]!)) {
      summary = `remove ${fileName}`;
    } else {
      summary = `update ${fileName}`;
    }
  } else if (addedFiles.length === files.length) {
    summary = `add ${files.length} files`;
  } else if (deletedFiles.length === files.length) {
    summary = `remove ${files.length} files`;
  } else {
    summary = `update ${files.length} files`;
  }

  let subject = `${prefix}: ${summary}`;
  if (subject.length > 72) {
    subject = `${subject.slice(0, 69).trimEnd()}...`;
  }

  const bodyLines: string[] = [];
  if (files.length > 0) {
    const listed = files.slice(0, 8);
    for (const file of listed) {
      bodyLines.push(`- ${file}`);
    }
    if (files.length > listed.length) {
      bodyLines.push(`- ... and ${files.length - listed.length} more`);
    }
  }
  if (insertions > 0 || deletions > 0) {
    bodyLines.push(`Stats: +${insertions} / -${deletions}`);
  }

  const body = bodyLines.join('\n');
  const message = body ? `${subject}\n\n${body}` : subject;
  return {
    message,
    subject,
    body,
    filesChanged: files.length,
    mode: 'deterministic',
  };
}

async function polishCommitMessageWithTeamLlm(
  teamId: number,
  diff: string,
  fallback: CommitDraftResult,
): Promise<string | null> {
  try {
    const creds = await db
      .select({ id: integrationCredential.id, integrationKey: integrationCredential.integrationKey })
      .from(integrationCredential)
      .where(eq(integrationCredential.teamId, teamId));

    const match = creds.find(
      (c) => AI_PROVIDER_KEYS.has(c.integrationKey) || c.integrationKey === 'openai-compatible',
    );
    if (!match) return null;

    const secret = await getCredentialSecret(match.id, teamId);
    const apiKey = secret?.config.apiKey ? String(secret.config.apiKey) : '';
    if (!apiKey) return null;

    const prompt = [
      'Write a single concise conventional commit message (subject <= 72 chars, optional short bullet body).',
      'Return plain text only without markdown fences.',
      `Baseline draft: ${fallback.subject}`,
      'Diff excerpt:',
      diff.slice(0, 6000),
    ].join('\n');

    if (match.integrationKey === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-latest',
          max_tokens: 180,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { content?: Array<{ text?: string }> };
      return data.content?.[0]?.text?.trim() || null;
    }

    const baseUrl =
      match.integrationKey === 'openai'
        ? 'https://api.openai.com/v1'
        : secret?.config.baseUrl
          ? String(secret.config.baseUrl).replace(/\/+$/, '')
          : getProviderConfig(match.integrationKey)?.url?.replace(/\/+$/, '');
    if (!baseUrl || baseUrl.includes('${')) return null;

    const model =
      match.integrationKey === 'openai'
        ? 'gpt-4o-mini'
        : secret?.config.model
          ? String(secret.config.model)
          : 'gpt-4o-mini';

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 180,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

function mapCommandRow(row: typeof remoteGitCommands.$inferSelect): RemoteGitCommandDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    repoBindingId: row.repoBindingId,
    projectId: row.projectId,
    machineId: row.machineId,
    requestedByUserId: row.requestedByUserId,
    action: row.action,
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    status: row.status,
    stdout: row.stdout ?? null,
    stderr: row.stderr ?? null,
    exitCode: row.exitCode ?? null,
    createdAt: iso(row.createdAt),
    completedAt: row.completedAt ? iso(row.completedAt) : null,
  };
}

function truncateChars(value: string | null | undefined, maxChars = MAX_OUTPUT_CHARS): string | null {
  if (value === null || value === undefined) return null;
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars - 32)}\n... [truncated at 64 KB]`;
}

async function getBindingWithPermission(
  bindingId: number,
  userId: string,
  action: 'read' | 'edit',
) {
  const [binding] = await db.select().from(repoBindings).where(eq(repoBindings.id, bindingId));
  if (!binding) throw new HttpError(404, 'Repository binding not found');
  const access = await getProjectAccess(binding.projectId, userId);
  if (!access || !hasPermission(access.permissions, 'work_items', action)) {
    throw new HttpError(403, 'Forbidden');
  }
  return binding;
}

export async function queueRemoteGitCommand(
  bindingId: number,
  userId: string,
  input: {
    action: string;
    payload?: Record<string, unknown>;
    machineId?: string;
  },
): Promise<RemoteGitCommandDto> {
  const binding = await getBindingWithPermission(bindingId, userId, 'edit');
  const validation = validateRemoteGitAction(input.action, input.payload);
  if (!validation.ok) {
    throw new HttpError(400, validation.error);
  }

  let machineId = input.machineId?.trim() || '';
  if (!machineId) {
    const [latestSnap] = await db
      .select({ machineId: multigitSnapshots.machineId })
      .from(multigitSnapshots)
      .where(eq(multigitSnapshots.repoBindingId, binding.id))
      .orderBy(desc(multigitSnapshots.scannedAt), desc(multigitSnapshots.id))
      .limit(1);
    machineId = latestSnap?.machineId ?? Object.keys(binding.localPaths ?? {})[0] ?? '';
  }
  if (!machineId) {
    throw new HttpError(
      400,
      'No machineId found for this repository binding. Ensure the local daemon has synced a snapshot.',
    );
  }

  const [created] = await db
    .insert(remoteGitCommands)
    .values({
      workspaceId: binding.workspaceId,
      repoBindingId: binding.id,
      projectId: binding.projectId,
      machineId,
      requestedByUserId: userId,
      action: validation.action,
      payload: validation.payload,
      status: 'queued',
    })
    .returning();

  await recordAuditEvent({
    workspaceId: binding.workspaceId,
    actorUserId: userId,
    actorKind: 'human',
    action: 'remote_git.queued',
    resourceType: 'remote_git_command',
    resourceId: String(created!.id),
    summary: `Queued remote git ${validation.action} on ${binding.displayName} (${machineId})`,
    metadata: {
      repoBindingId: binding.id,
      projectId: binding.projectId,
      machineId,
      gitAction: validation.action,
      payloadKeys: Object.keys(validation.payload),
    },
  });

  return mapCommandRow(created!);
}

export async function listBindingRemoteGitCommands(
  bindingId: number,
  userId: string,
  rawLimit?: number,
): Promise<{ commands: RemoteGitCommandDto[] }> {
  const binding = await getBindingWithPermission(bindingId, userId, 'read');
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(100, Math.trunc(rawLimit!)))
    : 20;

  const rows = await db
    .select()
    .from(remoteGitCommands)
    .where(eq(remoteGitCommands.repoBindingId, binding.id))
    .orderBy(desc(remoteGitCommands.createdAt), desc(remoteGitCommands.id))
    .limit(limit);

  return { commands: rows.map(mapCommandRow) };
}

export async function getRemoteGitCommand(
  commandId: number,
  userId: string,
): Promise<RemoteGitCommandDto> {
  const [row] = await db
    .select()
    .from(remoteGitCommands)
    .where(eq(remoteGitCommands.id, commandId));
  if (!row) throw new HttpError(404, 'Remote git command not found');

  const access = await getProjectAccess(row.projectId, userId);
  if (!access || !hasPermission(access.permissions, 'work_items', 'read')) {
    throw new HttpError(403, 'Forbidden');
  }

  return mapCommandRow(row);
}

export async function draftCommitMessage(
  bindingId: number,
  userId: string,
  input: { diff: string; useLlm?: boolean },
): Promise<CommitDraftResult> {
  const binding = await getBindingWithPermission(bindingId, userId, 'read');
  const deterministic = draftCommitMessageFromDiff(input.diff ?? '');

  if (input.useLlm && input.diff.trim()) {
    const projectRow = await db.query.project.findFirst({
      where: (p, { eq: eqCol }) => eqCol(p.id, binding.projectId),
      columns: { teamId: true },
    });
    if (projectRow) {
      const polished = await polishCommitMessageWithTeamLlm(
        projectRow.teamId,
        input.diff,
        deterministic,
      );
      if (polished) {
        const subject = polished.split(/\r?\n/)[0]?.trim() || deterministic.subject;
        const body = polished.split(/\r?\n/).slice(1).join('\n').trim();
        return {
          message: polished,
          subject,
          body,
          filesChanged: deterministic.filesChanged,
          mode: 'llm',
        };
      }
    }
  }

  return deterministic;
}

export async function pollQueuedRemoteGitCommands(
  machineId: string,
  userId: string,
): Promise<{ commands: RemoteGitCommandDto[] }> {
  const cleanMachineId = machineId.trim();
  if (!cleanMachineId) throw new HttpError(400, 'machineId is required');

  const editableProjects = await readableProjectIds(userId, [['work_items', 'edit']]);
  if (editableProjects.length === 0) {
    return { commands: [] };
  }

  const accessibleBindings = await db
    .select({ id: repoBindings.id })
    .from(repoBindings)
    .where(inArray(repoBindings.projectId, editableProjects));

  if (accessibleBindings.length === 0) {
    return { commands: [] };
  }

  const bindingIds = accessibleBindings.map((b) => b.id);

  // Atomically claim queued commands so concurrent polls cannot execute twice.
  const claimed = await db.transaction(async (tx) => {
    const pending = await tx
      .select({ id: remoteGitCommands.id })
      .from(remoteGitCommands)
      .where(
        and(
          eq(remoteGitCommands.machineId, cleanMachineId),
          eq(remoteGitCommands.status, 'queued'),
          inArray(remoteGitCommands.repoBindingId, bindingIds),
        ),
      )
      .orderBy(sql`${remoteGitCommands.createdAt} ASC`, sql`${remoteGitCommands.id} ASC`)
      .limit(20);

    if (pending.length === 0) return [];
    const ids = pending.map((r) => r.id);
    return tx
      .update(remoteGitCommands)
      .set({ status: 'running' })
      .where(and(inArray(remoteGitCommands.id, ids), eq(remoteGitCommands.status, 'queued')))
      .returning();
  });

  return { commands: claimed.map(mapCommandRow) };
}

export async function reportRemoteGitCommandResult(
  commandId: number,
  userId: string,
  input: {
    status: 'succeeded' | 'failed' | 'rejected';
    stdout?: string | null;
    stderr?: string | null;
    exitCode?: number | null;
  },
): Promise<{ id: number; status: string; completedAt: string | null }> {
  const [row] = await db
    .select()
    .from(remoteGitCommands)
    .where(eq(remoteGitCommands.id, commandId));
  if (!row) throw new HttpError(404, 'Remote git command not found');

  const access = await getProjectAccess(row.projectId, userId);
  if (!access || !hasPermission(access.permissions, 'work_items', 'edit')) {
    throw new HttpError(403, 'Forbidden');
  }

  const now = new Date();
  const [updated] = await db
    .update(remoteGitCommands)
    .set({
      status: input.status,
      stdout: truncateChars(input.stdout ?? ''),
      stderr: truncateChars(input.stderr ?? ''),
      exitCode: input.exitCode ?? null,
      completedAt: now,
    })
    .where(eq(remoteGitCommands.id, commandId))
    .returning();

  await recordAuditEvent({
    workspaceId: row.workspaceId,
    actorUserId: userId,
    actorKind: 'system',
    action: 'remote_git.completed',
    resourceType: 'remote_git_command',
    resourceId: String(row.id),
    summary: `Remote git ${row.action} ${input.status} (exit ${input.exitCode ?? 'n/a'}) on ${row.machineId}`,
    metadata: {
      repoBindingId: row.repoBindingId,
      projectId: row.projectId,
      machineId: row.machineId,
      gitAction: row.action,
      status: input.status,
      exitCode: input.exitCode ?? null,
    },
  });

  return {
    id: updated!.id,
    status: updated!.status,
    completedAt: updated!.completedAt ? iso(updated!.completedAt) : null,
  };
}
