#!/usr/bin/env bun
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { AnswerStream, type ContextUsage } from '../../runner/src/agui.ts'
import {
  Client,
  RequestError,
  type ChatMessage,
  type ExecutionMode,
  type Run,
} from '../../runner/src/client.ts'
import type { OutputFormat, RunnerConfig } from '../../runner/src/config.ts'
import { tail as tailText } from '../../runner/src/cut.ts'
import {
  PRESETS,
  interactiveArgv,
  presetArgv,
  presetPrompt,
  resolveHarnessName,
  type PresetName,
} from '../../runner/src/presets.ts'
import { discoverHarnessModels } from '../../runner/src/models.ts'
import {
  indexCheckouts,
  matchCheckout,
  parseProjects,
  projectKeyFromIssue,
  type Checkout,
  type ConnectedRepo,
  type Match,
} from './repos.ts'
import { prepareIssueBeads, pushIssueBeads } from './beads.ts'

// One dispatcher for this laptop. It claims every run and chat for each External agent
// in dispatch.json, picks the local checkout for that project, and runs that agent's CLI
// either headlessly in the background or interactively in a terminal window.
// A later dev machine can run the same program with its own roots. The plan still owns
// the queue: while an agent has an endpoint URL, claim returns 409 and this process waits.

const HOME = homedir()
const CONFIG_PATH = join(HOME, '.config/flightdeck/dispatch.json')
const STATE_DIR = join(HOME, '.local/state/flightdeck')
const RUNS_DIR = join(STATE_DIR, 'runs')
const TUI_DIR = join(STATE_DIR, 'tui')
const LAUNCH_SH = join(STATE_DIR, 'launch.sh')
const SESSION_ROOT = join(HOME, '.grok/agent-host/sessions')
const CA_PATH = join(HOME, '.config/flightdeck/ca.crt')
const DEFAULT_URL = 'https://100.85.88.36:8443/api' // gitleaks:allow
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g

if (!process.env.NODE_EXTRA_CA_CERTS && existsSync(CA_PATH)) {
  process.env.NODE_EXTRA_CA_CERTS = CA_PATH
}
const gpgSsh = `/run/user/${userInfo().uid}/gnupg/S.gpg-agent.ssh`
if (!process.env.SSH_AUTH_SOCK && existsSync(gpgSsh)) process.env.SSH_AUTH_SOCK = gpgSsh

export type TerminalKind = 'ghostty' | 'tmux' | 'kitty' | 'custom'
export type { ExecutionMode }

export interface DispatchAgent {
  name: string
  apiKey: string
  cli: string
  args: string[]
  extraHarnesses: string[]
}

export interface DispatchConfig {
  url: string
  apiKey: string
  roots: string[]
  cli: string
  extraHarnesses: string[]
  agents: DispatchAgent[]
  args: string[]
  permissionMode: string
  mode: 'watch' | 'tui'
  executionMode: ExecutionMode
  terminal: TerminalKind
  customTerminalCommand?: string[]
  maxParallel: number
  pollIntervalMs: number
  timeoutMs: number
  projects: Record<string, string>
  chatCwd: string
  beadsMode: boolean
}

export interface LaunchPlanJob {
  label: string
  cwd: string
  prompt: string
  systemPrompt: string
  sessionId: string | null
  model: string | null
  harness?: string | null
  executionMode?: ExecutionMode | null
  systemFile?: string
  promptFile?: string
  launcherScript?: string
  // Optional pre-generated UUID for new interactive Grok sessions so tests stay deterministic.
  newSessionId?: string | null
}

export interface TerminalCommand {
  bin: string
  args: string[]
}

export interface LaunchPlan {
  mode: ExecutionMode
  harness: PresetName | null
  bin: string
  args: string[]
  promptVia: 'stdin' | 'arg' | 'none'
  promptText: string
  systemText: string
  outputFormat: OutputFormat
  sessionId: string | null
  terminal: TerminalKind | null
  terminalCommand: TerminalCommand | null
}

interface Launch {
  title: string
  cwd: string
  bin: string
  args: string[]
  promptVia: 'stdin' | 'arg' | 'none'
  promptText: string
  systemText: string
  sessionId: string | null
  model: string | null
  runId: string
  issue: string
  trigger: string
  url: string
  apiKey: string
  terminal: TerminalKind
  terminalCommand: TerminalCommand
}

const TERMINALS: readonly TerminalKind[] = ['ghostty', 'tmux', 'kitty', 'custom']
const ERROR_LIMIT = 2000

const children = new Set<ChildProcess>()
let stopping = false
let inFlight = 0
const heldDirs = new Set<string>()
const jobs = new Set<Promise<void>>()

function log(message: string): void {
  console.log(`[flightdeck-dispatch] ${message}`)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function usableSession(id: string | null | undefined): string | null {
  return id != null && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id) ? id : null
}

function cleanText(text: string): string {
  return text
    .replace(ANSI, '')
    .replace(/^Script started on.*\n?/gm, '')
    .replace(/^Script done on.*\n?/gm, '')
}

function decodeComplete(buf: Buffer): { text: string; bytes: number } {
  let end = buf.length
  while (end > 0 && (buf[end - 1]! & 0xc0) === 0x80) end--
  if (end > 0 && (buf[end - 1] ?? 0) >= 0x80) {
    const lead = buf[end - 1]!
    const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
    if (buf.length - (end - 1) < need) end -= 1
  }
  if (end < 0) end = 0
  return { text: buf.subarray(0, end).toString('utf8'), bytes: end }
}

function clientFor(url: string, apiKey: string): Client {
  const config: RunnerConfig = {
    name: 'laptop',
    url,
    apiKey,
    args: [],
    env: {},
    concurrency: 1,
    pollIntervalMs: 3000,
    timeoutMs: 45 * 60 * 1000,
    outputFormat: 'text',
  }
  return new Client(config)
}

