import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '@/lib/api/core/client';

export type RemoteGitAction =
  | 'diff_preview'
  | 'commit'
  | 'push'
  | 'pull'
  | 'sync_upstream';

export type RemoteGitCommandStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'rejected';

export type RemoteGitCommand = {
  id: number;
  workspaceId: number;
  repoBindingId: number;
  projectId: number;
  machineId: string;
  requestedByUserId: string;
  action: RemoteGitAction | string;
  payload: Record<string, unknown>;
  status: RemoteGitCommandStatus | string;
  stdout: string | null;
  stderr: string | null;
  exitCode: number | null;
  createdAt: string;
  completedAt: string | null;
};

export type RemoteGitListResponse = {
  commands: RemoteGitCommand[];
};

export type QueueRemoteGitInput = {
  action: RemoteGitAction;
  payload?: Record<string, unknown>;
  machineId?: string;
};

export type DraftCommitMessageResponse = {
  message: string;
  subject: string;
  body: string;
  filesChanged: number;
  mode: 'deterministic' | 'llm';
};

export const remoteGitHistoryQueryKey = (bindingId: number) =>
  ['devIntel', 'remoteGit', bindingId, 'history'] as const;

export const remoteGitCommandQueryKey = (commandId: number) =>
  ['devIntel', 'remoteGit', 'command', commandId] as const;

export function isRemoteGitTerminalStatus(status: string | undefined): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'rejected';
}

export const queueRemoteGitAction = (bindingId: number, input: QueueRemoteGitInput) =>
  request<RemoteGitCommand>(`/dev-intel/bindings/${bindingId}/git-actions`, {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const fetchBindingRemoteGitActions = (bindingId: number, limit = 20) =>
  request<RemoteGitListResponse>(`/dev-intel/bindings/${bindingId}/git-actions?limit=${limit}`);

export const fetchRemoteGitCommand = (commandId: number) =>
  request<RemoteGitCommand>(`/dev-intel/git-actions/${commandId}`);

export const draftRemoteCommitMessage = (
  bindingId: number,
  diff: string,
  useLlm = false,
) =>
  request<DraftCommitMessageResponse>(
    `/dev-intel/bindings/${bindingId}/git-actions/draft-commit-message`,
    {
      method: 'POST',
      body: JSON.stringify({ diff, useLlm }),
    },
  );

export function useRemoteGitHistoryQuery(bindingId: number | undefined, enabled = true) {
  return useQuery<RemoteGitListResponse>({
    queryKey: remoteGitHistoryQueryKey(bindingId ?? 0),
    queryFn: () => fetchBindingRemoteGitActions(bindingId!, 20),
    enabled: enabled && bindingId != null,
  });
}

export function useRemoteGitCommandQuery(commandId: number | null) {
  return useQuery<RemoteGitCommand>({
    queryKey: remoteGitCommandQueryKey(commandId ?? 0),
    queryFn: () => fetchRemoteGitCommand(commandId!),
    enabled: commandId != null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (isRemoteGitTerminalStatus(status)) return false;
      return 1000;
    },
  });
}

export function useQueueRemoteGitActionMutation(bindingId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: QueueRemoteGitInput) => queueRemoteGitAction(bindingId!, input),
    onSuccess: (created) => {
      queryClient.setQueryData(remoteGitCommandQueryKey(created.id), created);
      if (bindingId != null) {
        void queryClient.invalidateQueries({ queryKey: remoteGitHistoryQueryKey(bindingId) });
      }
    },
  });
}

export function useDraftCommitMessageMutation(bindingId: number | undefined) {
  return useMutation({
    mutationFn: ({ diff, useLlm = false }: { diff: string; useLlm?: boolean }) =>
      draftRemoteCommitMessage(bindingId!, diff, useLlm),
  });
}
