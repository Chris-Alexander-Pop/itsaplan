import type { OutputFormat } from './config';

// A preset exists because several facts about a CLI have to agree: how its output is read,
// where the session it started is named, how an existing one is resumed, how the task and
// the system prompt reach it, and what it takes to run unattended. Wiring those into a
// shell command by hand can produce a combination that runs but silently never reports a
// session, or one that waits forever for an approval nobody is there to give.
//
// Anything else about the invocation — MCP servers, model, working directory — is the
// operator's, passed through `args` and the `--` tail.

export type PresetName =
  | 'claude'
  | 'codex'
  | 'opencode'
  | 'antigravity'
  | 'copilot'
  | 'pi'
  | 'omp'
  | 'mastracode'
  | 'grok'
  | 'gemini'
  | 'aider'
  | 'goose'
  | 'amp';

export interface InteractiveLaunchOptions {
  sessionId: string | null;
  systemPrompt: string;
  systemFile?: string;
  prompt: string;
  promptFile?: string;
  extraArgs: string[];
  model?: string | null;
  cwd: string;
}

export interface InteractiveLaunchSpec {
  bin: string;
  args: string[];
  promptVia: 'stdin' | 'arg' | 'none';
}

export interface Preset {
  bin: string;
  outputFormat: OutputFormat;
  // A CLI that takes the prompt as an argument gets it after everything else, which is why
  // `tail` exists.
  promptVia: 'stdin' | 'arg';
  // A CLI without a flag for the run's context gets it in front of the task.
  systemPromptFlag?: string;
  // The arguments before the operator's own, given null for a fresh session.
  head: (sessionId: string | null) => string[];
  // The arguments after the operator's own, framing the prompt: a stdin marker, the flag
  // the prompt follows, or `--` so a prompt beginning with a hyphen is read as the task
  // and not as an option.
  tail: string[];
  // Optional interactive TUI launch metadata for local dispatchers that open the harness
  // in a terminal rather than running it headless.
  interactive?: {
    supported: boolean;
    argv: (opts: InteractiveLaunchOptions) => InteractiveLaunchSpec;
  };
}

// Prepends the system prompt to the task when starting a fresh session on a CLI that has
// no dedicated system-prompt flag.
function interactivePrompt(opts: InteractiveLaunchOptions, hasSystemFlag: boolean): string {
  if (!opts.prompt) return '';
  if (hasSystemFlag || !opts.systemPrompt || opts.sessionId != null) return opts.prompt;
  return `${opts.systemPrompt}\n\n${opts.prompt}`;
}

// Keeps a very long prompt out of argv when a file holding it is available.
function shortOrFilePrompt(prompt: string, promptFile?: string, limit = 100_000): string {
  if (promptFile && prompt.length > limit) return `Read the task in ${promptFile} and do it.`;
  return prompt;
}