function positive(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

export function normalizeDispatchConfig(
  raw: Record<string, unknown>,
  home: string = HOME,
): DispatchConfig {
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const projects =
    raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects)
      ? Object.fromEntries(
          Object.entries(raw.projects as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {}
  const cli = typeof raw.cli === 'string' && raw.cli.trim() ? raw.cli.trim() : 'agent'
  const extraHarnesses = Array.isArray(raw.extraHarnesses)
    ? raw.extraHarnesses
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim())
    : []
  const agents = Array.isArray(raw.agents)
    ? raw.agents.flatMap((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const row = item as Record<string, unknown>
        const apiKey = typeof row.apiKey === 'string' ? row.apiKey.trim() : ''
        const cli = typeof row.cli === 'string' && row.cli.trim() ? row.cli.trim() : ''
        if (!apiKey || !cli) return []
        const name =
          typeof row.name === 'string' && row.name.trim() ? row.name.trim() : `${cli}-${index + 1}`
        const agentArgs = Array.isArray(row.args)
          ? row.args.filter((arg): arg is string => typeof arg === 'string')
          : []
        const agentExtras = Array.isArray(row.extraHarnesses)
          ? row.extraHarnesses
              .filter((extra): extra is string => typeof extra === 'string' && extra.trim() !== '')
              .map((extra) => extra.trim())
          : []
        return [{ name, apiKey, cli, args: agentArgs, extraHarnesses: agentExtras }]
      })
    : []
  const mode: 'watch' | 'tui' = raw.mode === 'watch' ? 'watch' : 'tui'
  const executionMode: ExecutionMode =
    raw.executionMode === 'headless' || raw.executionMode === 'interactive'
      ? raw.executionMode
      : raw.mode === 'tui' || raw.mode === 'watch'
        ? 'interactive'
        : 'headless'
  const terminal: TerminalKind =
    typeof raw.terminal === 'string' && TERMINALS.includes(raw.terminal as TerminalKind)
      ? (raw.terminal as TerminalKind)
      : 'ghostty'
  const customTerminalCommand = Array.isArray(raw.customTerminalCommand)
    ? raw.customTerminalCommand.filter((item): item is string => typeof item === 'string' && item !== '')
    : undefined
  const resolvedRoots = (roots.length > 0 ? roots : [join(home, 'Engineering')]).map((root) =>
    root === '~' || root.startsWith('~/')
      ? join(home, root === '~' ? '' : root.slice(2))
      : root,
  )
  return {
    url: (typeof raw.url === 'string' && raw.url.trim() ? raw.url : DEFAULT_URL).replace(/\/+$/, ''),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    roots: resolvedRoots,
    cli,
    extraHarnesses,
    agents,
    args: Array.isArray(raw.args) ? raw.args.filter((item): item is string => typeof item === 'string') : [],
    permissionMode:
      typeof raw.permissionMode === 'string' && raw.permissionMode.trim()
        ? raw.permissionMode.trim()
        : 'auto',
    mode,
    executionMode,
    terminal,
    ...(customTerminalCommand && customTerminalCommand.length > 0 ? { customTerminalCommand } : {}),
    maxParallel: positive(raw.maxParallel, 3, 1, 8),
    pollIntervalMs: positive(raw.pollIntervalMs, 3000, 1000, 60_000),
    timeoutMs: positive(raw.timeoutMs, 45 * 60 * 1000, 60_000, 6 * 60 * 60 * 1000),
    projects,
    chatCwd:
      typeof raw.chatCwd === 'string' && raw.chatCwd.trim()
        ? raw.chatCwd.trim()
        : resolvedRoots[0] ?? home,
    beadsMode: raw.beadsMode === true,
  }
}

export function dispatchAgents(config: DispatchConfig): DispatchAgent[] {
  if (config.agents.length > 0) return config.agents.filter((agent) => agent.apiKey)
  if (!config.apiKey) return []
  return [
    {
      name: config.cli,
      apiKey: config.apiKey,
      cli: config.cli,
      args: config.args,
      extraHarnesses: config.extraHarnesses,
    },
  ]
}

export function configForAgent(config: DispatchConfig, agent: DispatchAgent): DispatchConfig {
  return {
    ...config,
    apiKey: agent.apiKey,
    cli: agent.cli,
    args: agent.args.length > 0 ? agent.args : config.args,
    extraHarnesses: agent.extraHarnesses,
  }
}

async function loadConfig(): Promise<DispatchConfig> {
  await mkdir(join(HOME, '.config/flightdeck'), { recursive: true, mode: 0o700 })
  let raw: Record<string, unknown> = {}
  try {
    raw = JSON.parse(await readFile(CONFIG_PATH, 'utf8')) as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const fresh = {
      url: DEFAULT_URL,
      apiKey: '',
      roots: [join(HOME, 'Engineering')],
      cli: 'agent',
      args: [],
      permissionMode: 'auto',
      executionMode: 'headless',
      terminal: 'ghostty',
      maxParallel: 3,
      projects: {},
      note: 'Create an External agent in It\'s a Plan, add it to the projects you dispatch, and paste its key into apiKey. This file is read on every poll.',
    }
    await writeFile(CONFIG_PATH, `${JSON.stringify(fresh, null, 2)}\n`, { mode: 0o600 })
    raw = fresh
  }
  return normalizeDispatchConfig(raw, HOME)
}

let checkouts: Checkout[] = []
let indexedAt = 0
let indexedCount = -1

async function checkoutsFor(roots: string[], force = false): Promise<Checkout[]> {
  if (!force && checkouts.length > 0 && Date.now() - indexedAt < 120_000) return checkouts
  checkouts = await indexCheckouts(roots)
  indexedAt = Date.now()
  if (checkouts.length !== indexedCount) {
    indexedCount = checkouts.length
    log(`indexed ${checkouts.length} git checkouts under ${roots.join(', ')}`)
  }
  return checkouts
}

async function connectedRepos(
  config: DispatchConfig,
  key: string,
): Promise<ConnectedRepo[]> {
  try {
    const response = await fetch(`${config.url}/projects/${encodeURIComponent(key)}/repositories`, {
      headers: { 'x-api-key': config.apiKey },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      log(`project ${key} repositories returned ${response.status}`)
      return []
    }
    const body = (await response.json()) as unknown
    if (!Array.isArray(body)) return []
    return body.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as { fullName?: unknown; webUrl?: unknown }
      if (typeof row.fullName !== 'string' || typeof row.webUrl !== 'string') return []
      return [{ fullName: row.fullName, webUrl: row.webUrl }]
    })
  } catch (error) {
    log(`project ${key} repositories: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}

async function trustCheckout(path: string): Promise<void> {
  const store = join(HOME, '.grok/trusted_folders.toml')
  let text = ''
  try {
    text = await readFile(store, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const header = `[folders.${JSON.stringify(path)}]`
  if (text.includes(header)) return
  const block = `${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${header}\ntrusted = true\ndecided_at = ${Math.floor(Date.now() / 1000)}\n`
  await writeFile(store, text + block, { mode: 0o600 })
}

async function resolveCheckout(
  config: DispatchConfig,
  systemPrompt: string,
  issueIdentifier: string | null,
  required: boolean,
): Promise<Match> {
  const projects = parseProjects(systemPrompt)
  const issueKey = projectKeyFromIssue(issueIdentifier)
  const project = projects.find((item) => item.key.toLowerCase() === issueKey?.toLowerCase()) ?? projects[0]
  if (!required && projects.length !== 1 && !issueKey) return { ok: true, path: config.chatCwd }
  const key = project?.key ?? issueKey
  if (!key) return { ok: false, error: 'This run does not name a project.' }
  const repos = config.apiKey ? await connectedRepos(config, key) : []
  const attempt = async (force: boolean): Promise<Match> =>
    matchCheckout({
      key,
      name: project?.name,
      repos,
      checkouts: await checkoutsFor(config.roots, force),
      overrides: config.projects,
      home: HOME,
      roots: config.roots,
    })
  let match = await attempt(false)
  if (!match.ok) match = await attempt(true)
  if (!match.ok) return match
  try {
    await stat(match.path)
  } catch {
    return { ok: false, error: `Checkout does not exist: ${match.path}` }
  }
  return match
}

export function resolveExecutionMode(
  config: Pick<DispatchConfig, 'executionMode'>,
  job: { executionMode?: ExecutionMode | null },
): ExecutionMode {
  if (job.executionMode === 'headless' || job.executionMode === 'interactive') {
    return job.executionMode
  }
  return config.executionMode
}

export function buildTerminalCommand(
  terminal: TerminalKind,
  opts: {
    title: string
    cwd: string
    script: string
    customTerminalCommand?: string[]
  },
): TerminalCommand {
  const safeTitle = opts.title.replace(/[\r\n"]/g, ' ')
  if (terminal === 'tmux') {
    return {
      bin: 'tmux',
      args: ['new-window', '-n', safeTitle, '-c', opts.cwd, opts.script],
    }
  }
  if (terminal === 'kitty') {
    return {
      bin: 'kitty',
      args: ['--title', safeTitle, '--directory', opts.cwd, opts.script],
    }
  }
  if (terminal === 'custom' && opts.customTerminalCommand && opts.customTerminalCommand.length > 0) {
    const [rawBin, ...rawArgs] = opts.customTerminalCommand
    const replace = (token: string) =>
      token
        .replaceAll('{title}', safeTitle)
        .replaceAll('{cwd}', opts.cwd)
        .replaceAll('{script}', opts.script)
    const mappedArgs = rawArgs.map(replace)
    const injectedScript = rawArgs.some((arg) => arg.includes('{script}'))
    return {
      bin: replace(rawBin!),
      args: injectedScript ? mappedArgs : [...mappedArgs, opts.script],
    }
  }
  return {
    bin: 'ghostty',
    args: [
      '--gtk-single-instance=false',
      '--wait-after-command=true',
      `--title=${safeTitle}`,
      `--working-directory=${opts.cwd}`,
      '-e',
      opts.script,
    ],
  }
}

export function parseQualifiedModel(
  model: string | null | undefined,
): { harness: PresetName | null; model: string | null } {
  const trimmed = typeof model === 'string' ? model.trim() : ''
  if (!trimmed) return { harness: null, model: null }
  const colon = trimmed.indexOf(':')
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon).trim()
    const rest = trimmed.slice(colon + 1).trim()
    const resolved = resolveHarnessName(prefix)
    if (resolved) {
      return {
        harness: resolved,
        model: !rest || rest === 'default' ? null : rest,
      }
    }
  }
  return { harness: null, model: trimmed }
}

export function resolveLaunchPlan(
  config: Pick<
    DispatchConfig,
    'cli' | 'args' | 'executionMode' | 'terminal' | 'customTerminalCommand'
  >,
  job: LaunchPlanJob,
): LaunchPlan {
  const effectiveMode = resolveExecutionMode(config, job)
  const parsedModel = parseQualifiedModel(job.model)
  const explicitHarness = job.harness?.trim()
  const rawCli = explicitHarness || parsedModel.harness || config.cli
  const harness = resolveHarnessName(rawCli)
  const effectiveModel = parsedModel.model
  const primaryHarness = resolveHarnessName(config.cli)
  const extraArgs = !harness || harness === primaryHarness ? config.args : []
  const systemText = job.systemPrompt
  const sessionId = usableSession(job.sessionId)
  const terminal = effectiveMode === 'interactive' ? config.terminal : null
  const terminalCommand =
    effectiveMode === 'interactive'
      ? buildTerminalCommand(config.terminal, {
          title: job.label,
          cwd: job.cwd,
          script: job.launcherScript ?? LAUNCH_SH,
          customTerminalCommand: config.customTerminalCommand,
        })
      : null

  if (!harness) {
    return {
      mode: effectiveMode,
      harness: null,
      bin: rawCli,
      args: [...config.args],
      promptVia: 'stdin',
      promptText: job.prompt,
      systemText,
      outputFormat: 'text',
      sessionId,
      terminal,
      terminalCommand,
    }
  }

  const preset = PRESETS[harness]

  if (effectiveMode === 'headless') {
    return {
      mode: 'headless',
      harness,
      bin: preset.bin,
      args: presetArgv(preset, sessionId, systemText, extraArgs, job.prompt, effectiveModel),
      promptVia: preset.promptVia === 'stdin' ? 'stdin' : 'none',
      promptText:
        preset.promptVia === 'stdin'
          ? presetPrompt(preset, systemText, job.prompt, sessionId != null)
          : '',
      systemText,
      outputFormat: preset.outputFormat,
      sessionId,
      terminal: null,
      terminalCommand: null,
    }
  }

  const spec = interactiveArgv(preset, {
    sessionId,
    systemPrompt: systemText,
    systemFile: job.systemFile,
    prompt: job.prompt,
    promptFile: job.promptFile,
    extraArgs,
    model: effectiveModel,
    cwd: job.cwd,
  })
  if (!spec) {
    return {
      mode: 'interactive',
      harness,
      bin: preset.bin,
      args: presetArgv(preset, sessionId, systemText, extraArgs, job.prompt, effectiveModel),
      promptVia: preset.promptVia === 'stdin' ? 'stdin' : 'none',
      promptText:
        preset.promptVia === 'stdin'
          ? presetPrompt(preset, systemText, job.prompt, sessionId != null)
          : '',
      systemText,
      outputFormat: 'text',
      sessionId,
      terminal,
      terminalCommand,
    }
  }

  let effectiveSession = sessionId
  const args = [...spec.args]
  if (harness === 'grok' && !sessionId && job.newSessionId) {
    const marker = args.indexOf('--')
    const sessionArgs = ['--session-id', job.newSessionId]
    if (marker === -1) args.push(...sessionArgs)
    else args.splice(marker, 0, ...sessionArgs)
    effectiveSession = usableSession(job.newSessionId)
  }

  return {
    mode: 'interactive',
    harness,
    bin: spec.bin,
    args,
    promptVia: spec.promptVia,
    promptText: spec.promptVia === 'stdin' ? job.prompt : '',
    systemText,
    outputFormat: 'text',
    sessionId: effectiveSession,
    terminal,
    terminalCommand,
  }
}

async function ensureLauncher(): Promise<void> {
  await mkdir(RUNS_DIR, { recursive: true, mode: 0o700 })
  const script = `#!/bin/bash
set -u
printf '\\n  %s\\n  %s\\n\\n' "$FLIGHTDECK_TITLE" "$FLIGHTDECK_CWD"
status=0
script -qefc "$FLIGHTDECK_RUNNER" "$FLIGHTDECK_LOG" || status=$?
printf '%s\\n' "$status" > "$FLIGHTDECK_STATUS"
exit "$status"
`
  await writeFile(LAUNCH_SH, script, { mode: 0o700 })
}

async function pruneRuns(): Promise<void> {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
  let entries
  try {
    entries = await readdir(RUNS_DIR, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(RUNS_DIR, entry.name)
    try {
      const info = await stat(path)
      if (info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true })
    } catch {
      // A run directory can disappear while it is pruned.
    }
  }
}

function killChild(child: ChildProcess): void {
  if (child.pid == null) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // Already gone.
    }
  }
}

async function openTerminal(launch: Launch): Promise<{
  child: ChildProcess
  statusPath: string
  logPath: string
  exited: () => number | null
}> {
  const dir = join(RUNS_DIR, launch.runId)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const promptFile = join(dir, 'prompt.txt')
  const systemFile = join(dir, 'system.txt')
  const runner = join(dir, 'run.sh')
  const logPath = join(dir, 'terminal.log')
  const statusPath = join(dir, 'status')
  await writeFile(promptFile, launch.promptText, { mode: 0o600 })
  await writeFile(systemFile, launch.systemText, { mode: 0o600 })
  const command = [launch.bin, ...launch.args].map(shellQuote).join(' ')
  const input = launch.promptVia === 'stdin' ? ` < ${shellQuote(promptFile)}` : ''
  await writeFile(
    runner,
    `#!/bin/bash\nset -u\ncd ${shellQuote(launch.cwd)} || exit 1\nexec ${command}${input}\n`,
    { mode: 0o700 },
  )
  const child = spawn(launch.terminalCommand.bin, launch.terminalCommand.args, {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      FLIGHTDECK_URL: launch.url,
      FLIGHTDECK_API_KEY: launch.apiKey,
      FLIGHTDECK_RUN_ID: launch.runId,
      FLIGHTDECK_ISSUE: launch.issue,
      FLIGHTDECK_TRIGGER: launch.trigger,
      ...(launch.model ? { FLIGHTDECK_MODEL: launch.model } : {}),
      FLIGHTDECK_TITLE: launch.title,
      FLIGHTDECK_CWD: launch.cwd,
      FLIGHTDECK_LOG: logPath,
      FLIGHTDECK_STATUS: statusPath,
      FLIGHTDECK_RUNNER: runner,
    },
  })
  children.add(child)
  let exitCode: number | null = null
  child.on('error', () => {
    exitCode = 1
  })
  child.on('exit', (code) => {
    exitCode = code ?? 1
    children.delete(child)
  })
  child.unref()
  return { child, statusPath, logPath, exited: () => exitCode }
}

async function readNew(path: string, sent: { text: string }): Promise<string> {
  try {
    const buf = await readFile(path)
    const decoded = decodeComplete(buf)
    if (decoded.text.startsWith(sent.text)) {
      const chunk = decoded.text.slice(sent.text.length)
      sent.text = decoded.text
      return chunk
    }
    return ''
  } catch {
    return ''
  }
}

async function waitForTerminal(
  opened: { child: ChildProcess; statusPath: string; logPath: string; exited: () => number | null },
  timeoutMs: number,
  onText: (chunk: string) => void,
  beat: () => Promise<boolean>,
  tick?: () => Promise<void>,
): Promise<{ code: number; canceled: boolean; error?: string }> {
  const started = Date.now()
  let lastBeat = started
  const sent = { text: '' }
  while (!stopping) {
    const chunk = cleanText(await readNew(opened.logPath, sent))
    if (chunk) onText(chunk)
    if (tick) await tick()
    try {
      const status = (await readFile(opened.statusPath, 'utf8')).trim()
      if (status !== '') {
        const tail = cleanText(await readNew(opened.logPath, sent))
        if (tail) onText(tail)
        const code = Number(status)
        return { code: Number.isFinite(code) ? code : 1, canceled: false }
      }
    } catch {
      // The agent has not exited yet.
    }
    const sawExit = opened.exited()
    if (sawExit !== null) {
      await sleep(300)
      try {
        const status = (await readFile(opened.statusPath, 'utf8')).trim()
        const code = Number(status)
        if (status !== '' && Number.isFinite(code)) return { code, canceled: false }
      } catch {
        // The window closed before the script wrote a status.
      }
      return { code: sawExit, canceled: false, error: 'The terminal closed before the agent finished' }
    }
    if (Date.now() - lastBeat > 30_000) {
      lastBeat = Date.now()
      if (await beat()) return { code: 1, canceled: true }
    }
    if (Date.now() - started > timeoutMs) {
      killChild(opened.child)
      return { code: 1, canceled: false, error: `Timed out after ${timeoutMs}ms` }
    }
    await sleep(400)
  }
  killChild(opened.child)
  return { code: 1, canceled: false, error: 'Dispatcher stopped' }
}

async function sessionTurnCount(sessionId: string): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(join(SESSION_ROOT, sessionId, 'usage.json'), 'utf8')) as {
      session?: { turnCount?: unknown }
    }
    return typeof raw.session?.turnCount === 'number' ? raw.session.turnCount : 0
  } catch {
    return 0
  }
}

