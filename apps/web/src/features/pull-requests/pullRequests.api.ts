import { request } from '@/lib/api/core/client';
import type {
  MergePullRequestInput,
  MergePullRequestResponse,
  PullRequestDetailResponse,
  SubmitReviewInput,
  SubmitReviewResponse,
  WorkspacePullRequestsResponse,
} from './types';

export const listWorkspacePullRequests = (workspaceId: number) =>
  request<WorkspacePullRequestsResponse>(`/workspaces/${workspaceId}/pull-requests`);

export const getPullRequestDetail = (
  workspaceId: number,
  repositoryId: number,
  prNumber: number,
) =>
  request<PullRequestDetailResponse>(
    `/workspaces/${workspaceId}/pull-requests/${repositoryId}/${prNumber}`,
  );

export const submitPullRequestReview = (
  workspaceId: number,
  repositoryId: number,
  prNumber: number,
  input: SubmitReviewInput,
) =>
  request<SubmitReviewResponse>(
    `/workspaces/${workspaceId}/pull-requests/${repositoryId}/${prNumber}/review`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );

export const mergePullRequest = (
  workspaceId: number,
  repositoryId: number,
  prNumber: number,
  input: MergePullRequestInput,
) =>
  request<MergePullRequestResponse>(
    `/workspaces/${workspaceId}/pull-requests/${repositoryId}/${prNumber}/merge`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
