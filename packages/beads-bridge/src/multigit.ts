import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { PlanApi, type FetchLike } from './api';
import { apiKeyOf, bindingForRepo, loadConfig } from './config';
import { gitRoot } from './git';

export const STATUS_SUMMARY_CAP = 100;

export type MultigitStatusEntry = {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
};

export type MultigitBranch = {
  name: string;
  sha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  isCurrent: boolean;
};

export type MultigitRemote = {
  name: string;
  fetchUrl: string;
  pushUrl: string;
};

export type MultigitWorktree = {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
};

export type MultigitSnapshotPayload = {
  machineId: string;
  repoPath: string;
  currentBranch: string | null;
  headSha: string | null;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  inMergeOrRebase: boolean;
  aheadCount: number;
  behindCount: number;
  upstreamDrift: number;
  snapshotHash: string;
  statusSummary: MultigitStatusEntry[];
  branches: MultigitBranch[];
  remotes: MultigitRemote[];
  worktrees: MultigitWorktree[];
};

export type MultigitSnapshot = MultigitSnapshotPayload & {
  scannedAt: string;
};

const lastPushedHashes = new Map<string, string>();

export function resetMultigitHashCache(): void {
  lastPushedHashes.clear();
}

function runGit(repoPath: string, args: string[]): { status: number | null; stdout: string } {
  const result = spawnSync('git', args, { cwd: repoPath, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '' };
}

function afterNFields(line: string, count: number): string {
  let idx = 0;
  for (let i = 0; i < count; i += 1) {
    const next = line.indexOf(' ', idx);
    if (next === -1) return '';
    idx = next + 1;
  }
  return line.slice(idx);
}

function parsePorcelainV2Status(output: string): {
  currentBranch: string | null;
  headSha: string | null;
  aheadCount: number;
  behindCount: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  statusSummary: MultigitStatusEntry[];
} {
  let currentBranch: string | null = null;
  let headSha: string | null = null;
  let aheadCount = 0;
  let behindCount = 0;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  const statusSummary: MultigitStatusEntry[] = [];

  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    if (rawLine.startsWith('# branch.oid ')) {
      const oid = rawLine.slice('# branch.oid '.length).trim();
      headSha = oid && oid !== '(initial)' ? oid : null;
      continue;
    }
    if (rawLine.startsWith('# branch.head ')) {
      const head = rawLine.slice('# branch.head '.length).trim();
      currentBranch = head && head !== '(detached)' ? head : null;
      continue;
    }
    if (rawLine.startsWith('# branch.ab ')) {
      const match = /\+(\d+)\s+-(\d+)/.exec(rawLine);
      if (match) {
        aheadCount = Number(match[1]);
        behindCount = Number(match[2]);
      }
      continue;
    }
    if (rawLine.startsWith('#')) continue;

    if (rawLine.startsWith('1 ')) {
      const xy = rawLine.slice(2, 4);
      const indexStatus = xy[0] ?? '.';
      const worktreeStatus = xy[1] ?? '.';
      if (indexStatus !== '.') stagedCount += 1;
      if (worktreeStatus !== '.') unstagedCount += 1;
      if (statusSummary.length < STATUS_SUMMARY_CAP) {
        statusSummary.push({
          path: afterNFields(rawLine, 8),
          indexStatus,
          worktreeStatus,
        });
      }
      continue;
    }
    if (rawLine.startsWith('2 ')) {
      const xy = rawLine.slice(2, 4);
      const indexStatus = xy[0] ?? '.';
      const worktreeStatus = xy[1] ?? '.';
      if (indexStatus !== '.') stagedCount += 1;
      if (worktreeStatus !== '.') unstagedCount += 1;
      if (statusSummary.length < STATUS_SUMMARY_CAP) {
        const pathField = afterNFields(rawLine, 9);
        const tabIdx = pathField.indexOf('\t');
        const path = tabIdx === -1 ? pathField : pathField.slice(0, tabIdx);
        statusSummary.push({ path, indexStatus, worktreeStatus });
      }
      continue;
    }
    if (rawLine.startsWith('u ')) {
      const xy = rawLine.slice(2, 4);
      const indexStatus = xy[0] ?? '.';
      const worktreeStatus = xy[1] ?? '.';
      if (indexStatus !== '.') stagedCount += 1;
      if (worktreeStatus !== '.') unstagedCount += 1;
      if (statusSummary.length < STATUS_SUMMARY_CAP) {
        statusSummary.push({
          path: afterNFields(rawLine, 10),
          indexStatus,
          worktreeStatus,
        });
      }
      continue;
    }
    if (rawLine.startsWith('? ')) {
      untrackedCount += 1;
      if (statusSummary.length < STATUS_SUMMARY_CAP) {
        statusSummary.push({
          path: rawLine.slice(2),
          indexStatus: '?',
          worktreeStatus: '?',
        });
      }
    }
  }

  return {
    currentBranch,
    headSha,
    aheadCount,
    behindCount,
    stagedCount,
    unstagedCount,
    untrackedCount,
    statusSummary,
  };
}

