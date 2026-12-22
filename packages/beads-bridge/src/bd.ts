import { spawnSync } from 'node:child_process';
import type { BeadsEdge } from './mapping';

export type LocalBead = {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: number;
  issueType: string;
  assignee: string | null;
  parent: string | null;
  labels: string[];
  edges: BeadsEdge[];
  externalRef: string | null;
  closeReason: string | null;
  updatedAt: string;
};

type ListRow = {
  id: string;
  title: string;
  description?: string;
  status?: string;
  priority?: number;
  issue_type?: string;
  assignee?: string;
  parent?: string | null;
  labels?: string[];
  external_ref?: string | null;
  close_reason?: string;
  updated_at?: string;
};

type DepRow = {
  issue_id?: string;
  depends_on_id?: string;
  type?: string;
  IssueID?: string;
  DependsOnID?: string;
  Type?: string;
};

const DEP_CHUNK = 100;

export function runBd(
  repoPath: string,
  args: string[],
  opts: { allowFail?: boolean } = {},
): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('bd', args, {
    cwd: repoPath,
    encoding: 'utf8',
    env: { ...process.env, BD_NON_INTERACTIVE: '1' },
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const status = result.status ?? 1;
  if (status !== 0 && !opts.allowFail) {
    throw new Error(`bd ${args.join(' ')} failed: ${stderr || stdout || `exit ${status}`}`);
  }
  return { status, stdout, stderr };
}

function parseJson<T>(text: string, fallback: T): T {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  return JSON.parse(trimmed) as T;
}

export function ensureBeadsRepo(repoPath: string): void {
  const probe = runBd(repoPath, ['list', '--json', '--all'], { allowFail: true });
  if (probe.status === 0) return;
  runBd(repoPath, [
    'init',
    '--non-interactive',
    '--no-adopt',
    '--prefix',
    'bd',
    '--skip-agents',
    '--skip-hooks',
  ]);
}

export function readDoltHead(repoPath: string): string | null {
  const result = runBd(repoPath, ['vc', 'status', '--json'], { allowFail: true });
  if (result.status !== 0) return null;
  const parsed = parseJson<{ commit?: string }>(result.stdout, {});
  return parsed.commit ?? null;
}

export function hasDoltRemote(repoPath: string): boolean {
  const result = runBd(repoPath, ['dolt', 'remote', 'list'], { allowFail: true });
  if (result.status !== 0) return false;
  const text = `${result.stdout}\n${result.stderr}`.trim();
  if (!text) return false;
  if (/no remotes/i.test(text)) return false;
  return true;
}

export function doltPull(repoPath: string): void {
  if (!hasDoltRemote(repoPath)) return;
  runBd(repoPath, ['dolt', 'pull']);
}

export function doltPush(repoPath: string): void {
  if (!hasDoltRemote(repoPath)) return;
  runBd(repoPath, ['dolt', 'push']);
}

function normalizeEdge(row: DepRow): BeadsEdge | null {
  const issueId = row.issue_id ?? row.IssueID;
  const dependsOnId = row.depends_on_id ?? row.DependsOnID;
  const type = row.type ?? row.Type ?? 'blocks';
  if (!issueId || !dependsOnId) return null;
  return { issueId, dependsOnId, type };
}

export function readBeads(repoPath: string): LocalBead[] {
  const listed = parseJson<ListRow[]>(runBd(repoPath, ['list', '--json', '--all']).stdout, []);
  const edgesByIssue = new Map<string, BeadsEdge[]>();
  const ids = listed.map((row) => row.id);
  for (let i = 0; i < ids.length; i += DEP_CHUNK) {
    const chunk = ids.slice(i, i + DEP_CHUNK);
    const deps = parseJson<DepRow[]>(
      runBd(repoPath, ['dep', 'list', ...chunk, '--json']).stdout,
      [],
    );
    for (const row of deps) {
      const edge = normalizeEdge(row);
      if (!edge) continue;
      const list = edgesByIssue.get(edge.issueId) ?? [];
      list.push(edge);
      edgesByIssue.set(edge.issueId, list);
    }
  }

  return listed.map((row) => {
    const edges = edgesByIssue.get(row.id) ?? [];
    const parentEdge = edges.find((edge) => edge.type === 'parent-child');
    return {
      id: row.id,
      title: row.title,
      description: row.description ?? '',
      status: row.status ?? 'open',
      priority: row.priority ?? 2,
      issueType: row.issue_type ?? 'task',
      assignee: row.assignee ?? null,
      parent: row.parent ?? parentEdge?.dependsOnId ?? null,
      labels: row.labels ?? [],
      edges,
      externalRef: row.external_ref ?? null,
      closeReason: row.close_reason ?? null,
      updatedAt: row.updated_at ?? new Date().toISOString(),
    };
  });
}

export function createBead(
  repoPath: string,
  input: {
    title: string;
    description: string;
    priority: number;
    type: string;
    status: string;
    assignee?: string | null;
    parent?: string | null;
    labels?: string[];
    externalRef: string;
  },
): LocalBead {
  const args = [
    'create',
    input.title,
    '--json',
    '--external-ref',
    input.externalRef,
    '-d',
    input.description,
    '-p',
    String(input.priority),
    '-t',
    input.type,
    '-s',
    input.status,
  ];
  if (input.assignee) args.push('-a', input.assignee);
  if (input.parent) args.push('--parent', input.parent);
  if (input.labels?.length) args.push('-l', input.labels.join(','));
  const parsed = parseJson<ListRow | ListRow[]>(runBd(repoPath, args).stdout, {
    id: '',
    title: input.title,
  });
  const created = Array.isArray(parsed) ? parsed[0] : parsed;
  const beads = readBeads(repoPath);
  const found = beads.find((bead) => bead.id === created?.id);
  if (!found) throw new Error(`Created bead ${created.id} was not readable`);
  return found;
}

export function updateBead(
  repoPath: string,
  id: string,
  patch: {
    title?: string;
    description?: string;
    status?: string;
    priority?: number;
    type?: string;
    assignee?: string | null;
    parent?: string | null;
    externalRef?: string;
    addLabels?: string[];
    removeLabels?: string[];
  },
): void {
  const args = ['update', id, '--json'];
  if (patch.title !== undefined) args.push('--title', patch.title);
  if (patch.description !== undefined) args.push('-d', patch.description);
  if (patch.status !== undefined) args.push('-s', patch.status);
  if (patch.priority !== undefined) args.push('-p', String(patch.priority));
  if (patch.type !== undefined) args.push('-t', patch.type);
  if (patch.assignee !== undefined) args.push('-a', patch.assignee ?? '');
  if (patch.parent !== undefined) args.push('--parent', patch.parent ?? '');
  if (patch.externalRef !== undefined) args.push('--external-ref', patch.externalRef);
  if (patch.addLabels?.length) args.push('--add-label', patch.addLabels.join(','));
  if (patch.removeLabels?.length) args.push('--remove-label', patch.removeLabels.join(','));
  if (args.length === 3) return;
  runBd(repoPath, args);
}

export function addDep(repoPath: string, fromId: string, toId: string, type: string): void {
  runBd(repoPath, ['dep', 'add', fromId, toId, '--type', type], { allowFail: true });
}

export function removeDep(repoPath: string, fromId: string, toId: string): void {
  runBd(repoPath, ['dep', 'remove', fromId, toId], { allowFail: true });
}

export type LocalMemory = { key: string; content: string };

export function readMemories(repoPath: string): LocalMemory[] {
  const result = runBd(repoPath, ['memories', '--json'], { allowFail: true });
  if (result.status !== 0) return [];
  const parsed = parseJson<Record<string, string>>(result.stdout, {});
  return Object.entries(parsed)
    .filter(([key]) => key !== 'schema_version')
    .map(([key, content]) => ({ key, content: String(content ?? '') }))
    .sort((left, right) => left.key.localeCompare(right.key));
}
