export type PullRequestCiStatus = 'success' | 'failure' | 'pending' | 'running' | 'unknown';

export type PullRequestReviewDecision =
  | 'approved'
  | 'changes_requested'
  | 'review_required'
  | 'commented'
  | 'none';

export type PullRequestState = 'open' | 'closed' | 'merged';

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface PullRequestAuthor {
  login: string;
  avatarUrl: string | null;
}

export interface PullRequestLabel {
  name: string;
  color: string | null;
}

export interface LinkedIssueRef {
  issueId: number;
  identifier: string;
  title: string;
  projectId: number;
  projectRef: string;
  sequenceNumber: number;
  beadId: string | null;
  beadStatus: string | null;
}

export interface EnrichedPullRequest {
  repositoryId: number;
  repositoryFullName: string;
  provider: string;
  projectId: number;
  projectRef: string;
  projectName: string;
  number: number;
  title: string;
  body: string;
  state: PullRequestState;
  draft: boolean;
  author: PullRequestAuthor;
  headBranch: string;
  baseBranch: string;
  headSha: string | null;
  htmlUrl: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeable: boolean | null;
  reviewDecision: PullRequestReviewDecision;
  ciStatus: PullRequestCiStatus;
  labels: PullRequestLabel[];
  createdAt: string;
  updatedAt: string;
  linkedIssues: LinkedIssueRef[];
}

export interface PullRequestRepoError {
  repositoryId: number;
  repositoryFullName: string;
  provider: string;
  error: string;
}

export interface WorkspacePullRequestsResponse {
  pullRequests: EnrichedPullRequest[];
  errors: PullRequestRepoError[];
  fetchedAt: string;
}

export interface PullRequestFile {
  filename: string;
  previousFilename: string | null;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  patch: string | null;
}

export interface PullRequestReview {
  id: string;
  author: PullRequestAuthor;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  body: string;
  submittedAt: string;
  htmlUrl: string | null;
}

export interface PullRequestComment {
  id: string;
  author: PullRequestAuthor;
  body: string;
  path: string | null;
  line: number | null;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string | null;
  kind: 'issue_comment' | 'review_comment';
}

export interface PullRequestCheck {
  id: string;
  name: string;
  status: PullRequestCiStatus;
  conclusion: string | null;
  url: string | null;
  updatedAt: string | null;
}

export interface PullRequestDetailResponse {
  pullRequest: EnrichedPullRequest;
  files: PullRequestFile[];
  reviews: PullRequestReview[];
  comments: PullRequestComment[];
  checks: PullRequestCheck[];
}

export interface InlineReviewCommentInput {
  path: string;
  line?: number;
  newLine?: number;
  oldLine?: number;
  side?: 'LEFT' | 'RIGHT';
  body: string;
}

export interface SubmitReviewInput {
  event: ReviewEvent;
  body?: string;
  commitId?: string;
  comments?: InlineReviewCommentInput[];
}

export interface SubmitReviewResponse {
  id: string | null;
  state: string | null;
  htmlUrl: string | null;
}

export interface MergePullRequestInput {
  method: MergeMethod;
  commitTitle?: string;
  commitMessage?: string;
  sha?: string;
  deleteBranch?: boolean;
}

export interface MergePullRequestResponse {
  merged: boolean;
  sha: string | null;
  message: string | null;
}

export type PullRequestFilterTab = 'all' | 'ready' | 'draft' | 'failing_ci' | 'mergeable';
