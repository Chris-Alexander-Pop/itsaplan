import { describe, it, expect } from 'bun:test';
import {
  PRESETS,
  PRESET_NAMES,
  createCustomPreset,
  interactiveArgv,
  presetArgv,
  presetPrompt,
  resolveHarnessName,
  usableSession,
} from '../presets';

// The preset is what makes a session survive between messages, so the argument it builds
// for each CLI is pinned here: getting the resume spelling wrong is silent — the command
// runs, it just starts over every time.

describe('preset arguments', () => {
  it('starts Claude Code without a session and resumes the one it is given', () => {
    const fresh = presetArgv(PRESETS.claude, null, 'context', [], 'do it');
    expect(fresh).not.toContain('--resume');
    expect(fresh).toContain('--output-format');

    const resumed = presetArgv(PRESETS.claude, 'abc-123', 'context', [], 'do it');
    expect(resumed.slice(0, 3)).toEqual(['-p', '--resume', 'abc-123']);
    expect(resumed).toContain('--append-system-prompt');
  });

  it('puts the context in front of the task only in a session it starts', () => {
    expect(presetPrompt(PRESETS.codex, 'context', 'do it')).toBe('context\n\ndo it');
    expect(presetPrompt(PRESETS.codex, 'context', 'do it', true)).toBe('do it');
  });

  it("puts Codex's resume in front, as the subcommand it is, and keeps the stdin marker last", () => {
    const fresh = presetArgv(PRESETS.codex, null, '', [], 'do it');
    expect(fresh[0]).toBe('exec');
    expect(fresh.at(-1)).toBe('-');

    const resumed = presetArgv(PRESETS.codex, '01a0', '', ['--model', 'gpt-5'], 'do it');
    expect(resumed.slice(0, 3)).toEqual(['exec', 'resume', '01a0']);
    expect(resumed.at(-1)).toBe('-');
    // The operator's own arguments sit before the marker, never after it.
    expect(resumed.indexOf('--model')).toBeLessThan(resumed.length - 1);
  });

  it('gives opencode the task as the last argument, behind --, after the session flag', () => {
    const argv = presetArgv(PRESETS.opencode, 'ses_1', '', [], 'do it');
    expect(argv).toContain('--session');
    expect(argv.slice(-2)).toEqual(['--', 'do it']);
  });

  it('resumes an Antigravity conversation and keeps the task behind -p', () => {
    const fresh = presetArgv(PRESETS.antigravity, null, '', [], 'do it');
    expect(fresh).not.toContain('--conversation');
    expect(fresh.at(-2)).toBe('-p');

    const resumed = presetArgv(PRESETS.antigravity, 'c3b6', '', [], 'do it');
    expect(resumed.slice(0, 2)).toEqual(['--conversation', 'c3b6']);
    expect(resumed.at(-1)).toBe('do it');
  });

  it('resumes a Copilot session by id, keeping the task behind -p', () => {
    const fresh = presetArgv(PRESETS.copilot, null, '', [], 'do it');
    expect(fresh).not.toContain('--session-id');
    expect(fresh.at(-2)).toBe('-p');

    const resumed = presetArgv(PRESETS.copilot, 'c66bf000', '', [], 'do it');
    expect(resumed.slice(-4)).toEqual(['--session-id', 'c66bf000', '-p', 'do it']);
  });

  it('prints through pi json mode and resumes by session id, task on stdin', () => {
    const fresh = presetArgv(PRESETS.pi, null, 'context', [], 'do it');
    expect(fresh.slice(0, 3)).toEqual(['-p', '--mode', 'json']);
    expect(fresh).not.toContain('--session-id');
    expect(fresh).toContain('--append-system-prompt');
    expect(fresh).not.toContain('do it');

    const resumed = presetArgv(PRESETS.pi, 'sess-9', '', [], 'do it');
    expect(resumed).toEqual(['-p', '--mode', 'json', '--session-id', 'sess-9']);
  });

  it('runs Mastra Code headless with the task on stdin and resumes a thread by id', () => {
    const fresh = presetArgv(PRESETS.mastracode, null, 'context', ['--model', 'x/y'], 'do it');
    expect(fresh).not.toContain('--thread');
    expect(fresh).not.toContain('do it');
    expect(fresh.slice(-2)).toEqual(['--prompt', '-']);

    const resumed = presetArgv(PRESETS.mastracode, 'ee394567', '', [], 'do it');
    expect(resumed).toEqual([
      '--output',
      'jsonl',
      '--permission-mode',
      'auto',
      '--thread',
      'ee394567',
      '--prompt',
      '-',
    ]);
  });

  it('prints through omp json mode unattended and resumes with --resume', () => {
    const fresh = presetArgv(PRESETS.omp, null, '', [], 'do it');
    expect(fresh).toContain('--auto-approve');
    expect(fresh).not.toContain('--resume');
    expect(fresh.slice(-2)).toEqual(['--', 'do it']);

    const resumed = presetArgv(PRESETS.omp, '01a0c317', 'context', [], 'do it');
    expect(resumed.slice(0, 6)).toEqual([
      '-p',
      '--mode',
      'json',
      '--auto-approve',
      '--resume',
      '01a0c317',
    ]);
    expect(resumed).toContain('--append-system-prompt');
    expect(resumed.slice(-2)).toEqual(['--', 'do it']);
  });

  it('runs Grok headless with plain output, auto approval, rules flag, and resumes with --resume', () => {
    const fresh = presetArgv(PRESETS.grok, null, 'rules text', [], 'do it');
    expect(fresh).toEqual([
      '-p',
      '--output-format',
      'plain',
      '--permission-mode',
      'auto',
      '--rules',
      'rules text',
      '--',
      'do it',
    ]);

    const resumed = presetArgv(PRESETS.grok, 'grok-sess-1', '', [], 'follow up', 'grok-4.7');
    expect(resumed).toEqual([
      '-p',
      '--output-format',
      'plain',
      '--permission-mode',
      'auto',
      '--resume',
      'grok-sess-1',
      '--model',
      'grok-4.7',
      '--',
      'follow up',
    ]);
    expect(PRESETS.grok.bin).toBe('agent');
    expect(PRESETS.grok.outputFormat).toBe('grok-plain');
  });

  it('runs Gemini CLI headless with stream-json, yolo, and resumes with --resume', () => {
    const fresh = presetArgv(PRESETS.gemini, null, 'context', [], 'do it');
    expect(fresh).toEqual([
      '--output-format',
      'stream-json',
      '--yolo',
      '-p',
      'context\n\ndo it',
    ]);

    const resumed = presetArgv(PRESETS.gemini, 'gem-123', 'context', [], 'next', 'gemini-2.5-pro');
    expect(resumed).toEqual([
      '--output-format',
      'stream-json',
      '--yolo',
      '--resume',
      'gem-123',
      '--model',
      'gemini-2.5-pro',
      '-p',
      'next',
    ]);
    expect(PRESETS.gemini.outputFormat).toBe('gemini-stream-json');
  });

  it('runs Aider headless with --yes-always --no-auto-commits and --message', () => {
    const argv = presetArgv(PRESETS.aider, null, 'context', ['--dark-mode'], 'fix bug', 'gpt-5');
    expect(argv).toEqual([
      '--yes-always',
      '--no-auto-commits',
      '--dark-mode',
      '--model',
      'gpt-5',
      '--message',
      'context\n\nfix bug',
    ]);
    expect(PRESETS.aider.outputFormat).toBe('aider-plain');
  });

  it('runs Goose headless with run --no-session / --name and --text', () => {
    const fresh = presetArgv(PRESETS.goose, null, '', [], 'ship it');
    expect(fresh).toEqual(['run', '--no-session', '--text', 'ship it']);

    const resumed = presetArgv(PRESETS.goose, 'issue-42', '', [], 'continue', 'claude-sonnet');
    expect(resumed).toEqual([
      'run',
      '--name',
      'issue-42',
      '--model',
      'claude-sonnet',
      '--text',
      'continue',
    ]);
    expect(PRESETS.goose.outputFormat).toBe('goose-plain');
  });

  it('runs Amp headless with -x --stream-json and resumes threads', () => {
    const fresh = presetArgv(PRESETS.amp, null, '', [], 'refactor');
    expect(fresh).toEqual(['-x', '--stream-json', '--', 'refactor']);

    const resumed = presetArgv(PRESETS.amp, 'T-99', '', [], 'keep going', 'sonnet');
    expect(resumed).toEqual([
      'threads',
      'continue',
      'T-99',
      '-x',
      '--stream-json',
      '--model',
      'sonnet',
      '--',
      'keep going',
    ]);
    expect(PRESETS.amp.outputFormat).toBe('amp-stream-json');
  });

  // A member's message reaches the CLI on stdin or behind what keeps it from being read as
  // an option, so one beginning with a hyphen stays the task.
  it('never leaves a message where the CLI reads it as an option', () => {
    const message = '--version';
    for (const preset of Object.values(PRESETS)) {
      const argv = presetArgv(preset, 'sess', '', [], message);
      if (preset.promptVia === 'stdin') expect(argv).not.toContain(message);
      else expect(['--', '-p', '--message', '--text']).toContain(argv.at(-2) ?? '');
    }
  });

  it('passes the chosen model after the operator arguments and before the prompt marker', () => {
    const argv = presetArgv(PRESETS.codex, null, '', ['--model', 'old'], 'do it', 'gpt-5');
    expect(argv.indexOf('gpt-5')).toBeGreaterThan(argv.indexOf('old'));
    expect(argv.at(-1)).toBe('-');
    const open = presetArgv(PRESETS.opencode, null, '', [], 'do it', 'anthropic/claude-sonnet-4-5');
    expect(open.slice(-4)).toEqual(['--model', 'anthropic/claude-sonnet-4-5', '--', 'do it']);
  });

  it("appends the operator's arguments after the preset's, so a repeated flag wins", () => {
    const argv = presetArgv(PRESETS.claude, null, '', ['--permission-mode', 'plan'], 'do it');
    expect(argv.lastIndexOf('--permission-mode')).toBeGreaterThan(
      argv.indexOf('--permission-mode'),
    );
    expect(argv.at(-1)).toBe('plan');
  });

  it('passes the system prompt by flag where there is one and in front of the task otherwise', () => {
    const claude = presetArgv(PRESETS.claude, null, 'context', [], 'do it');
    expect(claude).toContain('--append-system-prompt');
    expect(claude).toContain('context');
    expect(presetPrompt(PRESETS.claude, 'context', 'do it')).toBe('do it');

    expect(presetPrompt(PRESETS.codex, 'context', 'do it')).toBe('context\n\ndo it');
    expect(presetArgv(PRESETS.opencode, null, 'context', [], 'do it').at(-1)).toBe(
      'context\n\ndo it',
    );
  });

  it('leaves the task alone on a resumed session, where the context is already held', () => {
    expect(presetPrompt(PRESETS.codex, '', 'do it')).toBe('do it');
    expect(presetArgv(PRESETS.claude, 'abc', '', [], 'do it')).not.toContain(
      '--append-system-prompt',
    );
  });
});

