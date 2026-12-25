import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PRESETS, PRESET_NAMES, resolveHarnessName, type PresetName } from './presets';

// Asks the configured tool for the models it can start right now. A failed or
// missing list command returns null so a previous catalog is left alone. An empty
// successful list is a real catalog: the tool answered, and it named none.

const LIST_TIMEOUT_MS = 20_000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/+@~-]*$/;
const ANSI = /\u001b\[[0-9;]*m/g;

export type HarnessTool =
  | PresetName
  | 'agent'
  | 'agy'
  | 'claude-code'
  | 'gemini-cli'
  | 'codex-cli'
  | 'github-copilot'
  | 'oh-my-pi'
  | 'mastra-code';

export interface InstalledHarness {
  id: PresetName;
  bin: string;
  available: boolean;
  supportsInteractive: boolean;
  models?: string[];
}

export interface DiscoverHarnessesOptions {
  which?: (bin: string) => boolean;
  includeModels?: boolean;
}

interface ListCommand {
  bin: string;
  args: string[];
}

export function listCommandFor(tool: string): ListCommand | null {
  const name = resolveHarnessName(tool);
  if (!name) return null;
  switch (name) {
    case 'grok':
      return { bin: PRESETS.grok.bin, args: ['models'] };
    case 'omp':
      return { bin: PRESETS.omp.bin, args: ['models', '--json'] };
    case 'antigravity':
      return { bin: PRESETS.antigravity.bin, args: ['models'] };
    case 'opencode':
      return { bin: PRESETS.opencode.bin, args: ['models'] };
    case 'pi':
      return { bin: PRESETS.pi.bin, args: ['--list-models'] };
    case 'codex':
      return { bin: PRESETS.codex.bin, args: ['debug', 'models'] };
    case 'aider':
      return { bin: PRESETS.aider.bin, args: ['--list-models', ''] };
    // These tools have no stable non-interactive list command. A typed model id
    // still works, and a dispatch passes --model.
    case 'claude':
    case 'copilot':
    case 'mastracode':
    case 'gemini':
    case 'goose':
    case 'amp':
      return null;
  }
}

export function parseHarnessModels(text: string): string[] {
  const trimmed = text.replace(ANSI, '').trim();
  if (!trimmed) return [];
  const fromJson = parseJsonModels(trimmed);
  if (fromJson) return fromJson;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of trimmed.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('┌') || line.startsWith('│') || line.startsWith('├') || line.startsWith('└')) {
      continue;
    }
    const id = modelIdFromLine(line);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseJsonModels(text: string): string[] | null {
  const start = text.search(/[\[{]/);
  if (start === -1) return null;
  try {
    return collectJsonModels(JSON.parse(text.slice(start)));
  } catch {
    return null;
  }
}

function collectJsonModels(value: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const take = (id: unknown) => {
    if (typeof id !== 'string') return;
    const trimmed = id.trim();
    if (!MODEL_ID.test(trimmed) || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  const walk = (node: unknown) => {
    if (typeof node === 'string') {
      take(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const row = node as Record<string, unknown>;
    if (row.visibility != null && row.visibility !== 'list') return;
    const named = row.selector ?? row.slug ?? row.value ?? row.id ?? row.model;
    if (typeof named === 'string') take(named);
    else if (Array.isArray(row.models)) walk(row.models);
    else if (Array.isArray(row.data)) walk(row.data);
  };
  walk(value);
  return out;
}

function modelIdFromLine(line: string): string | null {
  const bullet = line.match(/^[-*•]\s+(\S+)/);
  if (bullet) return cleanId(bullet[1]!);
  if (line.includes('\t')) return cleanId(line.split('\t')[0]!);
  const parts = line.split(/\s+/);
  const token = parts[0] ?? '';
  // A bare id, or provider/model. A sentence such as a status line is not a model.
  if (parts.length === 1 || token.includes('/')) return cleanId(token);
  return null;
}

function cleanId(value: string): string | null {
  const id = value.replace(/[,:]$/, '').replace(/\s*\(default\)\s*$/i, '').trim();
  return MODEL_ID.test(id) ? id : null;
}

export async function discoverHarnessModels(tool: string): Promise<string[] | null> {
  const command = listCommandFor(tool);
  if (!command) return null;
  const output = await runList(command.bin, command.args);
  if (output == null) return null;
  return parseHarnessModels(output);
}

function defaultWhich(bin: string): boolean {
  const pathEnv = process.env.PATH ?? '';
  if (!pathEnv) return false;
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
      : [''];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${bin}${ext}`);
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        // Keep searching PATH.
      }
    }
  }
  return false;
}

export async function discoverInstalledHarnesses(
  opts: DiscoverHarnessesOptions = {},
): Promise<InstalledHarness[]> {
  const which = opts.which ?? defaultWhich;
  const results: InstalledHarness[] = [];
  for (const id of PRESET_NAMES) {
    const preset = PRESETS[id];
    const available = which(preset.bin);
    const entry: InstalledHarness = {
      id,
      bin: preset.bin,
      available,
      supportsInteractive: Boolean(preset.interactive?.supported),
    };
    if (available && opts.includeModels) {
      const models = await discoverHarnessModels(id);
      if (models) entry.models = models;
    }
    results.push(entry);
  }
  return results;
}

function runList(bin: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, LIST_TIMEOUT_MS);
    const take = (chunk: Buffer) => {
      out += chunk.toString('utf8');
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) resolve(null);
      else resolve(out);
    });
  });
}
