import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

export const ALLOWED_REMOTE_GIT_ACTIONS = [
  'diff_preview',
  'commit',
  'push',
  'pull',
  'sync_upstream',
] as const;

export type RemoteGitAction = (typeof ALLOWED_REMOTE_GIT_ACTIONS)[number];

export const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release']);

export const MAX_COMMIT_MESSAGE_LENGTH = 4000;
export const MAX_OUTPUT_BYTES = 64 * 1024;

const ALLOWED_ACTION_SET = new Set<string>(ALLOWED_REMOTE_GIT_ACTIONS);
const TRUNCATION_NOTICE = '\n... [truncated at 64 KB]';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

export type RemoteGitCommandInput = {
  id?: number;
  action: string;
  payload?: Record<string, unknown>;
};

export type RemoteGitExecutionStatus = 'succeeded' | 'failed' | 'rejected';

export type RemoteGitExecutionResult = {
  status: RemoteGitExecutionStatus;
  stdout: string;
  stderr: string;
  exitCode: number | null;
};

export type ValidatedRemoteGitPayload =
  | { action: 'diff_preview'; paths?: string[] }
  | { action: 'commit'; message: string; stageAll: boolean; paths?: string[] }
  | { action: 'push'; remote?: string; branch?: string }
  | { action: 'pull'; remote?: string; branch?: string }
  | { action: 'sync_upstream' };

export type RemoteGitValidationResult =
  | { ok: true; value: ValidatedRemoteGitPayload }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeBranchName(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch;
}

function validateSafePath(raw: unknown): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Each path must be a string' };
  }
  const value = raw.trim();
  if (!value) {
    return { ok: false, error: 'Paths must not be empty' };
  }
  if (/[\0\r\n]/.test(value)) {
    return { ok: false, error: `Invalid control character in path "${value}"` };
  }
  if (value.startsWith('-')) {
    return { ok: false, error: `Path "${value}" must not start with "-"` };
  }
  if (isAbsolute(value) || value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:/.test(value)) {
    return { ok: false, error: `Absolute path "${value}" is not allowed` };
  }
  const segments = value.split(/[\\/]/);
  if (segments.includes('..')) {
    return { ok: false, error: `Path traversal ("..") is not allowed in "${value}"` };
  }
  return { ok: true, path: value };
}

function validatePathsArray(
  raw: unknown,
): { ok: true; paths: string[] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, paths: undefined };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'paths must be an array of strings' };
  }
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
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: `${label} must be a string` };
  }
  if (raw.startsWith('-')) {
    return { ok: false, error: `${label} must not start with "-"` };
  }
  if (raw.startsWith('+')) {
    return { ok: false, error: `${label} must not start with "+" (force refspecs are forbidden)` };
  }
  if (/\s/.test(raw)) {
    return { ok: false, error: `${label} must not contain whitespace` };
  }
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
  if (
    payload.force === true ||
    payload.forceWithLease === true ||
    payload['force-with-lease'] === true ||
    payload['--force'] === true ||
    payload.f === true
  ) {
    return true;
  }
  return false;
}

export function validateRemoteGitAction(
  action: unknown,
  payload?: unknown,
): RemoteGitValidationResult {
  if (typeof action !== 'string' || !ALLOWED_ACTION_SET.has(action)) {
    return {
      ok: false,
      error: `Action "${String(action)}" is not allowed. Allowed actions: ${ALLOWED_REMOTE_GIT_ACTIONS.join(', ')}`,
    };
  }

  let data: Record<string, unknown> = {};
  if (payload !== undefined && payload !== null) {
    if (!isPlainObject(payload)) {
      return { ok: false, error: 'payload must be an object' };
    }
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
        value: {
          action: 'diff_preview',
          ...(pathsCheck.paths && pathsCheck.paths.length > 0 ? { paths: pathsCheck.paths } : {}),
        },
      };
    }

    case 'commit': {
      if (typeof data.message !== 'string') {
        return { ok: false, error: 'Commit message is required' };
      }
      const message = data.message.trim();
      if (!message) {
        return { ok: false, error: 'Commit message must not be empty' };
      }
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
        value: {
          action: 'commit',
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
        value: {
          action: 'push',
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
        value: {
          action: 'pull',
          ...(remoteCheck.value ? { remote: remoteCheck.value } : {}),
          ...(branchCheck.value ? { branch: branchCheck.value } : {}),
        },
      };
    }

    case 'sync_upstream': {
      return { ok: true, value: { action: 'sync_upstream' } };
    }
  }
}

