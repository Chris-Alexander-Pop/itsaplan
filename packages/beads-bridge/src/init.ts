import { hostname } from 'node:os';
import { upsertAgentsContract } from './agents-md';
import { PlanApi, type FetchLike } from './api';
import { ensureBeadsRepo } from './bd';
import { apiKeyOf, loadConfig, saveConfig, upsertStoredBinding } from './config';
import { displayNameOf, gitRoot, repoKeyOf } from './git';
import { syncRepo } from './sync';

export type InitOptions = {
  cwd?: string;
  projectKey: string;
  seedTypes?: boolean;
  syncMode?: string;
  fetchImpl?: FetchLike;
};

export async function initRepo(opts: InitOptions) {
  const repoPath = gitRoot(opts.cwd ?? process.cwd());
  ensureBeadsRepo(repoPath);
  const config = loadConfig();
  const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
  const binding = await api.upsertBinding({
    projectKey: opts.projectKey,
    repoKey: repoKeyOf(repoPath),
    displayName: displayNameOf(repoPath),
    hostname: hostname(),
    localPath: repoPath,
    syncMode: opts.syncMode ?? 'bidirectional',
    seedTypes: opts.seedTypes !== false,
  });
  saveConfig(
    upsertStoredBinding(
      { ...config, apiUrl: config.apiUrl },
      {
        bindingId: binding.id,
        projectId: binding.projectId,
        projectKey: binding.projectKey,
        repoKey: binding.repoKey,
        repoPath,
        syncMode: binding.syncMode,
      },
    ),
  );
  upsertAgentsContract(repoPath);
  await syncRepo({ cwd: repoPath, fetchImpl: opts.fetchImpl, force: true });
  return binding;
}
