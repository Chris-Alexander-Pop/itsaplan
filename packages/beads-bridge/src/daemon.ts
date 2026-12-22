import { PlanApi, type FetchLike } from './api';
import { readDoltHead } from './bd';
import { apiKeyOf, loadConfig } from './config';
import { gitRoot } from './git';
import { scanGitTelemetry } from './scan';
import { bindingState, loadState } from './state';
import { syncRepo } from './sync';

export async function runDaemon(
  opts: { fetchImpl?: FetchLike; once?: boolean; cwd?: string } = {},
) {
  const interval = Number(process.env.BEADS_BRIDGE_POLL_MS ?? 5000);
  const tick = async () => {
    const config = loadConfig();
    const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
    const state = loadState();
    const only = opts.cwd ? gitRoot(opts.cwd) : null;
    const bindings = only
      ? config.bindings.filter((binding) => binding.repoPath === only)
      : config.bindings;
    for (const binding of bindings) {
      const local = bindingState(state, binding.bindingId);
      try {
        await scanGitTelemetry({ cwd: binding.repoPath, fetchImpl: opts.fetchImpl });
        const head = readDoltHead(binding.repoPath);
        const rev = await api.boardRev(binding.projectId);
        if (local.lastDoltHead === head && local.lastBoardRev === rev && !local.lastError) {
          continue;
        }
        await syncRepo({ cwd: binding.repoPath, fetchImpl: opts.fetchImpl });
      } catch (error) {
        console.error(
          `beads-bridge daemon: ${binding.repoPath}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  };

  await tick();
  if (opts.once) return;
  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      void tick();
    }, interval);
    const stop = () => {
      clearInterval(timer);
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}
