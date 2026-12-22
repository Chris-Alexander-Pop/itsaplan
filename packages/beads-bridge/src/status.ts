import { PlanApi, type FetchLike } from './api';
import { readBeads } from './bd';
import { apiKeyOf, bindingForRepo, loadConfig } from './config';
import { gitRoot } from './git';
import { bindingState, loadState } from './state';

export async function printStatus(opts: { cwd?: string; fetchImpl?: FetchLike } = {}) {
  const repoPath = gitRoot(opts.cwd ?? process.cwd());
  const config = loadConfig();
  const stored = bindingForRepo(config, repoPath);
  if (!stored) throw new Error('This repository is not bound. Run beads-bridge init first.');
  const local = bindingState(loadState(), stored.bindingId);
  let serverStatus = 'unreachable';
  let serverError: string | null = null;
  try {
    const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
    const binding = await api.getBinding(stored.bindingId);
    serverStatus = binding.lastSyncStatus;
    serverError = binding.lastSyncError;
  } catch (error) {
    serverError = error instanceof Error ? error.message : 'API unreachable';
  }

  const beads = readBeads(repoPath);
  const orphaned = [
    ...new Set([
      ...local.orphanedBeads,
      ...beads.filter((bead) => bead.labels.includes('beads:orphaned')).map((bead) => bead.id),
    ]),
  ];

  const lines = [
    `binding: ${stored.bindingId}`,
    `project: ${stored.projectKey}`,
    `repo: ${stored.repoPath}`,
    `sync mode: ${stored.syncMode}`,
    `last board rev: ${local.lastBoardRev}`,
    `last dolt head: ${local.lastDoltHead ?? 'none'}`,
    `last sync: ${local.lastSyncAt ?? 'never'}`,
    `local error: ${local.lastError ?? 'none'}`,
    `server status: ${serverStatus}`,
    `server error: ${serverError ?? 'none'}`,
    `unresolved assignees: ${local.unresolvedAssignees.join(', ') || 'none'}`,
    `orphaned beads: ${orphaned.join(', ') || 'none'}`,
  ];
  console.log(lines.join('\n'));
  return { local, orphaned, serverStatus };
}
