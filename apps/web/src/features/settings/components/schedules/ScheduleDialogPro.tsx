'use client';

import { useState, type ReactNode } from 'react';
import { Clock, Repeat, SquareKanban, Zap } from 'lucide-react';
import type { ProjectAgent } from '@/lib/api/endpoints/agents';
import type { Column } from '@/lib/api/endpoints/columns';
import type {
  AgentSchedule,
  AgentScheduleInput,
  AgentScheduleType,
} from '@/lib/api/endpoints/agentSchedules';
import Modal from '@/components/common/overlay/Modal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { delaySecFromMinutes } from '@/utils/runDelay';
import { nineOClock, parseScheduleInput } from '../../utils/cronSchedule';
import { ownOrFirst } from '../../utils/schedulePicks';
import { SettingsScheduleField } from './SettingsScheduleField';
import { SettingsScheduleInput } from './SettingsScheduleInput';
import { SettingsScheduleRunnerHint } from './SettingsScheduleRunnerHint';
import { SettingsScheduleStatusFields } from './SettingsScheduleStatusFields';
import { SettingsScheduleTaskField } from './SettingsScheduleTaskField';

type ProScheduleMode = 'cron' | 'interval' | 'status' | 'event';
type IntervalUnit = 'minutes' | 'hours' | 'days';

const EVENT_TRIGGERS = [
  { value: 'issue.created', label: 'Issue created' },
  { value: 'issue.updated', label: 'Issue updated' },
  { value: 'issue.commented', label: 'Comment added' },
  { value: 'pr.opened', label: 'Pull request opened' },
  { value: 'pr.merged', label: 'Pull request merged' },
  { value: 'ci.failed', label: 'CI workflow failed' },
  { value: 'custom', label: 'Custom event' },
] as const;

function intervalToCron(value: number, unit: IntervalUnit, hourUtc: number): string {
  const safe = Math.max(1, Math.floor(value));
  if (unit === 'minutes') {
    const step = Math.min(59, safe);
    return step === 1 ? '* * * * *' : `*/${step} * * * *`;
  }
  if (unit === 'hours') {
    const step = Math.min(23, safe);
    return step === 1 ? '0 * * * *' : `0 */${step} * * *`;
  }
  const step = Math.min(31, safe);
  const hour = Math.max(0, Math.min(23, Math.floor(hourUtc)));
  return step === 1 ? `0 ${hour} * * *` : `0 ${hour} */${step} * *`;
}

function detectInitialMode(initial?: AgentSchedule): ProScheduleMode {
  if (!initial) return 'cron';
  if (initial.type === 'status') return 'status';
  if (initial.type === 'event') return 'event';
  if (initial.type === 'interval') return 'interval';
  return 'cron';
}