export function truncateOutput(text: string, maxBytes: number = MAX_OUTPUT_BYTES): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  const noticeBytes = Buffer.byteLength(TRUNCATION_NOTICE, 'utf8');
  let end = Math.max(0, maxBytes - noticeBytes);
  // Avoid splitting a multi-byte UTF-8 sequence.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${buf.subarray(0, end).toString('utf8')}${TRUNCATION_NOTICE}`;
}

type GitRunOutput = {
  status: number | null;
  stdout: string;
  stderr: string;
  errorMessage: string | null;
};

function runGit(repoPath: string, argv: string[], timeoutMs: number): GitRunOutput {
  const result = spawnSync('git', argv, {
    cwd: repoPath,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER_BYTES,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    errorMessage: result.error ? result.error.message : null,
  };
}

function toResult(res: GitRunOutput): RemoteGitExecutionResult {
  if (res.errorMessage) {
    return {
      status: 'failed',
      stdout: truncateOutput(res.stdout),
      stderr: truncateOutput(res.stderr ? `${res.stderr}\n${res.errorMessage}` : res.errorMessage),
      exitCode: res.status,
    };
  }
  return {
    status: res.status === 0 ? 'succeeded' : 'failed',
    stdout: truncateOutput(res.stdout),
    stderr: truncateOutput(res.stderr),
    exitCode: res.status,
  };
}

export function executeRemoteGitCommand(
  repoPath: string,
  command: RemoteGitCommandInput,
  opts: { timeoutMs?: number } = {},
): RemoteGitExecutionResult {
  const validation = validateRemoteGitAction(command.action, command.payload);
  if (!validation.ok) {
    return {
      status: 'rejected',
      stdout: '',
      stderr: validation.error,
      exitCode: null,
    };
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spec = validation.value;

  switch (spec.action) {
    case 'diff_preview': {
      const pathArgs = spec.paths && spec.paths.length > 0 ? ['--', ...spec.paths] : [];
      const statusRes = runGit(repoPath, ['status', '--short', ...pathArgs], timeoutMs);
      if (statusRes.errorMessage || statusRes.status !== 0) return toResult(statusRes);

      const statRes = runGit(repoPath, ['diff', '--stat', ...pathArgs], timeoutMs);
      if (statRes.errorMessage || statRes.status !== 0) return toResult(statRes);

      const diffRes = runGit(repoPath, ['diff', ...pathArgs], timeoutMs);
      if (diffRes.errorMessage || diffRes.status !== 0) return toResult(diffRes);

      const cachedRes = runGit(repoPath, ['diff', '--cached', ...pathArgs], timeoutMs);
      const sections = [
        '=== git status --short ===',
        statusRes.stdout.trimEnd() || '(clean)',
        '',
        '=== git diff --stat ===',
        statRes.stdout.trimEnd() || '(no unstaged changes)',
        '',
        '=== git diff ===',
        diffRes.stdout.trimEnd() || '(empty)',
      ];
      if (!cachedRes.errorMessage && cachedRes.status === 0 && cachedRes.stdout.trim()) {
        sections.push('', '=== git diff --cached ===', cachedRes.stdout.trimEnd());
      }
      return {
        status: 'succeeded',
        stdout: truncateOutput(sections.join('\n')),
        stderr: truncateOutput(
          [statusRes.stderr, statRes.stderr, diffRes.stderr, cachedRes.stderr]
            .filter(Boolean)
            .join('\n'),
        ),
        exitCode: 0,
      };
    }

    case 'commit': {
      const addArgv =
        !spec.stageAll && spec.paths && spec.paths.length > 0
          ? ['add', '--', ...spec.paths]
          : ['add', '-A'];
      const addRes = runGit(repoPath, addArgv, timeoutMs);
      if (addRes.errorMessage || addRes.status !== 0) {
        return toResult(addRes);
      }

      const commitRes = runGit(repoPath, ['commit', '-m', spec.message], timeoutMs);
      const combinedStdout = [addRes.stdout.trimEnd(), commitRes.stdout.trimEnd()]
        .filter(Boolean)
        .join('\n');
      const combinedStderr = [addRes.stderr.trimEnd(), commitRes.stderr.trimEnd()]
        .filter(Boolean)
        .join('\n');
      if (commitRes.errorMessage) {
        return {
          status: 'failed',
          stdout: truncateOutput(combinedStdout),
          stderr: truncateOutput(
            combinedStderr ? `${combinedStderr}\n${commitRes.errorMessage}` : commitRes.errorMessage,
          ),
          exitCode: commitRes.status,
        };
      }
      return {
        status: commitRes.status === 0 ? 'succeeded' : 'failed',
        stdout: truncateOutput(combinedStdout),
        stderr: truncateOutput(combinedStderr),
        exitCode: commitRes.status,
      };
    }

    case 'push': {
      const argv = ['push'];
      if (spec.remote) argv.push(spec.remote);
      if (spec.branch) argv.push(spec.branch);
      return toResult(runGit(repoPath, argv, timeoutMs));
    }

    case 'pull': {
      const argv = ['pull', '--ff-only'];
      if (spec.remote) argv.push(spec.remote);
      if (spec.branch) argv.push(spec.branch);
      return toResult(runGit(repoPath, argv, timeoutMs));
    }

    case 'sync_upstream': {
      const fetchRes = runGit(repoPath, ['fetch', 'upstream'], timeoutMs);
      if (fetchRes.errorMessage || fetchRes.status !== 0) {
        return toResult(fetchRes);
      }

      const branchRes = runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'], timeoutMs);
      const currentBranch =
        branchRes.status === 0 && branchRes.stdout.trim() !== 'HEAD'
          ? branchRes.stdout.trim()
          : null;

      const candidates = [
        ...(currentBranch ? [currentBranch] : []),
        'main',
        'master',
      ];
      let targetBranch: string | null = null;
      for (const candidate of candidates) {
        const refCheck = runGit(
          repoPath,
          ['show-ref', '--verify', '--quiet', `refs/remotes/upstream/${candidate}`],
          timeoutMs,
        );
        if (refCheck.status === 0) {
          targetBranch = candidate;
          break;
        }
      }

      const lines = ['Fetched upstream successfully.'];
      if (targetBranch) {
        const countRes = runGit(
          repoPath,
          ['rev-list', '--left-right', '--count', `HEAD...upstream/${targetBranch}`],
          timeoutMs,
        );
        if (countRes.status === 0) {
          const [aheadRaw, behindRaw] = countRes.stdout.trim().split(/\s+/);
          const ahead = Number.parseInt(aheadRaw ?? '0', 10) || 0;
          const behind = Number.parseInt(behindRaw ?? '0', 10) || 0;
          lines.push(
            `Compared HEAD against upstream/${targetBranch}: ${ahead} ahead, ${behind} behind.`,
          );
          if (behind > 0) {
            lines.push('No local branches were rewritten. Merge or rebase manually when ready.');
          }
        } else {
          lines.push(`Could not compute ahead/behind count against upstream/${targetBranch}.`);
        }
      } else {
        lines.push('No matching upstream branch ref found to compare against.');
      }

      if (fetchRes.stdout.trim()) {
        lines.push('', fetchRes.stdout.trimEnd());
      }

      return {
        status: 'succeeded',
        stdout: truncateOutput(lines.join('\n')),
        stderr: truncateOutput(fetchRes.stderr),
        exitCode: 0,
      };
    }
  }
}