async function readTurn(runId: string): Promise<{ event: string; text: string } | null> {
  try {
    const raw = JSON.parse(await readFile(join(RUNS_DIR, runId, 'turn.json'), 'utf8')) as {
      event?: unknown
      text?: unknown
    }
    return {
      event: typeof raw.event === 'string' ? raw.event : '',
      text: typeof raw.text === 'string' ? raw.text : '',
    }
  } catch {
    return null
  }
}

async function lastTurnSummary(sessionId: string): Promise<string> {
  try {
    return (await readFile(join(SESSION_ROOT, sessionId, 'grok-last-turn-summary'), 'utf8')).trim()
  } catch {
    return ''
  }
}

async function waitForTui(
  opened: { child: ChildProcess; statusPath: string; exited: () => number | null },
  sessionId: string,
  runId: string,
  timeoutMs: number,
  beat: () => Promise<boolean>,
): Promise<{ code: number; canceled: boolean; error?: string; text: string }> {
  const started = Date.now()
  let lastBeat = started
  let sawTurnAt = 0
  while (!stopping) {
    const turn = await readTurn(runId)
    const turns = await sessionTurnCount(sessionId)
    if (turns >= 1 && sawTurnAt === 0) sawTurnAt = Date.now()
    if (turn || (sawTurnAt > 0 && Date.now() - sawTurnAt > 2000)) {
      const text = turn?.text || (await lastTurnSummary(sessionId))
      const event = turn?.event ?? ''
      if (event === 'stop_failure' || event === 'stop_cancelled') {
        return { code: 1, canceled: false, error: text || 'The Grok turn did not finish', text }
      }
      return { code: 0, canceled: false, text }
    }
    try {
      const status = (await readFile(opened.statusPath, 'utf8')).trim()
      if (status !== '') {
        const code = Number(status)
        const text = (await readTurn(runId))?.text || (await lastTurnSummary(sessionId))
        return {
          code: Number.isFinite(code) ? code : 1,
          canceled: false,
          text,
          ...(code === 0 ? {} : { error: `The agent exited with ${code}` }),
        }
      }
    } catch {
      // The agent is still in the window.
    }
    const sawExit = opened.exited()
    if (sawExit !== null) {
      return {
        code: sawExit,
        canceled: false,
        text: (await readTurn(runId))?.text || '',
        error: 'The terminal closed before the Grok turn finished',
      }
    }
    if (Date.now() - lastBeat > 30_000) {
      lastBeat = Date.now()
      if (await beat()) return { code: 1, canceled: true, text: '' }
    }
    if (Date.now() - started > timeoutMs) {
      return { code: 1, canceled: false, text: '', error: `Timed out after ${timeoutMs}ms` }
    }
    await sleep(400)
  }
  return { code: 1, canceled: false, text: '', error: 'Dispatcher stopped' }
}

