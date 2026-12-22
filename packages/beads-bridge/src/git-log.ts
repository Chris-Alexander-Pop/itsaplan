import { spawnSync } from 'node:child_process';

export type GitCommit = {
  sha: string;
  author: string;
  occurredAt: string;
  subject: string;
  branch: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  beadId: string | null;
};

export type GitCursor = {
  heads: Record<string, string>;
};

const BEAD_ID = /\b(bd-[a-z0-9]+(?:\.[0-9]+)*)\b/i;
const RECORD = '\x1e';
const FIELD = '\x1f';

function git(repoPath: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd: repoPath, encoding: 'utf8' });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function beadIdFromSubject(subject: string): string | null {
  return subject.match(BEAD_ID)?.[1] ?? null;
}

export function parseGitLog(text: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const block of text.split(RECORD)) {
    const trimmed = block.replace(/^\n+/, '');
    if (!trimmed.trim()) continue;
    const lines = trimmed.split('\n');
    const header = lines[0] ?? '';
    const [sha, author, occurredAt, subject, decorations] = header.split(FIELD);
    if (!sha) continue;
    let filesChanged = 0;
    let insertions = 0;
    let deletions = 0;
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      const [added, deleted] = line.split('\t');
      filesChanged += 1;
      if (added !== '-') insertions += Number(added) || 0;
      if (deleted !== '-') deletions += Number(deleted) || 0;
    }
    const branch =
      decorations
        ?.split(',')
        .map((part) => part.trim().replace(/^HEAD -> /, ''))
        .find((part) => part && !part.startsWith('tag: ') && part !== 'HEAD') ?? null;
    commits.push({
      sha,
      author: author ?? '',
      occurredAt: occurredAt ?? new Date().toISOString(),
      subject: subject ?? '',
      branch,
      filesChanged,
      insertions,
      deletions,
      beadId: beadIdFromSubject(subject ?? ''),
    });
  }
  return commits;
}

export function readGitHeads(repoPath: string): Record<string, string> {
  const heads: Record<string, string> = {};
  const refs = git(repoPath, [
    'for-each-ref',
    '--format=%(refname:short)%09%(objectname)',
    'refs/heads',
  ]);
  if (refs.status === 0) {
    for (const line of refs.stdout.split('\n')) {
      const [name, sha] = line.split('\t');
      if (name && sha) heads[name] = sha;
    }
  }
  const head = git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const sha = git(repoPath, ['rev-parse', 'HEAD']);
  if (head.status === 0 && sha.status === 0 && sha.stdout.trim()) {
    heads[head.stdout.trim() || 'HEAD'] = sha.stdout.trim();
  }
  return heads;
}

export function readGitLog(repoPath: string, cursor?: GitCursor | null): GitCommit[] {
  const probe = git(repoPath, ['rev-parse', '--verify', 'HEAD']);
  if (probe.status !== 0) return [];
  const args = [
    'log',
    '--all',
    '--date=iso-strict',
    '--pretty=format:%x1e%H%x1f%an%x1f%aI%x1f%s%x1f%D',
    '--numstat',
  ];
  const previous = Object.values(cursor?.heads ?? {}).filter(Boolean);
  if (previous.length > 0) args.push('--not', ...previous);
  const result = git(repoPath, args);
  if (result.status !== 0) return [];
  return parseGitLog(result.stdout);
}

export function cursorFromHeads(heads: Record<string, string>): GitCursor {
  return { heads };
}
