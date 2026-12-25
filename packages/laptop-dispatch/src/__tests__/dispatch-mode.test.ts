import { describe, expect, test } from 'bun:test'
import { PRESET_NAMES, PRESETS, type PresetName } from '../../../runner/src/presets.ts'
import {
  buildTerminalCommand,
  collectCatalogModels,
  configForAgent,
  dispatchAgents,
  normalizeDispatchConfig,
  parseQualifiedModel,
  resolveExecutionMode,
  resolveLaunchPlan,
} from '../index.ts'

const ALL_HARNESSES: PresetName[] = [
  'claude',
  'codex',
  'opencode',
  'antigravity',
  'copilot',
  'grok',
  'gemini',
  'aider',
  'goose',
  'amp',
  'pi',
  'omp',
  'mastracode',
]

describe('normalizeDispatchConfig', () => {
  test('defaults to headless executionMode and ghostty terminal when unspecified', () => {
    const config = normalizeDispatchConfig({}, '/home/dev')
    expect(config.executionMode).toBe('headless')
    expect(config.terminal).toBe('ghostty')
    expect(config.roots).toEqual(['/home/dev/Engineering'])
  })

  test('preserves backward compatibility mapping legacy mode tui/watch to interactive', () => {
    expect(normalizeDispatchConfig({ mode: 'tui' }, '/home/dev').executionMode).toBe('interactive')
    expect(normalizeDispatchConfig({ mode: 'watch' }, '/home/dev').executionMode).toBe('interactive')
  })

  test('explicit executionMode overrides legacy mode', () => {
    const config = normalizeDispatchConfig(
      { mode: 'tui', executionMode: 'headless', terminal: 'tmux' },
      '/home/dev',
    )
    expect(config.executionMode).toBe('headless')
    expect(config.terminal).toBe('tmux')
  })

  test('accepts kitty and custom terminal commands', () => {
    expect(normalizeDispatchConfig({ terminal: 'kitty' }, '/home/dev').terminal).toBe('kitty')
    const custom = normalizeDispatchConfig(
      {
        terminal: 'custom',
        customTerminalCommand: ['wezterm', 'start', '--cwd', '{cwd}', '--', '{script}'],
      },
      '/home/dev',
    )
    expect(custom.terminal).toBe('custom')
    expect(custom.customTerminalCommand).toEqual([
      'wezterm',
      'start',
      '--cwd',
      '{cwd}',
      '--',
      '{script}',
    ])
  })

  test('keeps a single top-level key as one dispatch agent', () => {
    const config = normalizeDispatchConfig(
      { apiKey: 'key-grok', cli: 'agent', extraHarnesses: ['agy'] },
      '/home/dev',
    )
    expect(dispatchAgents(config)).toEqual([
      {
        name: 'agent',
        apiKey: 'key-grok',
        cli: 'agent',
        args: [],
        extraHarnesses: ['agy'],
      },
    ])
  })

  test('lists each configured agent with its own harness', () => {
    const config = normalizeDispatchConfig(
      {
        apiKey: 'key-grok',
        cli: 'agent',
        agents: [
          { name: 'Grok Build', apiKey: 'key-grok', cli: 'agent' },
          { name: 'Antigravity', apiKey: 'key-agy', cli: 'agy' },
        ],
      },
      '/home/dev',
    )
    expect(dispatchAgents(config).map((agent) => [agent.name, agent.cli])).toEqual([
      ['Grok Build', 'agent'],
      ['Antigravity', 'agy'],
    ])
    const grok = configForAgent(config, dispatchAgents(config)[0]!)
    const agy = configForAgent(config, dispatchAgents(config)[1]!)
    expect(grok.cli).toBe('agent')
    expect(agy.cli).toBe('agy')
    expect(agy.apiKey).toBe('key-agy')
    expect(agy.extraHarnesses).toEqual([])
  })
})

describe('resolveExecutionMode', () => {
  test('prefers per-run override over config default', () => {
    expect(resolveExecutionMode({ executionMode: 'headless' }, { executionMode: 'interactive' })).toBe(
      'interactive',
    )
    expect(resolveExecutionMode({ executionMode: 'interactive' }, { executionMode: 'headless' })).toBe(
      'headless',
    )
  })

  test('falls back to config default when run mode is null or undefined', () => {
    expect(resolveExecutionMode({ executionMode: 'headless' }, { executionMode: null })).toBe(
      'headless',
    )
    expect(resolveExecutionMode({ executionMode: 'interactive' }, {})).toBe('interactive')
  })
})

