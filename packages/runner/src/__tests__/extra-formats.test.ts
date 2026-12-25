import { describe, expect, it } from 'bun:test';
import { AnswerStream, UsageReader, type AgUiEvent, type CallUsage } from '../agui';
import { ExtraFormatParser } from '../parsers/extra-formats';

function collect() {
  const events: AgUiEvent[] = [];
  return {
    events,
    send: async (batch: AgUiEvent[]) => {
      events.push(...batch);
    },
  };
}

const textOf = (events: AgUiEvent[]) =>
  events
    .filter((e) => e.type === 'TEXT_MESSAGE_CONTENT')
    .map((e) => (e as { delta: string }).delta)
    .join('');

const lines = (...items: Array<object | string>) =>
  items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n') + '\n';

describe('gemini-stream-json parser', () => {
  it('streams session, assistant deltas, tool calls, tool results, and usage stats', async () => {
    const sink = collect();
    const stream = new AnswerStream('gemini-stream-json', 't', '1', sink.send, { usage: true });

    stream.write(
      lines(
        { type: 'init', session_id: 'gem-session-1', model: 'gemini-2.5-pro' },
        { type: 'message', role: 'user', content: 'ignored user turn' },
        { type: 'message', role: 'assistant', content: 'Checking ', delta: true },
        { type: 'message', role: 'assistant', content: 'files.', delta: true },
        // Duplicate complete message after deltas must be skipped.
        { type: 'message', role: 'assistant', content: 'Checking files.' },
        {
          type: 'tool_use',
          tool_id: 'tc-1',
          tool_name: 'read_file',
          parameters: { path: 'README.md' },
        },
        { type: 'tool_result', tool_id: 'tc-1', status: 'success', output: 'hello' },
        // Re-emitted tool_result must be ignored.
        { type: 'tool_result', tool_id: 'tc-1', status: 'success', output: 'duplicate' },
        { type: 'message', role: 'assistant', content: 'All good.', delta: true },
        {
          type: 'result',
          status: 'success',
          response: 'Checking files. All good.',
          stats: { input: 100, cached: 40, output_tokens: 25 },
        },
      ),
    );
    await stream.finish();

    expect(stream.startedSession()).toBe('gem-session-1');
    expect(textOf(sink.events)).toBe('Checking files.All good.');
    expect(stream.answer()).toBe('All good.');
    expect(stream.contextUsage()).toEqual({ inputTokens: 140, outputTokens: 25 });
    const toolStart = sink.events.find((e) => e.type === 'TOOL_CALL_START');
    expect(toolStart).toMatchObject({ toolCallId: 'tc-1', toolCallName: 'read_file' });
    const toolResults = sink.events.filter((e) => e.type === 'TOOL_CALL_RESULT');
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]).toMatchObject({ toolCallId: 'tc-1', content: 'hello' });
    const usage = sink.events.find((e) => e.type === 'CUSTOM');
    expect(usage).toMatchObject({
      name: 'usage',
      value: {
        provider: 'google',
        model: 'gemini-2.5-pro',
        inputTokens: 140,
        outputTokens: 25,
        cacheReadTokens: 40,
      },
    });
  });

  it('falls back to result.response when no deltas were streamed', () => {
    const parser = new ExtraFormatParser('gemini-stream-json');
    const events = [
      ...parser.parseLine(JSON.stringify({ type: 'init', session_id: 'g-2' })),
      ...parser.parseLine(
        JSON.stringify({
          type: 'result',
          status: 'success',
          response: 'Final reply',
          stats: { input_tokens: 50, output_tokens: 10 },
        }),
      ),
    ];
    expect(events).toContainEqual({ kind: 'session', sessionId: 'g-2' });
    expect(events).toContainEqual({ kind: 'text', delta: 'Final reply' });
    expect(parser.contextUsage()).toEqual({ inputTokens: 50, outputTokens: 10 });
  });
});

