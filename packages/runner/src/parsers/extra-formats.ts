import type { CallUsage, ContextUsage } from '../agui';
import { usableSession } from '../presets';

// Parsers for the additional harness output formats beyond the original seven structured
// streams in agui.ts: Gemini CLI stream-json, Sourcegraph Amp stream-json, and resilient
// plain-text streams (plain, grok-plain, aider-plain, goose-plain).

export const EXTRA_OUTPUT_FORMATS = [
  'gemini-stream-json',
  'amp-stream-json',
  'plain',
  'grok-plain',
  'aider-plain',
  'goose-plain',
] as const;

export type ExtraOutputFormat = (typeof EXTRA_OUTPUT_FORMATS)[number];

export function isExtraOutputFormat(format: string): format is ExtraOutputFormat {
  return (EXTRA_OUTPUT_FORMATS as readonly string[]).includes(format);
}

export type ExtraParsedEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'text'; delta: string }
  | { kind: 'thinking'; delta: string }
  | { kind: 'tool_call'; toolCallId: string; toolCallName: string; args: string }
  | { kind: 'tool_result'; toolCallId: string; content: string }
  | { kind: 'usage'; usage: CallUsage }
  | { kind: 'context_usage'; usage: ContextUsage };

// Strips CSI and OSC terminal escape sequences (including colors, cursor moves, and titles).
// eslint-disable-next-line no-control-regex
const TERMINAL_CODES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~])/g;

const GROK_SESSION_RE = /^Session(?:\s+ID)?:\s*([A-Za-z0-9][A-Za-z0-9._:-]{0,199})$/i;
const GOOSE_SESSION_RE =
  /(?:starting|resuming)\s+session\s*\|\s*name:\s*([A-Za-z0-9][A-Za-z0-9._:-]{0,199})/i;
const AIDER_TOKENS_RE =
  /\bTokens:\s*([0-9]+(?:\.[0-9]+)?[kKmM]?)\s*sent,\s*([0-9]+(?:\.[0-9]+)?[kKmM]?)\s*received\b/;

const KNOWN_PLAIN_JSON_TYPES = new Set([
  'init',
  'system',
  'session',
  'thread.started',
  'thread_created',
  'message',
  'assistant',
  'user',
  'stream_event',
  'tool_use',
  'tool_call',
  'tool_result',
  'result',
  'usage',
]);

function stripTerminalCodes(text: string): string {
  return text.replace(TERMINAL_CODES, '');
}

function parseTokenCount(raw: string): number {
  const match = raw.match(/^([0-9]+(?:\.[0-9]+)?)([kKmM]?)$/);
  if (!match) return 0;
  const base = Number.parseFloat(match[1]!);
  const unit = match[2]?.toLowerCase();
  if (!Number.isFinite(base)) return 0;
  if (unit === 'k') return Math.round(base * 1_000);
  if (unit === 'm') return Math.round(base * 1_000_000);
  return Math.round(base);
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'object' && part && 'text' in part ? String(part.text) : ''))
      .join('');
  }
  return '';
}

function toolResultText(result: unknown): string {
  if (result && typeof result === 'object' && !Array.isArray(result) && 'content' in result) {
    return textOfContent((result as { content?: unknown }).content);
  }
  if (typeof result === 'string') return result;
  if (result == null) return '';
  return JSON.stringify(result);
}

function errorTextOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    return typeof message === 'string' ? message : '';
  }
  return '';
}

function safeSession(value: unknown): string | null {
  return typeof value === 'string' ? usableSession(value) : null;
}

// Stateful per-stream parser so duplicate full-message fallbacks, re-emitted tool events,
// and session/model metadata are handled accurately across lines.
export class ExtraFormatParser {
  private sessionId: string | null = null;
  private model: string | undefined;
  private sawAnyText = false;
  private sawPartialText = false;
  private sawPartialThinking = false;
  private sawUsageCall = false;
  private readonly openToolCalls = new Set<string>();
  private readonly closedToolCalls = new Set<string>();
  private ampCall: CallUsage | null = null;
  private lastContextUsage: ContextUsage | undefined;

  constructor(private readonly format: ExtraOutputFormat) {}

  reset(): void {
    this.sessionId = null;
    this.model = undefined;
    this.sawAnyText = false;
    this.sawPartialText = false;
    this.sawPartialThinking = false;
    this.sawUsageCall = false;
    this.openToolCalls.clear();
    this.closedToolCalls.clear();
    this.ampCall = null;
    this.lastContextUsage = undefined;
  }

  startedSession(): string | null {
    return this.sessionId;
  }

  contextUsage(): ContextUsage | undefined {
    return this.lastContextUsage;
  }

  parseLine(rawLine: string): ExtraParsedEvent[] {
    if (this.format === 'gemini-stream-json') return this.parseGeminiLine(rawLine);
    if (this.format === 'amp-stream-json') return this.parseAmpLine(rawLine);
    return this.parsePlainLine(rawLine);
  }

