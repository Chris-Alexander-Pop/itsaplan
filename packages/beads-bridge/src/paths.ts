import { homedir } from 'node:os';
import { join } from 'node:path';

export function configDir(): string {
  return process.env.BEADS_BRIDGE_CONFIG_DIR ?? join(homedir(), '.config', 'beads-bridge');
}

export function stateDir(): string {
  return process.env.BEADS_BRIDGE_STATE_DIR ?? join(homedir(), '.local', 'state', 'beads-bridge');
}

export function configPath(): string {
  return join(configDir(), 'config.json');
}

export function statePath(): string {
  return join(stateDir(), 'state.json');
}