export const PRESETS: Record<PresetName, Preset> = {
  // stream-json carries the tool calls into the chat, and `session_id` rides on every line
  // of it, including the first. --verbose is required for stream-json under --print, and
  // --permission-mode auto has a classifier review each action, since nobody is there to
  // answer a prompt.
  claude: {
    bin: 'claude',
    outputFormat: 'claude-stream-json',
    promptVia: 'stdin',
    systemPromptFlag: '--append-system-prompt',
    head: (sessionId) => [
      '-p',
      ...(sessionId ? ['--resume', sessionId] : []),
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--permission-mode',
      'auto',
    ],
    tail: [],
    interactive: {
      supported: true,
      argv: (opts) => ({
        bin: 'claude',
        args: [
          ...(opts.sessionId ? ['--resume', opts.sessionId] : []),
          ...(opts.systemPrompt ? ['--append-system-prompt', opts.systemPrompt] : []),
          ...opts.extraArgs,
          ...(opts.model ? ['--model', opts.model] : []),
          ...(opts.prompt ? ['--', opts.prompt] : []),
        ],
        promptVia: opts.prompt ? 'arg' : 'none',
      }),
    },
  },

  // Resuming is a subcommand, and it accepts a narrower set of options than plain `exec` —
  // notably no --sandbox, --cd or --profile. An argument only `exec` takes would break
  // every message after the first, so the sandbox is set through `-c sandbox_mode=…`,
  // which both accept.
  codex: {
    bin: 'codex',
    outputFormat: 'codex-jsonl',
    promptVia: 'stdin',
    head: (sessionId) => [
      ...(sessionId ? ['exec', 'resume', sessionId] : ['exec']),
      '--json',
      '-c',
      'sandbox_mode="workspace-write"',
    ],
    tail: ['-'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'codex',
          args: [
            ...(opts.sessionId ? ['resume', opts.sessionId] : []),
            '-C',
            opts.cwd,
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? ['--', prompt] : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },

  opencode: {
    bin: 'opencode',
    outputFormat: 'opencode-json',
    promptVia: 'arg',
    head: (sessionId) => [
      'run',
      '--format',
      'json',
      ...(sessionId ? ['--session', sessionId] : []),
    ],
    tail: ['--'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'opencode',
          args: [
            opts.cwd,
            ...(opts.sessionId ? ['--session', opts.sessionId] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? [`--prompt=${prompt}`] : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },

  // --conversation resumes the conversation the stream names. --print-timeout is raised
  // well past its five-minute default, so the runner's own timeout is what ends a long
  // task.
  antigravity: {
    bin: 'agy',
    outputFormat: 'antigravity-stream-json',
    promptVia: 'arg',
    head: (sessionId) => [
      ...(sessionId ? ['--conversation', sessionId] : []),
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--print-timeout',
      '24h',
    ],
    tail: ['-p'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'agy',
          args: [
            ...(opts.sessionId ? ['--conversation', opts.sessionId] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? [`--prompt-interactive=${prompt}`] : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },

  // --allow-all-tools is required for a run nobody is watching, and --no-ask-user turns
  // off the tool that would wait for an answer. The json output carries the tool calls,
  // and its closing `result` line names the session, which --session-id resumes. The
  // resume flag has to be this one: -r takes its value only as `-r=<id>`.
  copilot: {
    bin: 'copilot',
    outputFormat: 'copilot-json',
    promptVia: 'arg',
    head: (sessionId) => [
      '--allow-all-tools',
      '--no-ask-user',
      '--output-format',
      'json',
      ...(sessionId ? ['--session-id', sessionId] : []),
    ],
    tail: ['-p'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'copilot',
          args: [
            ...(opts.sessionId ? ['--resume', opts.sessionId] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? (prompt.startsWith('-') ? [`-i=${prompt}`] : ['-i', prompt]) : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },

  // --mode json writes one event per line. The opening `session` line names the id that
  // --session-id resumes. Print mode does not wait for tool approval. The task goes on
  // stdin: pi reads every argument that begins with a hyphen as an option, `--` included.
  pi: {
    bin: 'pi',
    outputFormat: 'pi-json',
    promptVia: 'stdin',
    systemPromptFlag: '--append-system-prompt',
    head: (sessionId) => [
      '-p',
      '--mode',
      'json',
      ...(sessionId ? ['--session-id', sessionId] : []),
    ],
    tail: [],
    interactive: {
      supported: true,
      argv: (opts) => {
        // pi treats any hyphen-prefixed positional arg as a flag even after `--`, so fall
        // back to stdin (or @promptFile) when the prompt starts with a hyphen.
        const hyphenPrompt = opts.prompt.startsWith('-');
        const promptArg = opts.prompt
          ? hyphenPrompt
            ? opts.promptFile
              ? `@${opts.promptFile}`
              : null
            : opts.prompt
          : null;
        return {
          bin: 'pi',
          args: [
            ...(opts.sessionId ? ['--session-id', opts.sessionId] : []),
            ...(opts.systemPrompt ? ['--append-system-prompt', opts.systemPrompt] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(promptArg ? [promptArg] : []),
          ],
          promptVia: !opts.prompt ? 'none' : promptArg ? 'arg' : 'stdin',
        };
      },
    },
  },

  // Same JSON stream as pi. --auto-approve is required: without it a tool waits for a
  // person who is not there. --resume takes the session id the stream named.
  omp: {
    bin: 'omp',
    outputFormat: 'pi-json',
    promptVia: 'arg',
    systemPromptFlag: '--append-system-prompt',
    head: (sessionId) => [
      '-p',
      '--mode',
      'json',
      '--auto-approve',
      ...(sessionId ? ['--resume', sessionId] : []),
    ],
    tail: ['--'],
    interactive: {
      supported: true,
      argv: (opts) => ({
        bin: 'omp',
        args: [
          ...(opts.sessionId ? ['--resume', opts.sessionId] : []),
          ...(opts.systemPrompt ? ['--append-system-prompt', opts.systemPrompt] : []),
          ...opts.extraArgs,
          ...(opts.model ? ['--model', opts.model] : []),
          ...(opts.prompt ? ['--', opts.prompt] : []),
        ],
        promptVia: opts.prompt ? 'arg' : 'none',
      }),
    },
  },

  // --prompt is what runs Mastra Code headless, and `-` makes it read the task from stdin.
  // --permission-mode auto approves each tool and resolves a suspended one, so nothing
  // waits for a person. The stream names a new thread on its thread_created line, and
  // --thread resumes it.
  mastracode: {
    bin: 'mastracode',
    outputFormat: 'mastracode-jsonl',
    promptVia: 'stdin',
    head: (sessionId) => [
      '--output',
      'jsonl',
      '--permission-mode',
      'auto',
      ...(sessionId ? ['--thread', sessionId] : []),
    ],
    tail: ['--prompt', '-'],
    interactive: {
      supported: true,
      argv: (opts) => ({
        bin: 'mastracode',
        args: [
          ...(opts.sessionId ? ['--thread', opts.sessionId] : []),
          ...opts.extraArgs,
          ...(opts.model ? ['--model', opts.model] : []),
        ],
        promptVia: opts.prompt ? 'stdin' : 'none',
      }),
    },
  },

  // Grok Build CLI (`agent`). `-p` runs headless, `--output-format plain` emits readable
  // text, `--permission-mode auto` avoids blocking on approvals, and `--rules` appends the
  // run's context. `--` keeps a hyphen-prefixed prompt from being parsed as an option.
  grok: {
    bin: 'agent',
    outputFormat: 'grok-plain',
    promptVia: 'arg',
    systemPromptFlag: '--rules',
    head: (sessionId) => [
      '-p',
      '--output-format',
      'plain',
      '--permission-mode',
      'auto',
      ...(sessionId ? ['--resume', sessionId] : []),
    ],
    tail: ['--'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const initial = shortOrFilePrompt(opts.prompt, opts.promptFile);
        return {
          bin: 'agent',
          args: [
            '--cwd',
            opts.cwd,
            ...(opts.systemFile
              ? ['--system-prompt-file', opts.systemFile]
              : opts.systemPrompt
                ? ['--rules', opts.systemPrompt]
                : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(opts.sessionId ? ['--resume', opts.sessionId] : []),
            ...(initial ? ['--', initial] : []),
          ],
          promptVia: initial ? 'arg' : 'none',
        };
      },
    },
  },

  // Gemini CLI (`gemini`). `--output-format stream-json` streams init/message/tool/result
  // NDJSON events, `--yolo` approves tool actions unattended, and `--resume` resumes a
  // session by id.
  gemini: {
    bin: 'gemini',
    outputFormat: 'gemini-stream-json',
    promptVia: 'arg',
    head: (sessionId) => [
      '--output-format',
      'stream-json',
      '--yolo',
      ...(sessionId ? ['--resume', sessionId] : []),
    ],
    tail: ['-p'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'gemini',
          args: [
            ...(opts.sessionId ? ['--resume', opts.sessionId] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? [`--prompt-interactive=${prompt}`] : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },

  // Aider (`aider`). Runs headless with `--yes-always --no-auto-commits` and passes the
  // task through `--message`.
  aider: {
    bin: 'aider',
    outputFormat: 'aider-plain',
    promptVia: 'arg',
    head: () => ['--yes-always', '--no-auto-commits'],
    tail: ['--message'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, Boolean(opts.systemFile));
        const messageArg =
          opts.promptFile && prompt.length > 100_000
            ? ['--message-file', opts.promptFile]
            : prompt
              ? [`--message=${prompt}`]
              : [];
        return {
          bin: 'aider',
          args: [
            '--no-auto-commits',
            ...(opts.sessionId ? ['--restore-chat-history'] : []),
            ...(opts.systemFile ? ['--read', opts.systemFile] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...messageArg,
          ],
          promptVia: messageArg.length > 0 ? 'arg' : 'none',
        };
      },
    },
  },

  // Goose (`goose`). Uses `run --no-session` for fresh headless runs or `run --name <id>`
  // for named/resumed runs, with the prompt passed via `--text`.
  goose: {
    bin: 'goose',
    outputFormat: 'goose-plain',
    promptVia: 'arg',
    head: (sessionId) => ['run', ...(sessionId ? ['--name', sessionId] : ['--no-session'])],
    tail: ['--text'],
    interactive: {
      supported: true,
      argv: (opts) => ({
        bin: 'goose',
        args: [
          'session',
          ...(opts.sessionId ? ['--name', opts.sessionId, '--resume'] : []),
          ...opts.extraArgs,
          ...(opts.model ? ['--model', opts.model] : []),
        ],
        promptVia: opts.prompt ? 'stdin' : 'none',
      }),
    },
  },

  // Sourcegraph Amp (`amp`). `-x --stream-json` runs headless with Claude-compatible NDJSON
  // events, and `threads continue <id>` resumes an existing thread.
  amp: {
    bin: 'amp',
    outputFormat: 'amp-stream-json',
    promptVia: 'arg',
    head: (sessionId) => [
      ...(sessionId ? ['threads', 'continue', sessionId] : []),
      '-x',
      '--stream-json',
    ],
    tail: ['--'],
    interactive: {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, false);
        return {
          bin: 'amp',
          args: [
            ...(opts.sessionId ? ['threads', 'continue', opts.sessionId] : []),
            ...opts.extraArgs,
            ...(opts.model ? ['--model', opts.model] : []),
            ...(prompt ? ['--', prompt] : []),
          ],
          promptVia: prompt ? 'arg' : 'none',
        };
      },
    },
  },
};

export const HARNESS_ALIASES: Readonly<Record<string, PresetName>> = {
  agy: 'antigravity',
  agent: 'grok',
  'grok-build': 'grok',
  'claude-code': 'claude',
  'gemini-cli': 'gemini',
  'codex-cli': 'codex',
  'github-copilot': 'copilot',
  'oh-my-pi': 'omp',
  'mastra-code': 'mastracode',
};

export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];

export function isPresetName(value: string): value is PresetName {
  return value in PRESETS;
}

export function resolveHarnessName(cli: string): PresetName | null {
  const normalized = cli.trim().toLowerCase();
  if (!normalized) return null;
  if (isPresetName(normalized)) return normalized;
  return HARNESS_ALIASES[normalized] ?? null;
}

export interface CustomPresetOptions {
  bin: string;
  outputFormat?: OutputFormat;
  promptVia?: 'stdin' | 'arg';
  systemPromptFlag?: string;
  head?: string[] | ((sessionId: string | null) => string[]);
  resumeArgs?: (sessionId: string) => string[];
  tail?: string[];
  interactive?: {
    supported: boolean;
    argv: (opts: InteractiveLaunchOptions) => InteractiveLaunchSpec;
  };
}

// Builds a Preset from a custom CLI template without registering it in PRESETS.
export function createCustomPreset(options: CustomPresetOptions): Preset {
  const baseHead = options.head;
  const resumeArgs = options.resumeArgs;
  return {
    bin: options.bin,
    outputFormat: options.outputFormat ?? 'plain',
    promptVia: options.promptVia ?? 'stdin',
    ...(options.systemPromptFlag ? { systemPromptFlag: options.systemPromptFlag } : {}),
    head: (sessionId) => {
      const prefix =
        typeof baseHead === 'function' ? baseHead(sessionId) : [...(baseHead ?? [])];
      if (sessionId && resumeArgs && typeof baseHead !== 'function') {
        return [...prefix, ...resumeArgs(sessionId)];
      }
      return prefix;
    },
    tail: [...(options.tail ?? [])],
    interactive: options.interactive ?? {
      supported: true,
      argv: (opts) => {
        const prompt = interactivePrompt(opts, Boolean(options.systemPromptFlag));
        const resume = opts.sessionId && resumeArgs ? resumeArgs(opts.sessionId) : [];
        const sys =
          options.systemPromptFlag && opts.systemPrompt
            ? [options.systemPromptFlag, opts.systemPrompt]
            : [];
        const model = opts.model ? ['--model', opts.model] : [];
        const promptVia = options.promptVia ?? 'stdin';
        return {
          bin: options.bin,
          args: [
            ...(typeof baseHead === 'function' ? baseHead(opts.sessionId) : (baseHead ?? [])),
            ...resume,
            ...sys,
            ...opts.extraArgs,
            ...model,
            ...(options.tail ?? []),
            ...(promptVia === 'arg' && prompt ? [prompt] : []),
          ],
          promptVia: prompt ? promptVia : 'none',
        };
      },
    },
  };
}

export function interactiveArgv(
  preset: Preset,
  opts: InteractiveLaunchOptions,
): InteractiveLaunchSpec | null {
  if (!preset.interactive?.supported) return null;
  return preset.interactive.argv(opts);
}

// Without a flag for it, the run's context goes in front of the task, unless the session is
// resumed: it already holds the context then. A flag passes the context on every run.
export function presetPrompt(
  preset: Preset,
  systemPrompt: string,
  prompt: string,
  resumed = false,
): string {
  if (preset.systemPromptFlag || !systemPrompt || resumed) return prompt;
  return `${systemPrompt}\n\n${prompt}`;
}

// A session id the runner hands to a command or reports: letters, digits and `._:-`, starting
// with a letter or a digit, as the server takes it, so it never reads as an option. Any other
// starts a new session.
export function usableSession(id: string | null | undefined): string | null {
  return id != null && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id) ? id : null;
}

// The operator's own arguments sit between what the preset needs in front and what it
// needs last, so a prompt passed as an argument stays at the end, a stdin marker is not
// separated from its command, and a repeated flag overrides the preset's.
export function presetArgv(
  preset: Preset,
  sessionId: string | null,
  systemPrompt: string,
  extraArgs: string[],
  prompt: string,
  model?: string | null,
): string[] {
  return [
    ...preset.head(sessionId),
    ...(preset.systemPromptFlag && systemPrompt ? [preset.systemPromptFlag, systemPrompt] : []),
    ...extraArgs,
    // After the operator's args so a dispatch choice overrides a static --model there.
    ...(model ? ['--model', model] : []),
    ...preset.tail,
    ...(preset.promptVia === 'arg'
      ? [presetPrompt(preset, systemPrompt, prompt, sessionId != null)]
      : []),
  ];
}
