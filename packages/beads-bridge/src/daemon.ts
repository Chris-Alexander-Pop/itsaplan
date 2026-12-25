import { hostname } from 'node:os';
import { PlanApi, type FetchLike } from './api';
import { readDoltHead } from './bd';
import { apiKeyOf, loadConfig } from './config';
import { gitRoot } from './git';
import { syncMultigitSnapshot } from './multigit';
import { executeRemoteGitCommand } from './remote-git';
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
        try {
          await syncMultigitSnapshot({ cwd: binding.repoPath, fetchImpl: opts.fetchImpl });
        } catch (error) {
          console.error(
            `beads-bridge daemon multigit: ${binding.repoPath}: ${error instanceof Error ? error.message : error}`,
          );
        }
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

    if (config.remoteGitEnabled === true) {
      try {
        const machineId = hostname();
        const commands = await api.pollRemoteGitCommands(machineId);
        for (const cmd of commands) {
          const configuredBinding = config.bindings.find(
            (binding) => binding.bindingId === cmd.repoBindingId,
          );
          if (!configuredBinding) {
            await api.reportRemoteGitResult(cmd.id, {
              status: 'rejected',
              stdout: '',
              stderr: `Repository binding ${cmd.repoBindingId} is not bound on this machine`,
              exitCode: null,
            });
            continue;
          }
          if (only && configuredBinding.repoPath !== only) {
            continue;
          }
          const result = executeRemoteGitCommand(configuredBinding.repoPath, {
            id: cmd.id,
            action: cmd.action,
            payload: cmd.payload,
          });
          await api.reportRemoteGitResult(cmd.id, result);
          try {
            await syncMultigitSnapshot({
              cwd: configuredBinding.repoPath,
              fetchImpl: opts.fetchImpl,
              machineId,
              force: true,
            });
          } catch (error) {
            console.error(
              `beads-bridge daemon multigit (post remote-git): ${configuredBinding.repoPath}: ${error instanceof Error ? error.message : error}`,
            );
          }
        }
      } catch (error) {
        console.error(
          `beads-bridge daemon remote-git: ${error instanceof Error ? error.message : error}`,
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