function parseBranches(output: string): MultigitBranch[] {
  const branches: MultigitBranch[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('|');
    const head = parts[0] ?? '';
    const name = parts[1] ?? '';
    const sha = parts[2] ?? '';
    const upstreamRaw = parts[3] ?? '';
    const track = parts.slice(4).join('|');
    if (!name) continue;
    const aheadMatch = /ahead (\d+)/.exec(track);
    const behindMatch = /behind (\d+)/.exec(track);
    branches.push({
      name,
      sha,
      upstream: upstreamRaw || null,
      ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
      behind: behindMatch ? Number(behindMatch[1]) : 0,
      isCurrent: head === '*',
    });
  }
  return branches;
}

function parseRemotes(output: string): MultigitRemote[] {
  const byName = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) continue;
    const name = line.slice(0, tabIdx).trim();
    const rest = line.slice(tabIdx + 1).trim();
    const match = /^(.*)\s+\((fetch|push)\)$/.exec(rest);
    if (!match) continue;
    const url = match[1]!.trim();
    const kind = match[2]!;
    const current = byName.get(name) ?? { name, fetchUrl: '', pushUrl: '' };
    if (kind === 'fetch') current.fetchUrl = url;
    if (kind === 'push') current.pushUrl = url;
    byName.set(name, current);
  }
  return [...byName.values()].map((remote) => ({
    name: remote.name,
    fetchUrl: remote.fetchUrl || remote.pushUrl,
    pushUrl: remote.pushUrl || remote.fetchUrl,
  }));
}

function parseWorktrees(output: string): MultigitWorktree[] {
  const blocks = output
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks
    .map((block, index) => {
      let path = '';
      let headSha: string | null = null;
      let branch: string | null = null;
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) {
          path = line.slice('worktree '.length).trim();
        } else if (line.startsWith('HEAD ')) {
          const sha = line.slice('HEAD '.length).trim();
          headSha = sha || null;
        } else if (line.startsWith('branch ')) {
          const ref = line.slice('branch '.length).trim();
          branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref || null;
        } else if (line === 'detached') {
          branch = null;
        }
      }
      if (!path) return null;
      return { path, branch, headSha, isMain: index === 0 };
    })
    .filter((item): item is MultigitWorktree => item !== null);
}

function detectMergeOrRebase(repoPath: string): boolean {
  const gitDirRes = runGit(repoPath, ['rev-parse', '--git-dir']);
  const rawGitDir = gitDirRes.status === 0 && gitDirRes.stdout.trim() ? gitDirRes.stdout.trim() : '.git';
  const gitDir = isAbsolute(rawGitDir) ? rawGitDir : resolve(repoPath, rawGitDir);
  return (
    existsSync(join(gitDir, 'MERGE_HEAD')) ||
    existsSync(join(gitDir, 'rebase-merge')) ||
    existsSync(join(gitDir, 'rebase-apply'))
  );
}