describe('usableSession', () => {
  it('keeps the session ids the formats name and drops one that reads as an option', () => {
    expect(usableSession('0199a213-81c0-7800-8aa1-bbab2a035a53')).toBe(
      '0199a213-81c0-7800-8aa1-bbab2a035a53',
    );
    expect(usableSession('ses_2b1c9f')).toBe('ses_2b1c9f');
    expect(usableSession('--dangerously-skip-permissions')).toBeNull();
    expect(usableSession('a b')).toBeNull();
    expect(usableSession(null)).toBeNull();
  });
});

describe('resolveHarnessName', () => {
  it('resolves canonical names and aliases case-insensitively', () => {
    expect(resolveHarnessName('agy')).toBe('antigravity');
    expect(resolveHarnessName('agent')).toBe('grok');
    expect(resolveHarnessName('grok-build')).toBe('grok');
    expect(resolveHarnessName('claude-code')).toBe('claude');
    expect(resolveHarnessName('gemini-cli')).toBe('gemini');
    expect(resolveHarnessName('codex-cli')).toBe('codex');
    expect(resolveHarnessName('github-copilot')).toBe('copilot');
    expect(resolveHarnessName('oh-my-pi')).toBe('omp');
    expect(resolveHarnessName('mastra-code')).toBe('mastracode');
    expect(resolveHarnessName('  GEMINI  ')).toBe('gemini');
    expect(resolveHarnessName('unknown-cli')).toBeNull();
    expect(resolveHarnessName('')).toBeNull();
  });
});

