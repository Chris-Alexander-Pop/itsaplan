'use client';

import { Cpu, SquareTerminal } from 'lucide-react';
import type { ExecutionMode, ExecutionTerminal } from '@/lib/api/endpoints/runnerQueue';
import {
  useAgentExecutionModeQuery,
  useUpdateAgentExecutionMode,
} from '@/services/runnerQueue.service';
import { cn } from '@/lib/utils';

const TERMINALS: { value: ExecutionTerminal; label: string }[] = [
  { value: 'ghostty', label: 'Ghostty' },
  { value: 'tmux', label: 'tmux' },
  { value: 'kitty', label: 'kitty' },
  { value: 'custom', label: 'Custom' },
];

export default function ExecutionModeToggle({
  value,
  onChange,
  disabled = false,
  size = 'sm',
  className,
}: {
  value: ExecutionMode;
  onChange: (mode: ExecutionMode) => void;
  disabled?: boolean;
  size?: 'sm' | 'default';
  className?: string;
}) {
  const options: {
    mode: ExecutionMode;
    label: string;
    title: string;
    Icon: typeof Cpu;
  }[] = [
    {
      mode: 'headless',
      label: 'Headless',
      title: 'Run silently in the background and stream live output',
      Icon: Cpu,
    },
    {
      mode: 'interactive',
      label: 'Interactive',
      title: 'Open in a local terminal window',
      Icon: SquareTerminal,
    },
  ];

  return (
    <div
      role="group"
      aria-label="Execution mode"
      className={cn(
        'inline-flex items-center rounded-md border bg-muted/40 p-0.5',
        disabled && 'opacity-60',
        className,
      )}
    >
      {options.map(({ mode, label, title, Icon }) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            type="button"
            title={title}
            aria-label={label}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
              if (!active) onChange(mode);
            }}
            className={cn(
              'inline-flex items-center gap-1 rounded-[5px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed',
              size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7 px-2.5 text-[13px]',
              active
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon aria-hidden className={size === 'sm' ? 'size-3' : 'size-3.5'} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function AgentExecutionModeControl({
  agentId,
  disabled = false,
  showTerminal = false,
  className,
}: {
  agentId: number;
  disabled?: boolean;
  showTerminal?: boolean;
  className?: string;
}) {
  const query = useAgentExecutionModeQuery(agentId);
  const update = useUpdateAgentExecutionMode(agentId);
  const currentMode: ExecutionMode = query.data?.executionMode ?? 'headless';
  const currentTerminal: ExecutionTerminal = query.data?.terminal ?? 'ghostty';
  const busy = disabled || update.isPending;

  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <ExecutionModeToggle
        value={currentMode}
        disabled={busy}
        onChange={(executionMode) =>
          update.mutate({
            executionMode,
            harness: query.data?.harness ?? null,
            terminal: currentTerminal,
          })
        }
      />
      {showTerminal && currentMode === 'interactive' && (
        <select
          aria-label="Preferred terminal"
          value={currentTerminal}
          disabled={busy}
          onChange={(event) =>
            update.mutate({
              executionMode: currentMode,
              harness: query.data?.harness ?? null,
              terminal: event.target.value as ExecutionTerminal,
            })
          }
          className="h-7 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {TERMINALS.map((term) => (
            <option key={term.value} value={term.value}>
              {term.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