function computeUpstreamDrift(repoPath: string): number {
  for (const branch of ['main', 'master']) {
    const ref = `refs/remotes/upstream/${branch}`;
    const check = runGit(repoPath, ['show-ref', '--verify', '--quiet', ref]);
    if (check.status === 0) {
      const count = runGit(repoPath, ['rev-list', '--count', `HEAD..upstream/${branch}`]);
      if (count.status === 0) {
        const parsed = Number.parseInt(count.stdout.trim(), 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      }
      return 0;
    }
  }
  return 0;
}

export function computeSnapshotHash(payload: Omit<MultigitSnapshotPayload, 'snapshotHash'>): string {
  const canonical = JSON.stringify({
    machineId: payload.machineId,
    repoPath: payload.repoPath,
    currentBranch: payload.currentBranch,
    headSha: payload.headSha,
    stagedCount: payload.stagedCount,
    unstagedCount: payload.unstagedCount,
    untrackedCount: payload.untrackedCount,
    inMergeOrRebase: payload.inMergeOrRebase,
    aheadCount: payload.aheadCount,
    behindCount: payload.behindCount,
    upstreamDrift: payload.upstreamDrift,
    statusSummary: payload.statusSummary,
    branches: payload.branches,
    remotes: payload.remotes,
    worktrees: payload.worktrees,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function scanMultigitSnapshot(
  repoPath: string,
  machineId: string = hostname(),
): MultigitSnapshot {
  const resolvedPath = resolve(repoPath);
  const statusRes = runGit(resolvedPath, ['status', '--porcelain=v2', '--branch']);
  const status = parsePorcelainV2Status(statusRes.status === 0 ? statusRes.stdout : '');

  const branchRes = runGit(resolvedPath, [
    'for-each-ref',
    '--format=%(HEAD)|%(refname:short)|%(objectname:short)|%(upstream:short)|%(upstream:track)',
    'refs/heads',
  ]);
  const branches = branchRes.status === 0 ? parseBranches(branchRes.stdout) : [];

  const remoteRes = runGit(resolvedPath, ['remote', '-v']);
  const remotes = remoteRes.status === 0 ? parseRemotes(remoteRes.stdout) : [];

  const worktreeRes = runGit(resolvedPath, ['worktree', 'list', '--porcelain']);
  const worktrees = worktreeRes.status === 0 ? parseWorktrees(worktreeRes.stdout) : [];

  const inMergeOrRebase = detectMergeOrRebase(resolvedPath);
  const upstreamDrift = computeUpstreamDrift(resolvedPath);

  const payload: Omit<MultigitSnapshotPayload, 'snapshotHash'> = {
    machineId,
    repoPath: resolvedPath,
    currentBranch: status.currentBranch,
    headSha: status.headSha,
    stagedCount: status.stagedCount,
    unstagedCount: status.unstagedCount,
    untrackedCount: status.untrackedCount,
    inMergeOrRebase,
    aheadCount: status.aheadCount,
    behindCount: status.behindCount,
    upstreamDrift,
    statusSummary: status.statusSummary,
    branches,
    remotes,
    worktrees,
  };

  return {
    ...payload,
    snapshotHash: computeSnapshotHash(payload),
    scannedAt: new Date().toISOString(),
  };
}

export async function syncMultigitSnapshot(
  opts: { cwd?: string; fetchImpl?: FetchLike; machineId?: string; force?: boolean } = {},
) {
  const repoPath = gitRoot(opts.cwd ?? process.cwd());
  const config = loadConfig();
  const stored = bindingForRepo(config, repoPath);
  if (!stored) throw new Error('This repository is not bound. Run beads-bridge init first.');

  const snapshot = scanMultigitSnapshot(repoPath, opts.machineId);
  const cacheKey = `${stored.bindingId}:${snapshot.machineId}`;
  if (!opts.force && lastPushedHashes.get(cacheKey) === snapshot.snapshotHash) {
    return { skipped: true, bindingId: stored.bindingId, snapshot };
  }

  const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
  await api.pushMultigitSnapshot(stored.bindingId, snapshot);
  lastPushedHashes.set(cacheKey, snapshot.snapshotHash);
  return { skipped: false, bindingId: stored.bindingId, snapshot };
}