  private takeSession(candidate: unknown, out: ExtraParsedEvent[]): void {
    if (this.sessionId) return;
    const id = safeSession(candidate);
    if (!id) return;
    this.sessionId = id;
    out.push({ kind: 'session', sessionId: id });
  }

  private emitText(delta: string, out: ExtraParsedEvent[]): void {
    if (!delta) return;
    this.sawAnyText = true;
    out.push({ kind: 'text', delta });
  }

  private emitUsage(usage: CallUsage, out: ExtraParsedEvent[], recordContext = true): void {
    const context: ContextUsage = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    };
    if (recordContext) {
      this.lastContextUsage = context;
      out.push({ kind: 'context_usage', usage: context });
    }
    this.sawUsageCall = true;
    out.push({ kind: 'usage', usage });
  }

  private parseGeminiLine(rawLine: string): ExtraParsedEvent[] {
    const trimmed = rawLine.trim();
    if (!trimmed) return [];
    const out: ExtraParsedEvent[] = [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const clean = stripTerminalCodes(trimmed).trim();
      if (clean) this.emitText(`${clean}\n`, out);
      return out;
    }
    if (!parsed || typeof parsed !== 'object') return out;
    const msg = parsed as GeminiStreamLine;
    this.takeSession(msg.session_id, out);

    switch (msg.type) {
      case 'init':
        if (typeof msg.model === 'string' && msg.model) this.model = msg.model;
        return out;
      case 'message': {
        if (msg.role !== 'assistant') return out;
        const content = textOfContent(msg.content);
        if (!content) return out;
        if (msg.delta) {
          this.sawPartialText = true;
          this.emitText(content, out);
        } else if (!this.sawPartialText) {
          this.emitText(content, out);
        } else {
          this.sawPartialText = false;
        }
        return out;
      }
      case 'tool_use': {
        const id = msg.tool_id ?? msg.id;
        if (!id || this.openToolCalls.has(id)) return out;
        this.openToolCalls.add(id);
        out.push({
          kind: 'tool_call',
          toolCallId: id,
          toolCallName: msg.tool_name ?? msg.name ?? 'tool',
          args: JSON.stringify(msg.parameters ?? msg.args ?? {}),
        });
        return out;
      }
      case 'tool_result': {
        const id = msg.tool_id ?? msg.tool_call_id;
        if (!id || this.closedToolCalls.has(id)) return out;
        this.closedToolCalls.add(id);
        const content = errorTextOf(msg.error) || toolResultText(msg.output ?? msg.result);
        out.push({ kind: 'tool_result', toolCallId: id, content });
        return out;
      }
      case 'error':
        if (!this.sawAnyText && msg.severity !== 'warning' && typeof msg.message === 'string') {
          this.emitText(msg.message, out);
        }
        return out;
      case 'result': {
        if (msg.stats) {
          const cached = msg.stats.cached ?? 0;
          const uncached = msg.stats.input;
          const inputTokens =
            uncached !== undefined ? uncached + cached : (msg.stats.input_tokens ?? 0);
          const outputTokens = msg.stats.output_tokens ?? 0;
          this.emitUsage(
            {
              provider: 'google',
              ...(this.model && { model: this.model }),
              inputTokens,
              outputTokens,
              ...(cached > 0 && { cacheReadTokens: cached }),
            },
            out,
          );
        }
        if (!this.sawAnyText) {
          const fallback =
            (typeof msg.response === 'string' ? msg.response : '') || errorTextOf(msg.error);
          if (fallback) this.emitText(fallback, out);
        }
        return out;
      }
      default:
        return out;
    }
  }

  private parseAmpLine(rawLine: string): ExtraParsedEvent[] {
    const trimmed = rawLine.trim();
    if (!trimmed) return [];
    const out: ExtraParsedEvent[] = [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const clean = stripTerminalCodes(trimmed).trim();
      if (clean) this.emitText(`${clean}\n`, out);
      return out;
    }
    if (!parsed || typeof parsed !== 'object') return out;
    const msg = parsed as AmpStreamLine;
    this.takeSession(msg.session_id ?? msg.sessionId ?? msg.thread_id, out);

    switch (msg.type) {
      case 'system':
        if (typeof msg.model === 'string' && msg.model) this.model = msg.model;
        return out;
      case 'stream_event': {
        const event = msg.event;
        if (!event) return out;
        if (event.type === 'message_start') {
          this.sawPartialText = false;
          this.sawPartialThinking = false;
          if (typeof event.message?.model === 'string' && event.message.model) {
            this.model = event.message.model;
          }
          const usage = event.message?.usage;
          if (usage) {
            const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
            const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
            const inputTokens = (usage.input_tokens ?? 0) + cacheReadTokens + cacheWriteTokens;
            const outputTokens = usage.output_tokens ?? 0;
            this.ampCall = {
              provider: 'amp',
              ...(this.model && { model: this.model }),
              inputTokens,
              outputTokens,
              cacheReadTokens,
              cacheWriteTokens,
            };
            this.lastContextUsage = { inputTokens, outputTokens };
            out.push({ kind: 'context_usage', usage: this.lastContextUsage });
          }
          return out;
        }
        if (event.type === 'message_delta' && event.usage) {
          const cacheReadTokens = event.usage.cache_read_input_tokens ?? 0;
          const cacheWriteTokens = event.usage.cache_creation_input_tokens ?? 0;
          const inputTokens =
            (event.usage.input_tokens ?? 0) + cacheReadTokens + cacheWriteTokens ||
            (this.lastContextUsage?.inputTokens ?? 0);
          const outputTokens = event.usage.output_tokens ?? 0;
          this.lastContextUsage = { inputTokens, outputTokens };
          out.push({ kind: 'context_usage', usage: this.lastContextUsage });
          if (this.ampCall) {
            this.ampCall.outputTokens = outputTokens;
            if (inputTokens > 0) {
              this.ampCall.inputTokens = inputTokens;
              if (cacheReadTokens > 0) this.ampCall.cacheReadTokens = cacheReadTokens;
              if (cacheWriteTokens > 0) this.ampCall.cacheWriteTokens = cacheWriteTokens;
            }
          }
          return out;
        }
        if (event.type === 'message_stop') {
          if (this.ampCall) {
            this.emitUsage(this.ampCall, out, false);
            this.ampCall = null;
          }
          return out;
        }
        if (event.type !== 'content_block_delta') return out;
        if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
          this.sawPartialThinking = true;
          out.push({ kind: 'thinking', delta: event.delta.thinking });
        } else if (event.delta?.type === 'text_delta' && event.delta.text) {
          this.sawPartialText = true;
          this.emitText(event.delta.text, out);
        }
        return out;
      }
      case 'assistant': {
        if (typeof msg.message?.model === 'string' && msg.message.model) {
          this.model = msg.message.model;
        }
        for (const block of msg.message?.content ?? []) {
          if (block.type === 'thinking' && block.thinking && !this.sawPartialThinking) {
            out.push({ kind: 'thinking', delta: block.thinking });
          } else if (block.type === 'text' && block.text && !this.sawPartialText) {
            this.emitText(block.text, out);
          } else if (block.type === 'tool_use' && block.id && !this.openToolCalls.has(block.id)) {
            this.openToolCalls.add(block.id);
            out.push({
              kind: 'tool_call',
              toolCallId: block.id,
              toolCallName: block.name ?? 'tool',
              args: JSON.stringify(block.input ?? {}),
            });
          }
        }
        if (msg.message?.usage && !this.ampCall) {
          this.emitClaudeStyleUsage(msg.message.usage, 'amp', out);
        }
        this.sawPartialText = false;
        this.sawPartialThinking = false;
        return out;
      }
      case 'user': {
        for (const block of msg.message?.content ?? []) {
          if (block.type !== 'tool_result' || !block.tool_use_id) continue;
          if (this.closedToolCalls.has(block.tool_use_id)) continue;
          this.closedToolCalls.add(block.tool_use_id);
          out.push({
            kind: 'tool_result',
            toolCallId: block.tool_use_id,
            content: textOfContent(block.content),
          });
        }
        return out;
      }
      case 'result': {
        if (msg.usage && !this.sawUsageCall) {
          this.emitClaudeStyleUsage(msg.usage, 'amp', out);
        }
        if (!this.sawAnyText) {
          const fallback =
            (typeof msg.result === 'string' ? msg.result : '') ||
            (typeof msg.error === 'string' ? msg.error : '');
          if (fallback) this.emitText(fallback, out);
        }
        return out;
      }
      default:
        return out;
    }
  }

  private emitClaudeStyleUsage(
    usage: ClaudeStyleUsage,
    provider: string,
    out: ExtraParsedEvent[],
  ): void {
    const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
    const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
    const inputTokens = (usage.input_tokens ?? 0) + cacheReadTokens + cacheWriteTokens;
    const outputTokens = usage.output_tokens ?? 0;
    this.emitUsage(
      {
        provider,
        ...(this.model && { model: this.model }),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      },
      out,
    );
  }

  private parsePlainLine(rawLine: string): ExtraParsedEvent[] {
    const clean = stripTerminalCodes(rawLine);
    const trimmed = clean.trim();
    if (!trimmed) return [];
    const out: ExtraParsedEvent[] = [];

    // Resiliently decode structured JSON envelopes if a plain-mode CLI emits them.
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const structured = this.tryParseStructuredPlainJson(trimmed);
      if (structured) return structured;
    }

    if (this.format === 'grok-plain') {
      const sessionMatch = trimmed.match(GROK_SESSION_RE);
      if (sessionMatch) {
        this.takeSession(sessionMatch[1], out);
        return out;
      }
    } else if (this.format === 'goose-plain') {
      const sessionMatch = trimmed.match(GOOSE_SESSION_RE);
      if (sessionMatch) {
        this.takeSession(sessionMatch[1], out);
      }
    } else if (this.format === 'aider-plain') {
      const tokensMatch = trimmed.match(AIDER_TOKENS_RE);
      if (tokensMatch) {
        const inputTokens = parseTokenCount(tokensMatch[1]!);
        const outputTokens = parseTokenCount(tokensMatch[2]!);
        this.emitUsage({ inputTokens, outputTokens }, out);
      }
    }

    this.emitText(`${trimmed}\n`, out);
    return out;
  }

  private tryParseStructuredPlainJson(trimmed: string): ExtraParsedEvent[] | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    const type = typeof row.type === 'string' ? row.type : undefined;
    const hasSession =
      typeof row.session_id === 'string' ||
      typeof row.sessionId === 'string' ||
      typeof row.thread_id === 'string';
    if (!type || !KNOWN_PLAIN_JSON_TYPES.has(type)) {
      if (!hasSession) return null;
    }

    const out: ExtraParsedEvent[] = [];
    this.takeSession(row.session_id ?? row.sessionId ?? row.thread_id, out);

    if (type === 'tool_use' || type === 'tool_call') {
      const id = typeof row.tool_id === 'string' ? row.tool_id : typeof row.id === 'string' ? row.id : undefined;
      if (id && !this.openToolCalls.has(id)) {
        this.openToolCalls.add(id);
        out.push({
          kind: 'tool_call',
          toolCallId: id,
          toolCallName:
            (typeof row.tool_name === 'string' && row.tool_name) ||
            (typeof row.name === 'string' && row.name) ||
            'tool',
          args: JSON.stringify(row.parameters ?? row.args ?? row.input ?? {}),
        });
      }
      return out;
    }

    if (type === 'tool_result') {
      const id =
        typeof row.tool_id === 'string'
          ? row.tool_id
          : typeof row.tool_use_id === 'string'
            ? row.tool_use_id
            : undefined;
      if (id && !this.closedToolCalls.has(id)) {
        this.closedToolCalls.add(id);
        out.push({
          kind: 'tool_result',
          toolCallId: id,
          content: toolResultText(row.output ?? row.result ?? row.content),
        });
      }
      return out;
    }

    if (typeof row.delta === 'string' && row.delta) {
      this.emitText(row.delta, out);
    } else if (typeof row.text === 'string' && row.text) {
      this.emitText(row.text, out);
    } else if (typeof row.result === 'string' && row.result && !this.sawAnyText) {
      this.emitText(row.result, out);
    }

    if (row.usage && typeof row.usage === 'object') {
      const u = row.usage as Record<string, unknown>;
      const inputTokens =
        typeof u.input_tokens === 'number'
          ? u.input_tokens
          : typeof u.inputTokens === 'number'
            ? u.inputTokens
            : 0;
      const outputTokens =
        typeof u.output_tokens === 'number'
          ? u.output_tokens
          : typeof u.outputTokens === 'number'
            ? u.outputTokens
            : 0;
      if (inputTokens > 0 || outputTokens > 0) {
        this.emitUsage({ inputTokens, outputTokens }, out);
      }
    }

    return out.length > 0 || hasSession ? out : null;
  }
}

interface ClaudeStyleUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface GeminiStreamLine {
  type?: string;
  session_id?: string;
  model?: string;
  role?: string;
  content?: unknown;
  delta?: boolean;
  tool_id?: string;
  id?: string;
  tool_call_id?: string;
  tool_name?: string;
  name?: string;
  parameters?: unknown;
  args?: unknown;
  status?: string;
  output?: unknown;
  result?: unknown;
  error?: { message?: string } | string;
  severity?: string;
  message?: string;
  response?: string;
  stats?: {
    input_tokens?: number;
    output_tokens?: number;
    cached?: number;
    input?: number;
    total_tokens?: number;
  };
}

interface AmpContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
}

interface AmpStreamLine {
  type?: string;
  session_id?: string;
  sessionId?: string;
  thread_id?: string;
  model?: string;
  event?: {
    type?: string;
    delta?: { type?: string; text?: string; thinking?: string };
    usage?: ClaudeStyleUsage;
    message?: { model?: string; usage?: ClaudeStyleUsage };
  };
  message?: {
    model?: string;
    usage?: ClaudeStyleUsage;
    content?: AmpContentBlock[];
  };
  result?: string;
  usage?: ClaudeStyleUsage;
  error?: string;
}
