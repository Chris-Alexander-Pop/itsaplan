'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2Icon,
  Loader2Icon,
  MicIcon,
  MicOffIcon,
  PinIcon,
  SearchIcon,
  SendIcon,
  SparklesIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import type { ExecutionMode } from '@/lib/api/endpoints/runnerQueue';
import { useWorkspaceSlug } from '@/hooks/useWorkspaceSlug';
import { runnerQueuePath } from '@/utils/paths';
import ExecutionModeToggle from '@/features/runner-queue/components/ExecutionModeToggle';
import {
  getDirtyTotal,
  type MultigitRepoItem,
} from '@/features/dev-intel/multigit.service';
import type { EnrichedReadyQueueItem } from '@/features/dev-intel/commandCenter.service';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import {
  pickDefaultDispatchAgent,
  useDispatchAgentsQuery,
  useQuickDispatchMutation,
  type DispatchAgentOption,
  type QuickDispatchResult,
} from './mobile.service';

export interface QuickDispatchPrefill {
  projectRef?: string;
  prompt?: string;
  label?: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike {
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function formatAgentLabel(agent: DispatchAgentOption): string {
  const status =
    agent.kind === 'internal'
      ? 'internal'
      : agent.runnerState === 'online'
        ? 'online'
        : agent.runnerState === 'push'
          ? 'push'
          : agent.runnerState === 'offline'
            ? 'offline'
            : 'external';
  return `@${agent.username} (${status})`;
}

export interface MobileQuickDispatchFormProps {
  workspaceId: number;
  repos: MultigitRepoItem[];
  readyTasks: EnrichedReadyQueueItem[];
  prefill?: QuickDispatchPrefill | null;
  onDispatched?: (result: QuickDispatchResult) => void;
  className?: string;
}

export function MobileQuickDispatchForm({
  workspaceId,
  repos,
  readyTasks,
  prefill,
  onDispatched,
  className,
}: MobileQuickDispatchFormProps) {
  const ws = useWorkspaceSlug();
  const modelListId = useId();
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const agentsQuery = useDispatchAgentsQuery(workspaceId);
  const dispatchMutation = useQuickDispatchMutation(workspaceId);
  const agents = useMemo(() => agentsQuery.data?.agents ?? [], [agentsQuery.data]);

  const sortedRepos = useMemo(() => {
    return [...repos].sort((a, b) => {
      const aPinned = a.portfolioMeta?.isPinned ? 1 : 0;
      const bPinned = b.portfolioMeta?.isPinned ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      const aDirty = getDirtyTotal(a) > 0 ? 1 : 0;
      const bDirty = getDirtyTotal(b) > 0 ? 1 : 0;
      if (aDirty !== bDirty) return bDirty - aDirty;
      if (a.attentionScore !== b.attentionScore) return b.attentionScore - a.attentionScore;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [repos]);

  const [repoSearch, setRepoSearch] = useState('');
  const [selectedProjectRef, setSelectedProjectRef] = useState<string>(
    prefill?.projectRef ?? sortedRepos[0]?.projectRef ?? readyTasks[0]?.projectRef ?? '',
  );
  const [prompt, setPrompt] = useState(prefill?.prompt ?? '');
  const [selectedAgentId, setSelectedAgentId] = useState<number | null>(null);
  const [model, setModel] = useState('');
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('headless');
  const [listening, setListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [lastResult, setLastResult] = useState<QuickDispatchResult | null>(null);

  useEffect(() => {
    setSpeechSupported(getSpeechRecognitionCtor() !== null);
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  // Apply external prefill whenever a Next Up task is tapped.
  useEffect(() => {
    if (!prefill) return;
    if (prefill.projectRef) setSelectedProjectRef(prefill.projectRef);
    if (prefill.prompt != null) setPrompt(prefill.prompt);
    setLastResult(null);
  }, [prefill]);

  // Ensure a default project is selected once repos or ready tasks load.
  useEffect(() => {
    if (selectedProjectRef) return;
    const fallback = sortedRepos[0]?.projectRef ?? readyTasks[0]?.projectRef ?? '';
    if (fallback) setSelectedProjectRef(fallback);
  }, [readyTasks, selectedProjectRef, sortedRepos]);

  const selectedAgent = useMemo(
    () =>
      (selectedAgentId != null ? agents.find((a) => a.id === selectedAgentId) : undefined) ??
      pickDefaultDispatchAgent(agents),
    [agents, selectedAgentId],
  );

  useEffect(() => {
    if (!selectedAgent) return;
    if (selectedAgentId === null) setSelectedAgentId(selectedAgent.id);
    setExecutionMode(selectedAgent.executionMode);
    setModel(selectedAgent.model ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgent?.id]);

  const filteredRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return sortedRepos;
    return sortedRepos.filter((repo) =>
      `${repo.displayName} ${repo.projectName} ${repo.projectRef} ${repo.repoKey}`
        .toLowerCase()
        .includes(q),
    );
  }, [repoSearch, sortedRepos]);

  const handleToggleVoice = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    recognition.onresult = (event) => {
      const chunks: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result?.[0]?.transcript) chunks.push(result[0].transcript.trim());
      }
      const text = chunks.join(' ').trim();
      if (text) {
        setPrompt((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
      }
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const handleApplyReadyTask = (task: EnrichedReadyQueueItem) => {
    setSelectedProjectRef(task.projectRef);
    const claimHint = task.claimCommand ? `\n\nClaim command: \`${task.claimCommand}\`` : '';
    setPrompt(`Work on ${task.identifier}: ${task.title}${claimHint}`);
    setLastResult(null);
  };

  const handleDispatch = () => {
    const targetProject = selectedProjectRef.trim();
    const targetPrompt = prompt.trim();
    if (!targetProject) {
      toast.error('Choose a project or repo first.');
      return;
    }
    if (!selectedAgent) {
      toast.error('Select an agent first.');
      return;
    }
    if (!targetPrompt) {
      toast.error('Describe the task for the agent.');
      return;
    }

    dispatchMutation.mutate(
      {
        projectRef: targetProject,
        agentId: selectedAgent.id,
        prompt: targetPrompt,
        model: model.trim() || null,
        executionMode,
        harness: selectedAgent.harness,
      },
      {
        onSuccess: (result) => {
          setLastResult(result);
          toast.success(`Dispatched run #${result.runId} to @${selectedAgent.username}.`);
          onDispatched?.(result);
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : 'Failed to dispatch agent run.');
        },
      },
    );
  };

  const runStatusUrl = lastResult
    ? `${runnerQueuePath(ws, lastResult.projectRef)}/${lastResult.runId}`
    : null;

  const canSubmit =
    Boolean(selectedProjectRef.trim()) &&
    Boolean(selectedAgent) &&
    Boolean(prompt.trim()) &&
    !dispatchMutation.isPending;

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      {/* 1. Project / Repo picker */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">Project / Repo</label>
          {selectedProjectRef && (
            <span className="truncate font-mono text-[11px] text-subtle-foreground">
              {selectedProjectRef}
            </span>
          )}
        </div>

        {sortedRepos.length > 4 && (
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle-foreground" />
            <Input
              value={repoSearch}
              onChange={(event) => setRepoSearch(event.target.value)}
              placeholder="Filter repos…"
              aria-label="Filter repositories"
              className="h-9 bg-muted/50 pl-8 text-sm"
            />
          </div>
        )}

        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {filteredRepos.length === 0 ? (
            <span className="py-1 text-xs text-muted-foreground">
              {repos.length === 0 ? 'Loading repos…' : 'No matching repos'}
            </span>
          ) : (
            filteredRepos.map((repo) => {
              const active = selectedProjectRef === repo.projectRef;
              const dirty = getDirtyTotal(repo);
              return (
                <button
                  key={`${repo.bindingId}-${repo.projectRef}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedProjectRef(repo.projectRef)}
                  className={cn(
                    'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-secondary text-secondary-foreground hover:bg-accent',
                  )}
                >
                  {repo.portfolioMeta?.isPinned && <PinIcon className="size-3 shrink-0" />}
                  <span>{repo.displayName}</span>
                  {dirty > 0 && (
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.2 text-[10px] font-semibold',
                        active
                          ? 'bg-primary-foreground/20 text-primary-foreground'
                          : 'bg-warning/15 text-warning',
                      )}
                    >
                      {dirty}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Optional quick prefill from Ready Queue */}
      {readyTasks.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <SparklesIcon className="size-3" />
            Ready Queue quick fill
          </span>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {readyTasks.slice(0, 6).map((task) => (
              <button
                key={task.issueId}
                type="button"
                onClick={() => handleApplyReadyTask(task)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 text-xs text-foreground transition-colors hover:bg-accent"
              >
                <span className="font-mono text-[11px] text-subtle-foreground">
                  {task.identifier}
                </span>
                <span className="max-w-[160px] truncate">{task.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2. Prompt with optional voice dictation */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`quick-dispatch-prompt-${modelListId}`} className="text-xs font-medium text-muted-foreground">
            Task prompt
          </label>
          {speechSupported && (
            <Button
              type="button"
              size="sm"
              variant={listening ? 'destructive' : 'ghost'}
              onClick={handleToggleVoice}
              className="h-7 gap-1 px-2 text-xs"
              aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
            >
              {listening ? (
                <>
                  <MicOffIcon className="size-3.5" />
                  Listening…
                </>
              ) : (
                <>
                  <MicIcon className="size-3.5" />
                  Dictate
                </>
              )}
            </Button>
          )}
        </div>
        <Textarea
          id={`quick-dispatch-prompt-${modelListId}`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Fix failing test, ship PR tweak, or tap a Ready Queue task…"
          rows={3}
          disabled={dispatchMutation.isPending}
          className="resize-none bg-muted/40 text-sm"
        />
      </div>

      {/* 3. Agent, model & execution mode */}
      <div className="flex flex-col gap-2.5">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`quick-dispatch-agent-${modelListId}`} className="text-xs font-medium text-muted-foreground">
              Agent
            </label>
            <select
              id={`quick-dispatch-agent-${modelListId}`}
              value={selectedAgent?.id ?? ''}
              onChange={(event) => {
                const next = Number(event.target.value);
                setSelectedAgentId(Number.isFinite(next) ? next : null);
              }}
              disabled={agentsQuery.isLoading || agents.length === 0 || dispatchMutation.isPending}
              className="h-10 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {agentsQuery.isLoading ? (
                <option value="">Loading agents…</option>
              ) : agents.length === 0 ? (
                <option value="">No dispatch agents</option>
              ) : (
                agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {formatAgentLabel(agent)}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={`quick-dispatch-model-${modelListId}`} className="text-xs font-medium text-muted-foreground">
              Model (optional)
            </label>
            <Input
              id={`quick-dispatch-model-${modelListId}`}
              list={modelListId}
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="Agent default"
              disabled={dispatchMutation.isPending}
              className="h-10 bg-background text-sm"
            />
            <datalist id={modelListId}>
              {(selectedAgent?.harnessModels ?? []).map((candidate) => (
                <option key={candidate} value={candidate} />
              ))}
            </datalist>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">Mode</span>
          <ExecutionModeToggle
            size="default"
            value={executionMode}
            onChange={setExecutionMode}
            disabled={dispatchMutation.isPending}
          />
        </div>
      </div>

      {/* 4. Big thumb-friendly dispatch button */}
      <Button
        type="button"
        disabled={!canSubmit}
        onClick={handleDispatch}
        className="h-12 w-full gap-2 rounded-xl text-sm font-semibold"
      >
        {dispatchMutation.isPending ? (
          <>
            <Loader2Icon className="size-4 animate-spin" />
            Dispatching…
          </>
        ) : (
          <>
            <SendIcon className="size-4" />
            Dispatch Now
          </>
        )}
      </Button>

      {lastResult && runStatusUrl && (
        <Link
          href={runStatusUrl}
          className="flex h-11 items-center justify-between rounded-xl bg-emerald-500/10 px-3.5 text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-400"
        >
          <span className="inline-flex items-center gap-2">
            <CheckCircle2Icon className="size-4 shrink-0" />
            Run #{lastResult.runId} queued ({lastResult.executionMode})
          </span>
          <span className="text-xs underline underline-offset-2">View status</span>
        </Link>
      )}
    </div>
  );
}

export interface MobileQuickDispatchSheetProps extends MobileQuickDispatchFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MobileQuickDispatchSheet({
  open,
  onOpenChange,
  prefill,
  ...formProps
}: MobileQuickDispatchSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="max-h-[90dvh] overflow-y-auto rounded-t-2xl border-t px-4 pb-8 pt-4"
      >
        <SheetHeader className="px-0 pb-3 text-left">
          <SheetTitle className="text-base font-semibold">Quick Dispatch</SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            {prefill?.label
              ? `Prefilled from ${prefill.label}`
              : 'Launch an agent run in two taps.'}
          </SheetDescription>
        </SheetHeader>
        <MobileQuickDispatchForm prefill={prefill} {...formProps} />
      </SheetContent>
    </Sheet>
  );
}