async function holdDirectory(path: string, beat: () => Promise<boolean>): Promise<boolean> {
  while (heldDirs.has(path)) {
    if (stopping) return false
    if (await beat()) return false
    await sleep(1000)
  }
  heldDirs.add(path)
  return true
}

function track(work: Promise<void>): void {
  jobs.add(work)
  void work.finally(() => jobs.delete(work))
}

async function dispatchRun(config: DispatchConfig, client: Client, run: Run): Promise<void> {
  const label = run.issueIdentifier ?? `run ${run.id}`
  const beat = () => client.heartbeat(run.id, run.traceEvents ? run.attempts : undefined)
  const effectiveMode = resolveExecutionMode(config, { executionMode: run.executionMode })
  const harnessName = resolveHarnessName(run.harness?.trim() || config.cli)
  try {
    const resolved = await resolveCheckout(config, run.systemPrompt, run.issueIdentifier, true)
    if (!resolved.ok) {
      log(`${label}: ${resolved.error.split('\n')[0]}`)
      if (effectiveMode === 'interactive') {
        await openErrorWindow(config, label, config.chatCwd, resolved.error)
      }
      await client.report(run.id, {
        status: 'failed',
        error: resolved.error,
        ...(run.traceEvents ? { attempt: run.attempts } : {}),
      })
      return
    }
    if (!(await holdDirectory(resolved.path, beat))) return
    try {
      if (effectiveMode === 'interactive' && harnessName === 'grok') {
        await trustCheckout(resolved.path)
      }
      const beads = config.beadsMode
        ? prepareIssueBeads({
            cwd: resolved.path,
            issueId: run.issueId,
            issueIdentifier: run.issueIdentifier,
            prompt: run.prompt,
            systemPrompt: run.systemPrompt,
            actor: harnessName ?? config.cli,
          })
        : null
      await runAgent(config, client, {
        kind: 'run',
        label,
        cwd: resolved.path,
        prompt: beads?.prompt ?? run.prompt,
        systemPrompt: beads?.systemPrompt ?? run.systemPrompt,
        sessionId: usableSession(run.sessionId),
        model: run.model ?? null,
        harness: run.harness ?? null,
        executionMode: run.executionMode ?? null,
        thinkingEvents: run.thinkingEvents ?? false,
        usageEvents: run.usageEvents ?? false,
        runId: `run-${run.id}-${run.attempts}`,
        issue: run.issueIdentifier ?? '',
        trigger: run.trigger,
        timeoutMs: config.timeoutMs,
        beat,
        finish: async (outcome) => {
          if (outcome.canceled) return
          let status = outcome.status
          let error = outcome.error
          if (beads && status === 'success') {
            try {
              pushIssueBeads(beads.cwd)
            } catch (pushError) {
              status = 'failed'
              error = pushError instanceof Error ? pushError.message : String(pushError)
            }
          }
          const body = {
            status,
            output: outcome.output,
            ...(error ? { error } : {}),
            ...(run.traceEvents ? { attempt: run.attempts } : {}),
            ...(outcome.sessionId ? { sessionId: outcome.sessionId } : {}),
            ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
          }
          await client.report(run.id, body)
        },
        events: run.traceEvents
          ? async (offset, events, sessionId) =>
              client.runEvents(run, offset, events, sessionId)
          : null,
        threadId: `run-${run.id}`,
        streamId: String(run.id),
      })
    } finally {
      heldDirs.delete(resolved.path)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log(`${label}: ${message}`)
    try {
      await client.report(run.id, {
        status: 'failed',
        error: message,
        ...(run.traceEvents ? { attempt: run.attempts } : {}),
      })
    } catch (reportError) {
      log(`${label}: could not report failure: ${reportError instanceof Error ? reportError.message : String(reportError)}`)
    }
  }
}

async function dispatchChat(config: DispatchConfig, client: Client, message: ChatMessage): Promise<void> {
  const label = `chat ${message.id}`
  const beat = () => client.chatHeartbeat(message)
  try {
    const resolved = await resolveCheckout(config, message.systemPrompt, null, false)
    const cwd = resolved.ok ? resolved.path : config.chatCwd
    if (!(await holdDirectory(cwd, beat))) return
    try {
      const effectiveMode = resolveExecutionMode(config, {
        executionMode: message.executionMode ?? null,
      })
      const parsedModel = parseQualifiedModel(message.model)
      const harnessName = resolveHarnessName(
        message.harness?.trim() || parsedModel.harness || config.cli,
      )
      if (effectiveMode === 'interactive' && harnessName === 'grok') {
        await trustCheckout(cwd)
      }
      await runAgent(config, client, {
        kind: 'chat',
        label,
        cwd,
        prompt: message.prompt,
        systemPrompt: message.systemPrompt,
        sessionId: usableSession(message.sessionId),
        model: message.model ?? null,
        harness: message.harness ?? null,
        executionMode: message.executionMode ?? null,
        thinkingEvents: false,
        usageEvents: message.usageEvents ?? false,
        runId: `chat-${message.id}-${message.attempts ?? 1}`,
        issue: '',
        trigger: 'chat',
        timeoutMs: config.timeoutMs,
        beat,
        finish: async (outcome) => {
          if (outcome.canceled) return
          await client.chatResult(message, {
            status: outcome.status,
            ...(outcome.error ? { error: outcome.error } : {}),
            ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
          })
        },
        events: async (offset, events, sessionId) =>
          client.chatEvents(message, offset, events, sessionId),
        threadId: message.threadId,
        streamId: String(message.id),
      })
    } finally {
      heldDirs.delete(cwd)
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log(`${label}: ${text}`)
    try {
      await client.chatResult(message, { status: 'failed', error: text })
    } catch (reportError) {
      log(`${label}: could not report failure: ${reportError instanceof Error ? reportError.message : String(reportError)}`)
    }
  }
}

interface ActiveJob {
  kind: 'run' | 'chat'
  label: string
  cwd: string
  prompt: string
  systemPrompt: string
  sessionId: string | null
  model: string | null
  harness: string | null
  executionMode: ExecutionMode | null
  thinkingEvents: boolean
  usageEvents: boolean
  runId: string
  issue: string
  trigger: string
  timeoutMs: number
  threadId: string
  streamId: string
  beat: () => Promise<boolean>
  events:
    | ((offset: number, events: Parameters<Client['runEvents']>[2], sessionId?: string) => Promise<boolean>)
    | null
  finish: (outcome: {
    status: 'success' | 'failed'
    output: string
    error?: string
    sessionId: string | null
    usage?: ContextUsage | null
    canceled: boolean
  }) => Promise<void>
}

async function runHeadless(
  config: DispatchConfig,
  job: ActiveJob,
  plan: LaunchPlan,
): Promise<void> {
  log(`${job.label}: running headless (${plan.harness ?? plan.bin}) in ${job.cwd}`)
  let offset = 0
  let reportedSession: string | null = plan.sessionId
  let sessionSent = false
  const stream = new AnswerStream(
    plan.outputFormat,
    job.threadId,
    job.streamId,
    async (events) => {
      if (!job.events) return
      const currentSession = usableSession(stream.startedSession() ?? reportedSession)
      const session = sessionSent ? undefined : (currentSession ?? undefined)
      if (await job.events(offset, events, session)) throw new Canceled()
      if (session) {
        reportedSession = session
        sessionSent = true
      }
      offset += events.length
    },
    { thinking: job.thinkingEvents, usage: job.usageEvents },
  )

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FLIGHTDECK_URL: config.url,
    FLIGHTDECK_API_KEY: config.apiKey,
    FLIGHTDECK_RUN_ID: job.runId,
    FLIGHTDECK_ISSUE: job.issue,
    FLIGHTDECK_TRIGGER: job.trigger,
    FLIGHTDECK_EXECUTION_MODE: 'headless',
    FLIGHTDECK_TIMEOUT_MS: String(job.timeoutMs),
    ...(job.model ? { FLIGHTDECK_MODEL: job.model } : {}),
  }

  const child = spawn(plan.bin, plan.args, {
    cwd: job.cwd,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  children.add(child)

  let stderr = ''
  let timedOut = false
  let canceled = false
  let abortError: unknown = null

  const stopChild = () => {
    killChild(child)
  }

  const timeoutTimer = setTimeout(() => {
    timedOut = true
    stopChild()
  }, job.timeoutMs)

  const heartbeatTimer = setInterval(() => {
    void (async () => {
      try {
        if (await job.beat()) {
          canceled = true
          stopChild()
          return
        }
        await stream.flush()
      } catch (error) {
        if (error instanceof Canceled) {
          canceled = true
          stopChild()
        } else {
          abortError = error
        }
      }
    })()
  }, 15_000)

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    stream.write(chunk)
  })
  child.stderr?.on('data', (chunk: string) => {
    stderr = tailText(stderr + chunk, ERROR_LIMIT)
  })
  child.stdin?.on('error', () => {})
  if (plan.promptVia === 'stdin') child.stdin?.end(plan.promptText)
  else child.stdin?.end()

  let code: number | null = null
  let signal: string | null = null
  try {
    ;({ code, signal } = await new Promise<{ code: number | null; signal: string | null }>(
      (resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }))
      },
    ))
  } catch (error) {
    abortError = error
  } finally {
    clearTimeout(timeoutTimer)
    clearInterval(heartbeatTimer)
    children.delete(child)
  }

  const finalSession = usableSession(stream.startedSession() ?? reportedSession)

  if (canceled || stopping) {
    log(`${job.label}: stopped`)
    await job.finish({
      status: 'failed',
      output: '',
      sessionId: finalSession,
      canceled: true,
    })
    return
  }

  const failed = abortError != null || code !== 0
  const error =
    abortError != null
      ? abortError instanceof Error
        ? abortError.message
        : String(abortError)
      : timedOut
        ? `Timed out after ${job.timeoutMs}ms`
        : failed
          ? stderr.trim() || (signal ? `Command killed by ${signal}` : `Command exited with ${code}`)
          : undefined

  try {
    if (failed) await stream.fail(error ?? 'The agent failed')
    else await stream.finish()
  } catch (uploadError) {
    if (uploadError instanceof Canceled) {
      log(`${job.label}: stopped`)
      return
    }
    log(
      `${job.label}: transcript upload failed: ${uploadError instanceof Error ? uploadError.message : String(uploadError)}`,
    )
  }

  const usage = stream.contextUsage()
  log(`${job.label}: ${failed ? `failed${error ? ` — ${error}` : ''}` : 'finished'}`)
  await job.finish({
    status: failed ? 'failed' : 'success',
    output: stream.answer(),
    ...(error ? { error } : {}),
    sessionId: usableSession(stream.startedSession() ?? finalSession),
    ...(usage !== undefined ? { usage } : {}),
    canceled: false,
  })
}