// Drop-in replacement for SettingsScheduleDialog with full cron, interval, status,
// and event schedule modes enabled without any Pro lockouts.
export function ScheduleDialogPro({
  projectKey,
  scope,
  notice,
  agents,
  columns,
  initial,
  saving,
  onSave,
  onClose,
}: {
  projectKey: string;
  scope?: ReactNode;
  notice?: ReactNode;
  agents: ProjectAgent[];
  columns: Column[];
  initial?: AgentSchedule;
  saving: boolean;
  onSave: (value: AgentScheduleInput) => Promise<void>;
  onClose: () => void;
}) {
  const [pickedAgentId, setAgentId] = useState(String(initial?.agentId ?? ''));
  const [name, setName] = useState(initial?.name ?? '');
  const [mode, setMode] = useState<ProScheduleMode>(detectInitialMode(initial));
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');

  // Cron fields
  const [scheduleInput, setScheduleInput] = useState(
    initial?.cron ?? `Every day at ${nineOClock()}`,
  );

  // Interval fields (compiled to a valid 5-field UTC cron expression on save)
  const [intervalValue, setIntervalValue] = useState('30');
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>('minutes');
  const [intervalHourUtc, setIntervalHourUtc] = useState('9');

  // Status fields
  const [pickedColumnId, setColumnId] = useState(String(initial?.columnId ?? ''));
  const [delayMin, setDelayMin] = useState(String(Math.round((initial?.delaySec ?? 0) / 60)));

  // Event fields
  const initialOptions = initial?.options ?? {};
  const [eventType, setEventType] = useState(
    typeof initialOptions.eventType === 'string' ? initialOptions.eventType : 'issue.created',
  );
  const [eventFilter, setEventFilter] = useState(
    typeof initialOptions.filter === 'string' ? initialOptions.filter : '',
  );

  const agentId = ownOrFirst(pickedAgentId, agents, !!initial);
  const columnId = ownOrFirst(pickedColumnId, columns, !!initial);
  const selectedAgent = agents.find((a) => String(a.id) === agentId) ?? null;

  const isCron = mode === 'cron';
  const isInterval = mode === 'interval';
  const isStatus = mode === 'status';
  const isEvent = mode === 'event';

  const parsedSchedule = parseScheduleInput(scheduleInput);
  const numericInterval = Number(intervalValue);
  const computedIntervalCron = intervalToCron(
    Number.isFinite(numericInterval) ? numericInterval : 1,
    intervalUnit,
    Number(intervalHourUtc) || 0,
  );

  const isValid =
    Number(agentId) > 0 &&
    name.trim().length > 0 &&
    name.trim().length <= 120 &&
    prompt.trim().length <= 20_000 &&
    (isCron
      ? prompt.trim().length > 0 && scheduleInput.length <= 120 && parsedSchedule.ok
      : isInterval
        ? prompt.trim().length > 0 && Number.isFinite(numericInterval) && numericInterval >= 1
        : isStatus
          ? Number(columnId) > 0
          : eventType.trim().length > 0);

  async function submit() {
    if (!isValid) return;

    const apiType: AgentScheduleType = isInterval ? 'cron' : mode;
    const base: AgentScheduleInput = {
      agentId: Number(agentId),
      name: name.trim(),
      prompt: prompt.trim(),
      status: initial?.status ?? 'active',
      ...(initial ? {} : { type: apiType }),
    };

    if (isCron) {
      if (parsedSchedule.ok) await onSave({ ...base, cron: parsedSchedule.cron });
    } else if (isInterval) {
      await onSave({ ...base, cron: computedIntervalCron });
    } else if (isStatus) {
      await onSave({
        ...base,
        columnId: Number(columnId),
        delaySec: delaySecFromMinutes(delayMin),
      });
    } else if (isEvent) {
      await onSave({
        ...base,
        options: {
          ...initialOptions,
          eventType,
          ...(eventFilter.trim() ? { filter: eventFilter.trim() } : {}),
        },
      });
    }
  }

  return (
    <Modal
      title={initial ? 'Edit schedule' : 'New schedule'}
      description="Automate agent runs with cron expressions, repeating intervals, board status changes, or event triggers."
      scope={scope ?? projectKey}
      onClose={onClose}
      wide
    >
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {notice}
        <div className="grid gap-4 sm:grid-cols-2">
          <SettingsScheduleField htmlFor="schedule-name" label="Name">
            <Input
              id="schedule-name"
              autoFocus
              required
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Daily triage summary"
            />
          </SettingsScheduleField>
          <SettingsScheduleField htmlFor="schedule-agent" label="Agent">
            <Select value={agentId} onValueChange={setAgentId}>
              <SelectTrigger id="schedule-agent" className="w-full" aria-required="true">
                <SelectValue placeholder="Select an agent" />
              </SelectTrigger>
              <SelectContent>
                {agents.map((agent) => (
                  <SelectItem key={agent.id} value={String(agent.id)}>
                    {agent.name}
                    <span className="text-xs text-muted-foreground">{agent.kind}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsScheduleField>
        </div>

        {selectedAgent?.kind === 'external' && (
          <SettingsScheduleRunnerHint agentId={selectedAgent.id} />
        )}

        {!initial && (
          <SettingsScheduleField htmlFor="schedule-mode" label="Trigger type">
            <Select value={mode} onValueChange={(next) => setMode(next as ProScheduleMode)}>
              <SelectTrigger id="schedule-mode" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cron">
                  <Clock />
                  Cron schedule (UTC)
                </SelectItem>
                <SelectItem value="interval">
                  <Repeat />
                  Repeating interval
                </SelectItem>
                <SelectItem value="status">
                  <SquareKanban />
                  Board status change
                </SelectItem>
                <SelectItem value="event">
                  <Zap />
                  Event trigger
                </SelectItem>
              </SelectContent>
            </Select>
          </SettingsScheduleField>
        )}

        <SettingsScheduleTaskField
          optional={!isCron && !isInterval}
          value={prompt}
          onChange={setPrompt}
        />

        <div className="border-t border-border/50 pt-4">
          {isCron && (
            <SettingsScheduleField htmlFor="schedule-input" label="Schedule (UTC)">
              <SettingsScheduleInput
                id="schedule-input"
                value={scheduleInput}
                onChange={setScheduleInput}
              />
            </SettingsScheduleField>
          )}

          {isInterval && (
            <div className="space-y-2">
              <div className="grid gap-4 sm:grid-cols-3">
                <SettingsScheduleField htmlFor="interval-every" label="Repeat every">
                  <Input
                    id="interval-every"
                    type="number"
                    min="1"
                    max={intervalUnit === 'minutes' ? 59 : intervalUnit === 'hours' ? 23 : 31}
                    value={intervalValue}
                    onChange={(e) => setIntervalValue(e.target.value)}
                  />
                </SettingsScheduleField>
                <SettingsScheduleField htmlFor="interval-unit" label="Unit">
                  <Select
                    value={intervalUnit}
                    onValueChange={(v) => setIntervalUnit(v as IntervalUnit)}
                  >
                    <SelectTrigger id="interval-unit" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="minutes">Minutes</SelectItem>
                      <SelectItem value="hours">Hours</SelectItem>
                      <SelectItem value="days">Days</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingsScheduleField>
                {intervalUnit === 'days' && (
                  <SettingsScheduleField htmlFor="interval-hour" label="Hour (UTC)">
                    <Input
                      id="interval-hour"
                      type="number"
                      min="0"
                      max="23"
                      value={intervalHourUtc}
                      onChange={(e) => setIntervalHourUtc(e.target.value)}
                    />
                  </SettingsScheduleField>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Compiled cron: <code className="font-mono">{computedIntervalCron}</code> (UTC)
              </p>
            </div>
          )}

          {isStatus && (
            <SettingsScheduleStatusFields
              columns={columns}
              columnId={columnId}
              onColumnChange={setColumnId}
              delayMin={delayMin}
              onDelayChange={setDelayMin}
            />
          )}

          {isEvent && (
            <div className="grid gap-4 sm:grid-cols-2">
              <SettingsScheduleField htmlFor="event-type" label="Event">
                <Select value={eventType} onValueChange={setEventType}>
                  <SelectTrigger id="event-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EVENT_TRIGGERS.map((ev) => (
                      <SelectItem key={ev.value} value={ev.value}>
                        {ev.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsScheduleField>
              <SettingsScheduleField htmlFor="event-filter" label="Filter (optional)">
                <Input
                  id="event-filter"
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value)}
                  placeholder="e.g. label:bug or branch:main"
                />
              </SettingsScheduleField>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border/50 pt-4">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={!isValid || saving}>
            {saving ? 'Saving…' : initial ? 'Save schedule' : 'Create schedule'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default ScheduleDialogPro;
