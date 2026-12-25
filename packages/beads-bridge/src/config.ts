import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { configDir, configPath } from './paths';

export type StoredBinding = {
  bindingId: number;
  projectId: number;
  projectKey: string;
  repoKey: string;
  repoPath: string;
  syncMode: string;
};

export type BridgeConfig = {
  apiUrl: string;
  apiKey?: string;
  remoteGitEnabled?: boolean;
  bindings: StoredBinding[];
};

const DEFAULT_API_URL = 'http://localhost:3000';

export function loadConfig(): BridgeConfig {
  const path = configPath();
  if (!existsSync(path)) {
    return {
      apiUrl: process.env.FLIGHTDECK_API_URL ?? DEFAULT_API_URL,
      remoteGitEnabled: false,
      bindings: [],
    };
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as BridgeConfig;
  return {
    apiUrl: process.env.FLIGHTDECK_API_URL ?? parsed.apiUrl ?? DEFAULT_API_URL,
    apiKey: parsed.apiKey,
    remoteGitEnabled: parsed.remoteGitEnabled === true,
    bindings: parsed.bindings ?? [],
  };
}

export function saveConfig(config: BridgeConfig): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const path = configPath();
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function apiKeyOf(config: BridgeConfig): string {
  const key = process.env.FLIGHTDECK_API_KEY ?? config.apiKey;
  if (!key) {
    throw new Error(
      "Missing Flightdeck API key. Set FLIGHTDECK_API_KEY or store it in the 0600 config file.",
    );
  }
  return key;
}

export function upsertStoredBinding(config: BridgeConfig, binding: StoredBinding): BridgeConfig {
  const bindings = config.bindings.filter(
    (item) => item.bindingId !== binding.bindingId && item.repoPath !== binding.repoPath,
  );
  bindings.push(binding);
  return { ...config, bindings };
}

export function bindingForRepo(config: BridgeConfig, repoPath: string): StoredBinding | undefined {
  return config.bindings.find((item) => item.repoPath === repoPath);
}