describe('interactiveArgv', () => {
  it('supports interactive launch across every registered preset', () => {
    for (const name of PRESET_NAMES) {
      const preset = PRESETS[name];
      expect(preset.interactive?.supported).toBe(true);
      const spec = interactiveArgv(preset, {
        sessionId: 'sess-1',
        systemPrompt: 'sys rules',
        systemFile: '/tmp/sys.txt',
        prompt: '--fix this',
        promptFile: '/tmp/prompt.txt',
        extraArgs: ['--verbose'],
        model: 'test-model',
        cwd: '/repo',
      });
      expect(spec).not.toBeNull();
      expect(spec!.bin).toBe(preset.bin);
      expect(spec!.args).toContain('--verbose');
      expect(spec!.args).toContain('--model');
      expect(spec!.args).toContain('test-model');
      // Never place a bare hyphen-prefixed prompt as an unguarded positional argument.
      const idx = spec!.args.indexOf('--fix this');
      if (idx !== -1) {
        expect(spec!.args[idx - 1]).toBe('--');
      }
    }
  });

  it('builds Grok interactive args with system file, cwd, session resume, and long-prompt fallback', () => {
    const spec = interactiveArgv(PRESETS.grok, {
      sessionId: 'grok-9',
      systemPrompt: 'ignored when systemFile set',
      systemFile: '/tmp/sys.txt',
      prompt: 'x'.repeat(100_001),
      promptFile: '/tmp/prompt.txt',
      extraArgs: [],
      model: 'grok-4.7',
      cwd: '/work/app',
    });
    expect(spec).toEqual({
      bin: 'agent',
      args: [
        '--cwd',
        '/work/app',
        '--system-prompt-file',
        '/tmp/sys.txt',
        '--model',
        'grok-4.7',
        '--resume',
        'grok-9',
        '--',
        'Read the task in /tmp/prompt.txt and do it.',
      ],
      promptVia: 'arg',
    });
  });

  it('returns empty promptVia none when interactive prompt is empty', () => {
    const spec = interactiveArgv(PRESETS.gemini, {
      sessionId: null,
      systemPrompt: 'sys',
      prompt: '',
      extraArgs: [],
      cwd: '/repo',
    });
    expect(spec).toEqual({ bin: 'gemini', args: [], promptVia: 'none' });
  });
});

describe('createCustomPreset', () => {
  it('builds headless and interactive specs from a custom CLI template', () => {
    const custom = createCustomPreset({
      bin: 'my-agent',
      promptVia: 'arg',
      systemPromptFlag: '--sys',
      head: ['run', '--auto'],
      resumeArgs: (id) => ['--session', id],
      tail: ['--'],
    });
    expect(custom.outputFormat).toBe('plain');
    expect(presetArgv(custom, 's1', 'ctx', ['--fast'], 'do work', 'm1')).toEqual([
      'run',
      '--auto',
      '--session',
      's1',
      '--sys',
      'ctx',
      '--fast',
      '--model',
      'm1',
      '--',
      'do work',
    ]);
    expect(
      interactiveArgv(custom, {
        sessionId: 's1',
        systemPrompt: 'ctx',
        prompt: 'hello',
        extraArgs: [],
        model: 'm1',
        cwd: '/repo',
      }),
    ).toEqual({
      bin: 'my-agent',
      args: ['run', '--auto', '--session', 's1', '--sys', 'ctx', '--model', 'm1', '--', 'hello'],
      promptVia: 'arg',
    });
  });
});