describe('amp-stream-json parser', () => {
  it('parses session, thinking/text deltas, tool events, and Claude-style usage', async () => {
    const sink = collect();
    const stream = new AnswerStream('amp-stream-json', 't', '2', sink.send, {
      thinking: true,
      usage: true,
    });

    stream.write(
      lines(
        { type: 'system', subtype: 'init', session_id: 'T-amp-1', model: 'claude-sonnet-4' },
        {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              model: 'claude-sonnet-4',
              usage: { input_tokens: 200, cache_read_input_tokens: 50, output_tokens: 1 },
            },
          },
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'thinking_delta', thinking: 'Let me check.' },
          },
        },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'Done!' },
          },
        },
        {
          type: 'stream_event',
          event: { type: 'message_delta', usage: { output_tokens: 18 } },
        },
        { type: 'stream_event', event: { type: 'message_stop' } },
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Done!' },
              { type: 'tool_use', id: 'tu-1', name: 'bash', input: { cmd: 'ls' } },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'file.ts' }],
          },
        },
      ),
    );
    await stream.finish();

    expect(stream.startedSession()).toBe('T-amp-1');
    expect(textOf(sink.events)).toBe('Done!');
    expect(sink.events.some((e) => e.type === 'THINKING_TEXT_MESSAGE_CONTENT')).toBe(true);
    expect(sink.events.find((e) => e.type === 'TOOL_CALL_START')).toMatchObject({
      toolCallId: 'tu-1',
      toolCallName: 'bash',
    });
    expect(sink.events.find((e) => e.type === 'TOOL_CALL_RESULT')).toMatchObject({
      toolCallId: 'tu-1',
      content: 'file.ts',
    });
    expect(stream.contextUsage()).toEqual({ inputTokens: 250, outputTokens: 18 });
    expect(sink.events.find((e) => e.type === 'CUSTOM')).toMatchObject({
      name: 'usage',
      value: {
        provider: 'amp',
        model: 'claude-sonnet-4',
        inputTokens: 250,
        outputTokens: 18,
        cacheReadTokens: 50,
      },
    });
  });

  it('falls back to result text and usage when stream events are absent', () => {
    const parser = new ExtraFormatParser('amp-stream-json');
    const events = parser.parseLine(
      JSON.stringify({
        type: 'result',
        session_id: 'T-2',
        result: 'Summary',
        usage: { input_tokens: 30, output_tokens: 12 },
      }),
    );
    expect(events).toContainEqual({ kind: 'session', sessionId: 'T-2' });
    expect(events).toContainEqual({ kind: 'text', delta: 'Summary' });
    expect(events).toContainEqual({
      kind: 'context_usage',
      usage: { inputTokens: 30, outputTokens: 12 },
    });
  });
});

describe('plain format parsers', () => {
  it('strips ANSI and OSC escape codes while preserving plain JSON payloads', () => {
    const parser = new ExtraFormatParser('plain');
    const out = [
      ...parser.parseLine('\x1b]0;window title\x07\x1b[32mHello\x1b[0m world'),
      ...parser.parseLine('{"foo": "bar"}'),
    ];
    expect(out).toEqual([
      { kind: 'text', delta: 'Hello world\n' },
      { kind: 'text', delta: '{"foo": "bar"}\n' },
    ]);
  });

  it('extracts structured session, tool, and usage envelopes in plain mode', () => {
    const parser = new ExtraFormatParser('plain');
    const out = [
      ...parser.parseLine(JSON.stringify({ type: 'init', session_id: 'p-1' })),
      ...parser.parseLine(
        JSON.stringify({ type: 'tool_use', tool_id: 't1', tool_name: 'shell', parameters: { cmd: 'pwd' } }),
      ),
      ...parser.parseLine(JSON.stringify({ type: 'tool_result', tool_id: 't1', output: '/repo' })),
      ...parser.parseLine(
        JSON.stringify({ type: 'result', delta: 'OK', usage: { input_tokens: 10, output_tokens: 5 } }),
      ),
    ];
    expect(out).toContainEqual({ kind: 'session', sessionId: 'p-1' });
    expect(out).toContainEqual({
      kind: 'tool_call',
      toolCallId: 't1',
      toolCallName: 'shell',
      args: '{"cmd":"pwd"}',
    });
    expect(out).toContainEqual({ kind: 'tool_result', toolCallId: 't1', content: '/repo' });
    expect(out).toContainEqual({ kind: 'text', delta: 'OK' });
    expect(out).toContainEqual({ kind: 'context_usage', usage: { inputTokens: 10, outputTokens: 5 } });
  });

  it('extracts Grok session IDs from plain output', async () => {
    const sink = collect();
    const stream = new AnswerStream('grok-plain', 't', '3', sink.send);
    stream.write('Session ID: grok-abc-123\nAll tests pass.\n');
    await stream.finish();
    expect(stream.startedSession()).toBe('grok-abc-123');
    expect(textOf(sink.events)).toBe('All tests pass.\n');
  });

  it('extracts Aider token usage footers via UsageReader', () => {
    const calls: CallUsage[] = [];
    const reader = new UsageReader('aider-plain', (call) => calls.push(call));
    reader.write('Applied edit to src/app.ts\nTokens: 1.2k sent, 340 received. Cost: $0.01 message\n');
    reader.end();
    expect(reader.value()).toEqual({ inputTokens: 1200, outputTokens: 340 });
    expect(calls).toEqual([{ inputTokens: 1200, outputTokens: 340 }]);
  });

  it('extracts Goose session names from plain banners', async () => {
    const sink = collect();
    const stream = new AnswerStream('goose-plain', 't', '4', sink.send);
    stream.write('starting session | name: issue-42\nDone!\n');
    await stream.finish();
    expect(stream.startedSession()).toBe('issue-42');
    expect(textOf(sink.events)).toContain('Done!');
  });
});
