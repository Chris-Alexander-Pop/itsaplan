'use client';

import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';
import { getPushConfig } from '@/lib/api/endpoints/push';
import {
  getRunnerQueue,
  updateRunExecutionMode,
  type ExecutionMode,
  type RunnerQueuePage,
  type RunnerQueueState,
} from '@/lib/api/endpoints/runnerQueue';
import {
  readPushBrowser,
  subscribeThisBrowser,
  unsubscribeThisBrowser,
  type PushBrowser,
} from '@/utils/webPush';
import { qk } from '@/services/queryKeys';
import { prQueryKeys } from '@/features/pull-requests/pullRequests.service';
import { submitPullRequestReview } from '@/features/pull-requests/pullRequests.api';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

export interface DispatchAgentOption {
  id: number;
  teamId: number;
  teamName: string;
  username: string;
  name: string;
  kind: 'external' | 'internal';
  model: string | null;
  harnessModels: string[];
  executionMode: ExecutionMode;
  harness: string | null;
  runnerState: 'push' | 'online' | 'offline' | 'never' | null;
}

interface DispatchAgentsResponse {
  agents: DispatchAgentOption[];
}

export interface QuickDispatchInput {
  projectRef: string;
  agentId: number;
  prompt: string;
  model?: string | null;
  executionMode: ExecutionMode;
  harness?: string | null;
}

export interface QuickDispatchResult {
  runId: number;
  status: 'queued';
  retryAfterSeconds: number;
  projectRef: string;
  executionMode: ExecutionMode;
  harness: string | null;
}

export interface QueuedApiRunResponse {
  runId: number;
  status: 'queued';
  retryAfterSeconds: number;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const matchMediaStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone;
  return Boolean(matchMediaStandalone || iosStandalone);
}

export async function registerFlightdeckSw(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export function usePwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    setIsStandalone(isStandalonePwa());

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    setDeferredPrompt(null);
    return choice.outcome;
  }, [deferredPrompt]);

  return {
    isInstallable: deferredPrompt !== null && !isStandalone,
    isStandalone,
    promptInstall,
  };
}

export interface MobilePushState {
  loading: boolean;
  configured: boolean;
  supported: boolean;
  ios: boolean;
  permission: NotificationPermission | null;
  subscribed: boolean;
  busy: boolean;
  error: string | null;
  toggle: () => Promise<void>;
}

export function useMobilePushAlerts(): MobilePushState {
  const [browser, setBrowser] = useState<PushBrowser | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const configQuery = useQuery({
    queryKey: ['mobile', 'push-config'] as const,
    queryFn: getPushConfig,
    staleTime: 60_000,
    retry: false,
  });

  const configured = Boolean(configQuery.data?.enabled && configQuery.data?.publicKey);
  const publicKey = configQuery.data?.publicKey ?? null;

  const refreshBrowserState = useCallback(async () => {
    if (!publicKey || typeof window === 'undefined') {
      setBrowser(null);
      return;
    }
    try {
      setBrowser(await readPushBrowser(publicKey));
    } catch {
      setBrowser(null);
    }
  }, [publicKey]);

  useEffect(() => {
    void refreshBrowserState();
  }, [refreshBrowserState]);

  const toggle = useCallback(async () => {
    if (!publicKey || busy) return;
    setError(null);
    setBusy(true);
    try {
      const subscribed = Boolean(browser?.supported && browser.endpoint);
      if (subscribed) {
        await unsubscribeThisBrowser();
      } else {
        await registerFlightdeckSw();
        const permission = await subscribeThisBrowser(publicKey);
        if (permission === 'denied') {
          setError('Notifications are blocked in your browser settings.');
        }
      }
      await refreshBrowserState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update push alerts.');
    } finally {
      setBusy(false);
    }
  }, [browser, busy, publicKey, refreshBrowserState]);

  return {
    loading: configQuery.isLoading,
    configured,
    supported: browser ? browser.supported : true,
    ios: browser && !browser.supported ? browser.ios : false,
    permission: browser?.supported ? browser.permission : null,
    subscribed: Boolean(browser?.supported && browser.endpoint),
    busy,
    error,
    toggle,
  };
}

export function useDispatchAgentsQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: ['pull-requests', 'dispatch-agents', workspaceId ?? 0] as const,
    queryFn: () =>
      request<DispatchAgentsResponse>(`/workspaces/${workspaceId}/pull-requests/dispatch-agents`),
    enabled: workspaceId != null,
    staleTime: 30_000,
  });
}

export async function quickDispatchAgentRun(
  input: QuickDispatchInput,
): Promise<QuickDispatchResult> {
  const trimmedPrompt = input.prompt.trim();
  const trimmedModel = input.model?.trim();
  const projectKey = encodeURIComponent(input.projectRef);

  const queued = await request<QueuedApiRunResponse>(
    `/projects/${projectKey}/ai-agents/${input.agentId}/run`,
    {
      method: 'POST',
      body: JSON.stringify({
        prompt: trimmedPrompt,
        ...(trimmedModel ? { model: trimmedModel } : {}),
      }),
    },
  );

  try {
    await updateRunExecutionMode(queued.runId, {
      executionMode: input.executionMode,
      harness: input.harness ?? null,
    });
  } catch {
    // Some internal agents or older backends reject execution mode overrides on queued runs.
  }

  return {
    ...queued,
    projectRef: input.projectRef,
    executionMode: input.executionMode,
    harness: input.harness ?? null,
  };
}

export function useQuickDispatchMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: quickDispatchAgentRun,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.runnerQueue });
      if (workspaceId != null) {
        void qc.invalidateQueries({ queryKey: qk.devIntel(workspaceId) });
      }
    },
  });
}

export function useWorkspaceRunsQuery(
  workspaceId: number | undefined,
  state?: RunnerQueueState,
  pageSize = 15,
) {
  return useQuery<RunnerQueuePage>({
    queryKey: [...qk.runnerQueue, 'mobile', workspaceId ?? 0, state ?? 'all', pageSize] as const,
    queryFn: () =>
      getRunnerQueue(`/workspaces/${workspaceId}`, {
        page: 1,
        pageSize,
        state,
      }),
    enabled: workspaceId != null,
    staleTime: 15_000,
  });
}

export function useQuickApprovePrMutation(workspaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ repositoryId, prNumber }: { repositoryId: number; prNumber: number }) => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return submitPullRequestReview(workspaceId, repositoryId, prNumber, { event: 'APPROVE' });
    },
    onSuccess: (_, variables) => {
      if (workspaceId == null) return;
      void qc.invalidateQueries({
        queryKey: prQueryKeys.detail(workspaceId, variables.repositoryId, variables.prNumber),
      });
      void qc.invalidateQueries({ queryKey: prQueryKeys.all(workspaceId) });
    },
  });
}

export function pickDefaultDispatchAgent(
  agents: DispatchAgentOption[],
): DispatchAgentOption | undefined {
  return (
    agents.find(
      (a) => a.kind === 'external' && (a.runnerState === 'online' || a.runnerState === 'push'),
    ) ??
    agents.find((a) => a.kind === 'external') ??
    agents[0]
  );
}