describe('buildTerminalCommand', () => {
  test('builds commands for ghostty, tmux, kitty, and custom templates', () => {
    expect(
      buildTerminalCommand('ghostty', {
        title: 'FD-12\nfix',
        cwd: '/repo',
        script: '/tmp/launch.sh',
      }),
    ).toEqual({
      bin: 'ghostty',
      args: [
        '--gtk-single-instance=false',
        '--wait-after-command=true',
        '--title=FD-12 fix',
        '--working-directory=/repo',
        '-e',
        '/tmp/launch.sh',
      ],
    })

    expect(
      buildTerminalCommand('tmux', {
        title: 'FD-12',
        cwd: '/repo',
        script: '/tmp/launch.sh',
      }),
    ).toEqual({
      bin: 'tmux',
      args: ['new-window', '-n', 'FD-12', '-c', '/repo', '/tmp/launch.sh'],
    })

    expect(
      buildTerminalCommand('kitty', {
        title: 'FD-12',
        cwd: '/repo',
        script: '/tmp/launch.sh',
      }),
    ).toEqual({
      bin: 'kitty',
      args: ['--title', 'FD-12', '--directory', '/repo', '/tmp/launch.sh'],
    })

    expect(
      buildTerminalCommand('custom', {
        title: 'FD-12',
        cwd: '/repo',
        script: '/tmp/launch.sh',
        customTerminalCommand: ['alacritty', '--title', '{title}', '--working-directory', '{cwd}', '-e', '{script}'],
      }),
    ).toEqual({
      bin: 'alacritty',
      args: ['--title', 'FD-12', '--working-directory', '/repo', '-e', '/tmp/launch.sh'],
    })

    expect(
      buildTerminalCommand('custom', {
        title: 'FD-12',
        cwd: '/repo',
        script: '/tmp/launch.sh',
        customTerminalCommand: ['xterm', '-e'],
      }),
    ).toEqual({
      bin: 'xterm',
      args: ['-e', '/tmp/launch.sh'],
    })
  })
})

