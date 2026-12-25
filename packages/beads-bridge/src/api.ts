import type { MultigitSnapshot } from './multigit';
import type { RemoteGitExecutionResult } from './remote-git';

export type RemoteGitCommandDto = {
  id: number;
  workspaceId: number;
  repoBindingId: number;
  projectId: number;
  machineId: string;
  action: string;
  payload: Record<string, unknown>;
  status: string;
  createdAt: string;
};

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type BindingResponse = {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string;
  repoKey: string;
  displayName: string;
  localPaths: Record<string, string>;
  beadsPrefix: string;
  syncEnabled: boolean;
  syncMode: string;
  stateMapping: Record<string, number>;
  typeMapping: Record<string, number>;
  actorMapping: Record<string, { kind: 'agent' | 'human'; id: string }>;
  lastSyncStatus: string;
  lastSyncError: string | null;
  lastBeadsSyncAt: string | null;
  lastGitCursor: Record<string, unknown>;
  lastCommitScannedAt: string | null;
};

export type TelemetryEvent = {
  eventType: string;
  externalKey: string;
  occurredAt: string;
  summary?: string | null;
  branch?: string | null;
  filesChanged?: number | null;
  insertions?: number | null;
  deletions?: number | null;
  beadId?: string | null;
  actorKind?: 'human' | 'agent' | 'system';
  actorName?: string | null;
  payload?: Record<string, unknown>;
};

export type MemoryPayload = { key: string; content: string };

export type PushResult = {
  beadId: string;
  issueId: number;
  issueKey: string;
  remoteHash: string;
};

export type PullIssue = {
  issueId: number;
  issueKey: string;
  beadId: string | null;
  title: string;
  description: string;
  priority: string | null;
  columnId: number;
  columnName: string;
  stateType: string;
  typeId: number | null;
  typeName: string | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  delegateUserId: string | null;
  delegateName: string | null;
  parentIssueId: number | null;
  parentBeadId: string | null;
  cycleId: number | null;
  initiativeId: number | null;
  labels: string[];
  links: { kind: string; targetIssueId: number; targetBeadId: string | null }[];
  updatedAt: string;
  remoteHash: string;
  rawBeadStatus: string | null;
  depthClamped: boolean;
  syncState: string;
};

export type PullResponse = {
  unchanged: boolean;
  currentRev: string;
  remoteCreate: boolean;
  issues: PullIssue[];
  unlinked: PullIssue[];
  orphaned: { beadId: string; issueId: number | null }[];
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class PlanApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl.replace(/\/$/, '')}${path}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'X-Sync-Origin': 'beads-bridge',
          ...(init.headers ?? {}),
        },
      });
    } catch (error) {
      throw new ApiError(0, error instanceof Error ? error.message : 'API unreachable');
    }
    if (response.status === 401) {
      console.error(
        "Flightdeck rejected the API key (HTTP 401). Rotate the key and update FLIGHTDECK_API_KEY or the beads-bridge config file.",
      );
      throw new ApiError(401, 'Unauthorized');
    }
    const text = await response.text();
    const body = text ? (JSON.parse(text) as T & { error?: string }) : ({} as T);
    if (!response.ok) {
      throw new ApiError(response.status, (body as { error?: string }).error ?? text);
    }
    return body;
  }

  upsertBinding(body: Record<string, unknown>): Promise<BindingResponse> {
    return this.request('/beads/bindings', { method: 'POST', body: JSON.stringify(body) });
  }

  getBinding(bindingId: number): Promise<BindingResponse> {
    return this.request(`/beads/bindings/${bindingId}`);
  }

  push(bindingId: number, beads: unknown[], memories?: MemoryPayload[]): Promise<PushResult[]> {
    return this.request(`/beads/sync/${bindingId}/push`, {
      method: 'POST',
      body: JSON.stringify(memories ? { beads, memories } : { beads }),
    });
  }

  telemetry(
    bindingId: number,
    events: TelemetryEvent[],
    lastGitCursor?: Record<string, unknown>,
  ): Promise<{ inserted: number; skipped: number }> {
    return this.request(`/beads/telemetry/${bindingId}`, {
      method: 'POST',
      body: JSON.stringify({ events, ...(lastGitCursor ? { lastGitCursor } : {}) }),
    });
  }

  pushMultigitSnapshot(
    bindingId: number,
    snapshot: MultigitSnapshot,
  ): Promise<{
    id: number;
    workspaceId: number;
    repoBindingId: number;
    projectId: number;
    machineId: string;
    snapshotHash: string | null;
    scannedAt: string;
  }> {
    return this.request(`/beads/multigit/${bindingId}`, {
      method: 'POST',
      body: JSON.stringify(snapshot),
    });
  }

  pull(bindingId: number, sinceRev?: string): Promise<PullResponse> {
    const query = sinceRev ? `?sinceRev=${encodeURIComponent(sinceRev)}` : '';
    return this.request(`/beads/sync/${bindingId}/pull${query}`);
  }

  async boardRev(projectId: number): Promise<string> {
    const body = await this.request<{ revs: Record<string, string> }>(
      `/sync/rev?scopes=${encodeURIComponent(`board:${projectId}`)}`,
    );
    return body.revs[`board:${projectId}`] ?? '0';
  }

  async pollRemoteGitCommands(machineId: string): Promise<RemoteGitCommandDto[]> {
    const body = await this.request<{ commands: RemoteGitCommandDto[] }>(
      `/beads/remote-git/poll?machineId=${encodeURIComponent(machineId)}`,
    );
    return body.commands ?? [];
  }

  reportRemoteGitResult(
    commandId: number,
    result: RemoteGitExecutionResult,
  ): Promise<{ id: number; status: string; completedAt: string | null }> {
    return this.request(`/beads/remote-git/${commandId}/result`, {
      method: 'POST',
      body: JSON.stringify(result),
    });
  }
}
