import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { hostname } from 'node:os';

export function gitRoot(cwd: string): string {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error('beads-bridge must run inside a Git repository');
  return result.stdout.trim();
}

export function repoKeyOf(repoPath: string): string {
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: repoPath,
    encoding: 'utf8',
  });
  if (remote.status === 0 && remote.stdout.trim()) {
    return remote.stdout
      .trim()
      .replace(/\.git$/, '')
      .replace(/^git@([^:]+):/, '$1/')
      .replace(/^https?:\/\//, '');
  }
  return `${hostname()}:${resolve(repoPath)}`;
}

export function displayNameOf(repoPath: string): string {
  return repoPath.split('/').filter(Boolean).at(-1) ?? repoPath;
}
