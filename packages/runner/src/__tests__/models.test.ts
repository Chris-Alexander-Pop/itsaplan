import { describe, expect, it } from 'bun:test';
import { discoverInstalledHarnesses, listCommandFor, parseHarnessModels } from '../models';
import { PRESET_NAMES } from '../presets';

describe('harness model lists', () => {
  it('reads the Grok bullet list and keeps the default id', () => {
    const models = parseHarnessModels(`Available models:
  - default
  * grok-4.7 (default)
  - composer-2.5
`);
    expect(models).toEqual(['default', 'grok-4.7', 'composer-2.5']);
  });

  it('reads Oh My Pi JSON selectors', () => {
    const models = parseHarnessModels(
      JSON.stringify({
        models: [
          { selector: 'llama.cpp/gemma-4-31b-heretic', id: 'gemma-4-31b-heretic' },
          { selector: 'openrouter/~anthropic/claude-fable-latest' },
        ],
      }),
    );
    expect(models).toEqual([
      'llama.cpp/gemma-4-31b-heretic',
      'openrouter/~anthropic/claude-fable-latest',
    ]);
  });

  it('reads Antigravity tab rows and ignores the status line', () => {
    const models = parseHarnessModels(`Fetching available models...
gemini-4-neon-high	Gemini Neon (High)
claude-sonnet-5-5-high	Claude Sonnet 5.5 (High)
`);
    expect(models).toEqual(['gemini-4-neon-high', 'claude-sonnet-5-5-high']);
  });

  it('reads one provider/model id per line', () => {
    expect(parseHarnessModels('anthropic/claude-sonnet-4-5\nopenai/gpt-5\n')).toEqual([
      'anthropic/claude-sonnet-4-5',
      'openai/gpt-5',
    ]);
  });

  it('reads Aider model list output', () => {
    const models = parseHarnessModels(`Models which match '':
- anthropic/claude-3-5-sonnet-20241022
- openai/gpt-4o
- gemini/gemini-2.5-pro
`);
    expect(models).toEqual([
      'anthropic/claude-3-5-sonnet-20241022',
      'openai/gpt-4o',
      'gemini/gemini-2.5-pro',
    ]);
  });

  it('asks each tool that can list models, and leaves the others to a typed id', () => {
    expect(listCommandFor('agent')).toEqual({ bin: 'agent', args: ['models'] });
    expect(listCommandFor('grok')).toEqual({ bin: 'agent', args: ['models'] });
    expect(listCommandFor('aider')).toEqual({ bin: 'aider', args: ['--list-models', ''] });
    expect(listCommandFor('omp')).toEqual({ bin: 'omp', args: ['models', '--json'] });
    expect(listCommandFor('agy')).toEqual({ bin: 'agy', args: ['models'] });
    expect(listCommandFor('gemini')).toBeNull();
    expect(listCommandFor('gemini-cli')).toBeNull();
    expect(listCommandFor('goose')).toBeNull();
    expect(listCommandFor('amp')).toBeNull();
    expect(listCommandFor('claude')).toBeNull();
    expect(listCommandFor('claude-code')).toBeNull();
    expect(listCommandFor('copilot')).toBeNull();
  });

  it('discovers installed harnesses using the provided which lookup', async () => {
    const present = new Set(['agent', 'gemini', 'aider']);
    const discovered = await discoverInstalledHarnesses({
      which: (bin) => present.has(bin),
    });
    expect(discovered.map((h) => h.id)).toEqual(PRESET_NAMES);
    expect(discovered.filter((h) => h.available).map((h) => h.id)).toEqual([
      'grok',
      'gemini',
      'aider',
    ]);
    for (const h of discovered) {
      expect(h.supportsInteractive).toBe(true);
    }
  });
});
