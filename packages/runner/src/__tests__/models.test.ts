import { describe, expect, it } from 'bun:test';
import { listCommandFor, parseHarnessModels } from '../models';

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

  it('asks each tool that can list models, and leaves the others to a typed id', () => {
    expect(listCommandFor('agent')).toEqual({ bin: 'agent', args: ['models'] });
    expect(listCommandFor('omp')).toEqual({ bin: 'omp', args: ['models', '--json'] });
    expect(listCommandFor('agy')).toEqual({ bin: 'agy', args: ['models'] });
    expect(listCommandFor('claude')).toBeNull();
    expect(listCommandFor('copilot')).toBeNull();
  });
});