async function runInteractive(
  config: DispatchConfig,
  job: ActiveJob,
  plan: LaunchPlan,
): Promise<void> {
  const reportedSession = usableSession(plan.sessionId)
  const launch: Launch = {
    title: job.label,
    cwd: job.cwd,
    bin: plan.bin,
    args: plan.args,
    promptVia: plan.promptVia,
    promptText: plan.promptText,
    systemText: plan.systemText,
    sessionId: reportedSession,
    model: job.model,
    runId: job.runId,
    issue: job.issue,
    trigger: job.trigger,
    url: config.url,
    apiKey: config.apiKey,
    terminal: plan.terminal ?? config.terminal,
    terminalCommand:
      plan.terminalCommand ??
      buildTerminalCommand(config.terminal, {
        title: job.label,
        cwd: job.cwd,
        script: LAUNCH_SH,
        customTerminalCommand: config.customTerminalCommand,
      }),
  }
  log(`${job.label}: opening ${launch.terminal} terminal (${plan.harness ?? plan.bin}) in ${job.cwd}`)
  const opened = await openTerminal(launch)
  let offset = 0
  let reported = false
  const stream = new AnswerStream(
    'text',
    job.threadId,
    job.streamId,
    async (events) => {
      if (!job.events) return
      const session = reported ? undefined : (reportedSession ?? undefined)
      if (await job.events(offset, events, session)) throw new Canceled()
      if (session) reported = true
      offset += events.length
    },
    {},
  )
  stream.write(`Opened ${plan.harness ?? plan.bin} in ${launch.terminal} (${job.cwd})\n`)
  const tui = plan.harness === 'grok' && reportedSession != null
  if (tui) {
    await mkdir(TUI_DIR, { recursive: true, mode: 0o700 })
    await writeFile(join(TUI_DIR, reportedSession), `${job.runId}\n`, { mode: 0o600 })
  }
  let outcome: { code: number; canceled: boolean; error?: string; text?: string }
  try {
    outcome = tui
      ? await waitForTui(opened, reportedSession, job.runId, job.timeoutMs, job.beat)
      : await waitForTerminal(
          opened,
          job.timeoutMs,
          (chunk) => stream.write(chunk),
          job.beat,
          async () => {
            try {
              await stream.flush()
            } catch (error) {
              if (error instanceof Canceled) throw error
            }
          },
        )
    if (tui && outcome.text) stream.write(`${outcome.text}\n`)
  } catch (error) {
    if (!(error instanceof Canceled)) throw error
    killChild(opened.child)
    log(`${job.label}: stopped`)
    return
  }
  if (tui && reportedSession) await rm(join(TUI_DIR, reportedSession), { force: true })
  if (outcome.canceled) {
    killChild(opened.child)
    log(`${job.label}: stopped`)
    await job.finish({
      status: 'failed',
      output: '',
      sessionId: reportedSession,
      canceled: true,
    })
    return
  }
  const failed = outcome.code !== 0
  const error = outcome.error ?? (failed ? `The agent exited with ${outcome.code}` : undefined)
  try {
    if (failed) await stream.fail(error ?? 'The agent failed')
    else await stream.finish()
  } catch (uploadError) {
    if (!(uploadError instanceof Canceled)) {
      log(`${job.label}: transcript upload failed: ${uploadError instanceof Error ? uploadError.message : String(uploadError)}`)
    }
  }
  log(`${job.label}: ${failed ? `failed${error ? ` — ${error}` : ''}` : 'finished'}`)
  await job.finish({
    status: failed ? 'failed' : 'success',
    output: stream.answer(),
    ...(error ? { error } : {}),
    sessionId: reportedSession,
    canceled: false,
  })
}

