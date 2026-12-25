import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPullRequestDetail,
  listWorkspacePullRequests,
  mergePullRequest,
  submitPullRequestReview,
} from './pullRequests.api';
import type { MergePullRequestInput, SubmitReviewInput } from './types';

export const prQueryKeys = {
  all: (workspaceId: number) => ['pull-requests', workspaceId] as const,
  detail: (workspaceId: number, repositoryId: number, prNumber: number) =>
    ['pull-requests', workspaceId, repositoryId, prNumber] as const,
};

export function usePullRequestsQuery(workspaceId: number | undefined) {
  return useQuery({
    queryKey: prQueryKeys.all(workspaceId ?? 0),
    queryFn: () => listWorkspacePullRequests(workspaceId!),
    enabled: workspaceId != null,
    staleTime: 30_000,
  });
}

export function usePullRequestDetailQuery(
  workspaceId: number | undefined,
  repositoryId: number | undefined,
  prNumber: number | undefined,
) {
  return useQuery({
    queryKey: prQueryKeys.detail(workspaceId ?? 0, repositoryId ?? 0, prNumber ?? 0),
    queryFn: () => getPullRequestDetail(workspaceId!, repositoryId!, prNumber!),
    enabled: workspaceId != null && repositoryId != null && prNumber != null,
  });
}

export function useSubmitReviewMutation(
  workspaceId: number | undefined,
  repositoryId: number,
  prNumber: number,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SubmitReviewInput) => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return submitPullRequestReview(workspaceId, repositoryId, prNumber, input);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({
        queryKey: prQueryKeys.detail(workspaceId, repositoryId, prNumber),
      });
      void queryClient.invalidateQueries({ queryKey: prQueryKeys.all(workspaceId) });
    },
  });
}

export function useMergePullRequestMutation(
  workspaceId: number | undefined,
  repositoryId: number,
  prNumber: number,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: MergePullRequestInput) => {
      if (workspaceId == null) throw new Error('Workspace is not loaded');
      return mergePullRequest(workspaceId, repositoryId, prNumber, input);
    },
    onSuccess: () => {
      if (workspaceId == null) return;
      void queryClient.invalidateQueries({
        queryKey: prQueryKeys.detail(workspaceId, repositoryId, prNumber),
      });
      void queryClient.invalidateQueries({ queryKey: prQueryKeys.all(workspaceId) });
    },
  });
}