describe('resolveLaunchPlan across all harnesses', () => {
  test('covers every registered preset', () => {
    expect([...PRESET_NAMES].sort()).toEqual([...ALL_HARNESSES].sort())
  })

  for (const harness of ALL_HARNESSES) {
    test(`${harness} resolves headless plan without terminal window`, () => {
      const plan = resolveLaunchPlan(
        { cli: harness, args: ['--extra'], executionMode: 'headless', terminal: 'ghostty' },
        {
          label: 'FD-42',
          cwd: '/work/repo',
          prompt: 'Fix the failing test',
          systemPrompt: 'System context',
          sessionId: null,
          model: 'test-model',
        },
      )
      expect(plan.mode).toBe('headless')
      expect(plan.harness).toBe(harness)
      expect(plan.bin).toBe(PRESETS[harness].bin)
      expect(plan.outputFormat).toBe(PRESETS[harness].outputFormat)
      expect(plan.terminal).toBeNull()
      expect(plan.terminalCommand).toBeNull()
      expect(plan.args).toContain('--extra')
      expect(plan.args).toContain('test-model')
    })

    test(`${harness} resolves interactive plan with terminal window`, () => {
      const plan = resolveLaunchPlan(
        { cli: harness, args: [], executionMode: 'interactive', terminal: 'tmux' },
        {
          label: 'FD-42',
          cwd: '/work/repo',
          prompt: 'Fix the failing test',
          systemPrompt: 'System context',
          sessionId: 'sess-123',
          model: 'test-model',
          systemFile: '/tmp/system.txt',
          promptFile: '/tmp/prompt.txt',
          launcherScript: '/tmp/launch.sh',
        },
      )
      expect(plan.mode).toBe('interactive')
      expect(plan.harness).toBe(harness)
      expect(plan.bin).toBe(PRESETS[harness].bin)
      expect(plan.outputFormat).toBe('text')
      expect(plan.terminal).toBe('tmux')
      expect(plan.terminalCommand).toEqual({
        bin: 'tmux',
        args: ['new-window', '-n', 'FD-42', '-c', '/work/repo', '/tmp/launch.sh'],
      })
    })
  }

  test('resolves aliases and per-run harness/mode overrides', () => {
    const plan = resolveLaunchPlan(
      { cli: 'agent', args: [], executionMode: 'interactive', terminal: 'ghostty' },
      {
        label: 'FD-99',
        cwd: '/work/repo',
        prompt: 'Audit API',
        systemPrompt: 'Sys',
        sessionId: null,
        model: null,
        harness: 'agy',
        executionMode: 'headless',
      },
    )
    expect(plan.mode).toBe('headless')
    expect(plan.harness).toBe('antigravity')
    expect(plan.bin).toBe('agy')
    expect(plan.outputFormat).toBe('antigravity-stream-json')
    expect(plan.terminal).toBeNull()
  })

  test('attaches deterministic session id for fresh interactive grok sessions', () => {
    const plan = resolveLaunchPlan(
      { cli: 'agent', args: [], executionMode: 'interactive', terminal: 'ghostty' },
      {
        label: 'FD-7',
        cwd: '/work/repo',
        prompt: 'Hello',
        systemPrompt: 'Sys',
        sessionId: null,
        model: null,
        systemFile: '/tmp/sys.txt',
        newSessionId: '11111111-2222-3333-4444-555555555555',
      },
    )
    expect(plan.harness).toBe('grok')
    expect(plan.bin).toBe('agent')
    expect(plan.sessionId).toBe('11111111-2222-3333-4444-555555555555')
    expect(plan.args).toContain('--session-id')
    expect(plan.args).toContain('11111111-2222-3333-4444-555555555555')
  })

  test('supports unknown custom CLIs in both headless and interactive modes', () => {
    const headless = resolveLaunchPlan(
      { cli: 'my-custom-cli', args: ['--flag'], executionMode: 'headless', terminal: 'ghostty' },
      {
        label: 'FD-1',
        cwd: '/work',
        prompt: 'Run task',
        systemPrompt: 'Sys',
        sessionId: null,
        model: null,
      },
    )
    expect(headless.harness).toBeNull()
    expect(headless.bin).toBe('my-custom-cli')
    expect(headless.args).toEqual(['--flag'])
    expect(headless.promptVia).toBe('stdin')
    expect(headless.terminal).toBeNull()

    const interactive = resolveLaunchPlan(
      { cli: 'my-custom-cli', args: ['--flag'], executionMode: 'interactive', terminal: 'kitty' },
      {
        label: 'FD-1',
        cwd: '/work',
        prompt: 'Run task',
        systemPrompt: 'Sys',
        sessionId: null,
        model: null,
        launcherScript: '/tmp/launch.sh',
      },
    )
    expect(interactive.harness).toBeNull()
    expect(interactive.terminal).toBe('kitty')
    expect(interactive.terminalCommand?.bin).toBe('kitty')
  })

  test('routes harness-qualified agy:* models to agy in both headless and interactive modes', () => {
    expect(parseQualifiedModel('agy:gemini-4-neon-high')).toEqual({
      harness: 'antigravity',
      model: 'gemini-4-neon-high',
    })
    expect(parseQualifiedModel('agy:default')).toEqual({
      harness: 'antigravity',
      model: null,
    })
    expect(parseQualifiedModel('grok-4.7')).toEqual({
      harness: null,
      model: 'grok-4.7',
    })

    const headless = resolveLaunchPlan(
      { cli: 'agent', args: ['--grok-only'], executionMode: 'headless', terminal: 'ghostty' },
      {
        label: 'FD-100',
        cwd: '/work/repo',
        prompt: 'Ship feature',
        systemPrompt: 'Sys',
        sessionId: null,
        model: 'agy:gemini-helium-high',
      },
    )
    expect(headless.harness).toBe('antigravity')
    expect(headless.bin).toBe('agy')
    expect(headless.outputFormat).toBe('antigravity-stream-json')
    expect(headless.args).toContain('--model')
    expect(headless.args).toContain('gemini-helium-high')
    expect(headless.args).not.toContain('--grok-only')

    const interactive = resolveLaunchPlan(
      { cli: 'agent', args: [], executionMode: 'interactive', terminal: 'ghostty' },
      {
        label: 'FD-101',
        cwd: '/work/repo',
        prompt: 'Inspect bug',
        systemPrompt: 'Sys',
        sessionId: null,
        model: 'agy:default',
      },
    )
    expect(interactive.harness).toBe('antigravity')
    expect(interactive.bin).toBe('agy')
    expect(interactive.args).not.toContain('--model')
    expect(interactive.args.some((arg) => arg.startsWith('--prompt-interactive='))).toBe(true)
  })

  test('collectCatalogModels publishes one harness without prefixes when extras are empty', async () => {
    const models = await collectCatalogModels('agy', [], async (tool) => {
      if (tool === 'agy') return ['gemini-4-neon-high', 'gemini-helium-high']
      return null
    })
    expect(models).toEqual(['gemini-4-neon-high', 'gemini-helium-high'])
  })

  test('collectCatalogModels merges primary harness models with prefixed extraHarnesses', async () => {
    const models = await collectCatalogModels('agent', ['agy'], async (tool) => {
      if (tool === 'agent') return ['default', 'grok-4.7']
      if (tool === 'agy') return ['gemini-4-neon-high', 'gemini-helium-high']
      return null
    })
    expect(models).toEqual([
      'default',
      'grok-4.7',
      'agy:default',
      'agy:gemini-4-neon-high',
      'agy:gemini-helium-high',
    ])
  })
})