async function runAgent(config: DispatchConfig, _client: Client, job: ActiveJob): Promise<void> {
  const systemText = `${job.systemPrompt}\n\n## This laptop\nYou are running in ${job.cwd}.\n`
  const runDir = join(RUNS_DIR, job.runId)
  const promptFile = join(runDir, 'prompt.txt')
  const systemFile = join(runDir, 'system.txt')
  const plan = resolveLaunchPlan(config, {
    label: job.label,
    cwd: job.cwd,
    prompt: job.prompt,
    systemPrompt: systemText,
    sessionId: job.sessionId,
    model: job.model,
    harness: job.harness,
    executionMode: job.executionMode,
    systemFile,
    promptFile,
    launcherScript: LAUNCH_SH,
    newSessionId: job.sessionId ? null : randomUUID(),
  })
  if (plan.mode === 'headless') {
    await runHeadless(config, job, plan)
    return
  }
  await runInteractive(config, job, plan)
}

class Canceled extends Error {}

async function openErrorWindow(
  config: Pick<DispatchConfig, 'terminal' | 'customTerminalCommand'>,
  title: string,
  cwd: string,
  message: string,
): Promise<void> {
  await ensureLauncher()
  let directory = cwd
  try {
    await stat(directory)
  } catch {
    directory = HOME
  }
  const dir = join(RUNS_DIR, `error-${Date.now()}`)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const runner = join(dir, 'run.sh')
  const logPath = join(dir, 'terminal.log')
  const statusPath = join(dir, 'status')
  await writeFile(runner, `#!/bin/bash\nprintf '%s\\n' ${shellQuote(message)}\n`, { mode: 0o700 })
  const cmd = buildTerminalCommand(config.terminal, {
    title,
    cwd: directory,
    script: LAUNCH_SH,
    customTerminalCommand: config.customTerminalCommand,
  })
  const child = spawn(cmd.bin, cmd.args, {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      FLIGHTDECK_TITLE: title,
      FLIGHTDECK_CWD: directory,
      FLIGHTDECK_LOG: logPath,
      FLIGHTDECK_STATUS: statusPath,
      FLIGHTDECK_RUNNER: runner,
    },
  })
  children.add(child)
  child.on('exit', () => children.delete(child))
  child.unref()
}

