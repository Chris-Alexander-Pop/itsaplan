import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stateDir, statePath } from './paths';

export type BindingState = {
  lastBoardRev: string;
  lastDoltHead: string | null;
  lastError: string | null;
  lastSyncAt: string | null;
  lastRemoteHashes: Record<string, string>;
  unresolvedAssignees: string[];
  orphanedBeads: string[];
};

export type BridgeState = Record<string, BindingState>;

export function emptyBindingState(): BindingState {
  return {
    lastBoardRev: '0',
    lastDoltHead: null,
    lastError: null,
    lastSyncAt: null,
    lastRemoteHashes: {},
    unresolvedAssignees: [],
    orphanedBeads: [],
  };
}

export function loadState(): BridgeState {
  const path = statePath();
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as BridgeState;
}

export function saveState(state: BridgeState): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  writeFileSync(statePath(), `${JSON.stringify(state, null, 2)}\n`);
}

export function bindingState(state: BridgeState, bindingId: number): BindingState {
  return { ...emptyBindingState(), ...(state[String(bindingId)] ?? {}) };
}

export function writeBindingState(
  state: BridgeState,
  bindingId: number,
  patch: Partial<BindingState>,
): BridgeState {
  const next = {
    ...state,
    [String(bindingId)]: { ...bindingState(state, bindingId), ...patch },
  };
  saveState(next);
  return next;
}