const catalogPublishedAt = new Map<string, number>()
const catalogMissLogged = new Set<string>()

export async function collectCatalogModels(
  cli: string,
  extraHarnesses: string[] = [],
  discover: (tool: string) => Promise<string[] | null> = discoverHarnessModels,
): Promise<string[] | null> {
  const primary = await discover(cli)
  const combined: string[] = []
  const seen = new Set<string>()
  const push = (id: string) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    combined.push(id)
  }
  if (primary) {
    for (const model of primary) push(model)
  }
  const primaryResolved = resolveHarnessName(cli)
  for (const extra of extraHarnesses) {
    const label = extra.trim()
    if (!label) continue
    const resolved = resolveHarnessName(label)
    if (resolved && resolved === primaryResolved) continue
    const extraModels = await discover(label)
    if (extraModels && extraModels.length > 0) {
      push(`${label}:default`)
      for (const model of extraModels) {
        push(`${label}:${model}`)
      }
    } else if (resolved) {
      push(`${label}:default`)
    }
  }
  return combined.length > 0 ? combined : null
}

async function publishCatalog(
  client: Client,
  key: string,
  cli: string,
  extraHarnesses: string[] = [],
): Promise<void> {
  const publishedAt = catalogPublishedAt.get(key) ?? 0
  if (Date.now() - publishedAt < 5 * 60_000) return
  try {
    const models = await collectCatalogModels(cli, extraHarnesses)
    if (models == null) return
    await client.publishModels(models)
    catalogPublishedAt.set(key, Date.now())
    catalogMissLogged.delete(key)
  } catch (error) {
    if (error instanceof RequestError && (error.status === 404 || error.status === 405)) {
      if (!catalogMissLogged.has(key)) {
        catalogMissLogged.add(key)
        log('this plan cannot take a model catalog yet')
      }
      catalogPublishedAt.set(key, Date.now())
      return
    }
    log(`model catalog: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function claimLoop(
  kind: 'run' | 'chat',
  agentName: string,
  take: (client: Client) => Promise<Run | ChatMessage | null>,
  start: (config: DispatchConfig, client: Client, item: Run | ChatMessage) => Promise<void>,
): Promise<void> {
  let announced = ''
  let refused = ''
  while (!stopping) {
    let config: DispatchConfig
    try {
      config = await loadConfig()
    } catch (error) {
      log(`config: ${error instanceof Error ? error.message : String(error)}`)
      await sleep(5000)
      continue
    }
    const agent = dispatchAgents(config).find((item) => item.name === agentName)
    if (!agent) {
      await sleep(5000)
      continue
    }
    const agentConfig = configForAgent(config, agent)
    const state = `on:${agentConfig.url}:${agentConfig.cli}:${agentConfig.executionMode}`
    if (kind === 'run' && announced !== state) {
      announced = state
      log(
        `polling ${agentConfig.url} as ${agent.name} with ${agentConfig.cli} (${agentConfig.executionMode}${agentConfig.executionMode === 'interactive' ? ` via ${agentConfig.terminal}` : ''}), up to ${agentConfig.maxParallel} parallel`,
      )
    }
    if (inFlight >= agentConfig.maxParallel) {
      await sleep(400)
      continue
    }
    const client = clientFor(agentConfig.url, agentConfig.apiKey)
    try {
      if (kind === 'run') {
        await publishCatalog(
          client,
          `${agentConfig.url}:${agentConfig.apiKey}:${agentConfig.cli}:${agentConfig.extraHarnesses.join(',')}`,
          agentConfig.cli,
          agentConfig.extraHarnesses,
        )
      }
      const item = await take(client)
      if (!item) {
        if (kind === 'run') await sleep(agentConfig.pollIntervalMs)
        continue
      }
      inFlight++
      track(
        start(agentConfig, client, item).finally(() => {
          inFlight--
        }),
      )
    } catch (error) {
      if (error instanceof RequestError && (error.status === 401 || error.status === 403)) {
        if (refused !== agentConfig.apiKey) {
          refused = agentConfig.apiKey
          log(`the API key for ${agent.name} was refused (${error.status}). Paste a new key into ${CONFIG_PATH}`)
        }
        await sleep(15_000)
        continue
      }
      if (error instanceof RequestError && error.status === 409) {
        if (refused !== `endpoint:${agentConfig.apiKey}`) {
          refused = `endpoint:${agentConfig.apiKey}`
          log(`${agent.name} receives work at an endpoint. Clear Connection → Endpoint so this laptop can claim it.`)
        }
        await sleep(15_000)
        continue
      }
      if (kind === 'chat' && error instanceof RequestError && error.status === 404) {
        log('this plan has no chat feed')
        return
      }
      log(`${kind} claim for ${agent.name} failed: ${error instanceof Error ? error.message : String(error)}`)
      await sleep(5000)
    }
  }
}

async function demo(): Promise<void> {
  await ensureLauncher()
  const config = await loadConfig()
  const cwd = join(HOME, 'Engineering/flightdeck')
  const title = "Flightdeck dispatch check"
  const opened = await openTerminal({
    title,
    cwd,
    bin: '/bin/echo',
    args: ['Dispatch check OK. This window closes itself.'],
    promptVia: 'none',
    promptText: '',
    systemText: '',
    sessionId: null,
    model: null,
    runId: `demo-${Date.now()}`,
    issue: '',
    trigger: 'demo',
    url: config.url,
    apiKey: config.apiKey,
    terminal: config.terminal,
    terminalCommand: buildTerminalCommand(config.terminal, {
      title,
      cwd,
      script: LAUNCH_SH,
      customTerminalCommand: config.customTerminalCommand,
    }),
  })
  const result = await waitForTerminal(opened, 20_000, () => {}, async () => false)
  killChild(opened.child)
  log(`demo terminal exited ${result.code}${result.error ? ` (${result.error})` : ''}`)
  if (result.code !== 0) process.exitCode = 1
}

async function showIndex(): Promise<void> {
  const config = await loadConfig()
  const found = await indexCheckouts(config.roots)
  log(`${found.length} git checkouts`)
  for (const checkout of found) {
    console.log(`${checkout.path}${checkout.remotes.length ? `  ${checkout.remotes.join(' ')}` : ''}`)
  }
}

async function shutdown(): Promise<void> {
  if (stopping) return
  stopping = true
  log('stopping')
  for (const child of children) killChild(child)
  await Promise.race([Promise.all(jobs), sleep(8000)])
  process.exit(0)
}

async function main(): Promise<void> {
  if (process.argv.includes('--index')) {
    await showIndex()
    return
  }
  if (process.argv.includes('--demo')) {
    await demo()
    return
  }
  await ensureLauncher()
  await pruneRuns()
  const config = await loadConfig()
  try {
    const health = await fetch(`${config.url}/`, { signal: AbortSignal.timeout(8000) })
    log(health.ok ? `plan API reachable at ${config.url}` : `plan API returned ${health.status}`)
  } catch (error) {
    log(`plan API: ${error instanceof Error ? error.message : String(error)}`)
  }
  await checkoutsFor(config.roots, true)
  process.on('SIGTERM', () => void shutdown())
  process.on('SIGINT', () => void shutdown())
  const started = new Set<string>()
  let waitingLogged = false
  while (!stopping) {
    let current: DispatchConfig
    try {
      current = await loadConfig()
    } catch (error) {
      log(`config: ${error instanceof Error ? error.message : String(error)}`)
      await sleep(5000)
      continue
    }
    const agents = dispatchAgents(current)
    if (agents.length === 0) {
      if (!waitingLogged) {
        waitingLogged = true
        log(
          `waiting for an External agent key in ${CONFIG_PATH}. Create the agent under Settings → AI agents, add it to each project you dispatch, and paste the key into apiKey.`,
        )
      }
      await sleep(5000)
      continue
    }
    waitingLogged = false
    for (const agent of agents) {
      if (started.has(agent.name)) continue
      started.add(agent.name)
      track(
        claimLoop('run', agent.name, (client) => client.claim(), (cfg, client, item) =>
          dispatchRun(cfg, client, item as Run),
        ),
      )
      track(
        claimLoop('chat', agent.name, (client) => client.claimChat(), (cfg, client, item) =>
          dispatchChat(cfg, client, item as ChatMessage),
        ),
      )
    }
    await sleep(5000)
  }
}

if (import.meta.main) {
  await main()
}
