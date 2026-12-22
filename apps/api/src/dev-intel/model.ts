import { t } from 'elysia';

const actorMappingValue = t.Object({
  kind: t.Union([t.Literal('agent'), t.Literal('human')]),
  id: t.String({ minLength: 1 }),
});

export const bindingParams = t.Object({
  bindingId: t.Numeric(),
});

export const upsertBindingBody = t.Object({
  projectKey: t.String({ minLength: 1 }),
  repoKey: t.String({ minLength: 1 }),
  displayName: t.String({ minLength: 1 }),
  hostname: t.Optional(t.String()),
  localPath: t.Optional(t.String()),
  doltRemoteUrl: t.Optional(t.Union([t.String(), t.Null()])),
  beadsPrefix: t.Optional(t.String()),
  syncMode: t.Optional(
    t.Union([t.Literal('bidirectional'), t.Literal('push_only'), t.Literal('pull_only')]),
  ),
  stateMapping: t.Optional(t.Record(t.String(), t.Number())),
  typeMapping: t.Optional(t.Record(t.String(), t.Number())),
  actorMapping: t.Optional(t.Record(t.String(), actorMappingValue)),
  seedTypes: t.Optional(t.Boolean()),
});

export const beadEdgeBody = t.Object({
  issueId: t.String(),
  dependsOnId: t.String(),
  type: t.String(),
});

export const pushBeadBody = t.Object({
  id: t.String({ minLength: 1 }),
  title: t.String(),
  description: t.Optional(t.String()),
  status: t.String(),
  priority: t.Integer({ minimum: 0, maximum: 4 }),
  issueType: t.Optional(t.String()),
  assignee: t.Optional(t.Union([t.String(), t.Null()])),
  parent: t.Optional(t.Union([t.String(), t.Null()])),
  labels: t.Optional(t.Array(t.String())),
  edges: t.Optional(t.Array(beadEdgeBody)),
  externalRef: t.Optional(t.Union([t.String(), t.Null()])),
  closeReason: t.Optional(t.Union([t.String(), t.Null()])),
  updatedAt: t.Optional(t.String()),
  metadata: t.Optional(t.Record(t.String(), t.Unknown())),
});

export const memoryBody = t.Object({
  key: t.String({ minLength: 1 }),
  content: t.String(),
});

export const pushBody = t.Object({
  beads: t.Array(pushBeadBody),
  memories: t.Optional(t.Array(memoryBody)),
});

export const telemetryEventBody = t.Object({
  eventType: t.String({ minLength: 1 }),
  externalKey: t.String({ minLength: 1 }),
  occurredAt: t.String({ minLength: 1 }),
  summary: t.Optional(t.Union([t.String(), t.Null()])),
  branch: t.Optional(t.Union([t.String(), t.Null()])),
  filesChanged: t.Optional(t.Union([t.Integer(), t.Null()])),
  insertions: t.Optional(t.Union([t.Integer(), t.Null()])),
  deletions: t.Optional(t.Union([t.Integer(), t.Null()])),
  beadId: t.Optional(t.Union([t.String(), t.Null()])),
  actorKind: t.Optional(t.Union([t.Literal('human'), t.Literal('agent'), t.Literal('system')])),
  actorName: t.Optional(t.Union([t.String(), t.Null()])),
  payload: t.Optional(t.Record(t.String(), t.Unknown())),
});

export const telemetryBody = t.Object({
  events: t.Array(telemetryEventBody),
  lastGitCursor: t.Optional(t.Record(t.String(), t.Unknown())),
});

export const TelemetryResponse = t.Object({
  inserted: t.Number(),
  skipped: t.Number(),
});

export const pullQuery = t.Object({
  sinceRev: t.Optional(t.String()),
});

export const BindingResponse = t.Object({
  id: t.Number(),
  workspaceId: t.Number(),
  projectId: t.Number(),
  projectKey: t.String(),
  repoKey: t.String(),
  displayName: t.String(),
  localPaths: t.Record(t.String(), t.String()),
  beadsPrefix: t.String(),
  syncEnabled: t.Boolean(),
  syncMode: t.String(),
  stateMapping: t.Record(t.String(), t.Number()),
  typeMapping: t.Record(t.String(), t.Number()),
  actorMapping: t.Record(t.String(), actorMappingValue),
  lastSyncStatus: t.String(),
  lastSyncError: t.Union([t.String(), t.Null()]),
  lastBeadsSyncAt: t.Union([t.String(), t.Null()]),
  lastGitCursor: t.Record(t.String(), t.Unknown()),
  lastCommitScannedAt: t.Union([t.String(), t.Null()]),
});

export const PushResultResponse = t.Array(
  t.Object({
    beadId: t.String(),
    issueId: t.Number(),
    issueKey: t.String(),
    remoteHash: t.String(),
  }),
);

export const PullIssueResponse = t.Object({
  issueId: t.Number(),
  issueKey: t.String(),
  beadId: t.Union([t.String(), t.Null()]),
  title: t.String(),
  description: t.String(),
  priority: t.Union([t.String(), t.Null()]),
  columnId: t.Number(),
  columnName: t.String(),
  stateType: t.String(),
  typeId: t.Union([t.Number(), t.Null()]),
  typeName: t.Union([t.String(), t.Null()]),
  assigneeUserId: t.Union([t.String(), t.Null()]),
  assigneeName: t.Union([t.String(), t.Null()]),
  delegateUserId: t.Union([t.String(), t.Null()]),
  delegateName: t.Union([t.String(), t.Null()]),
  parentIssueId: t.Union([t.Number(), t.Null()]),
  parentBeadId: t.Union([t.String(), t.Null()]),
  cycleId: t.Union([t.Number(), t.Null()]),
  initiativeId: t.Union([t.Number(), t.Null()]),
  labels: t.Array(t.String()),
  links: t.Array(
    t.Object({
      kind: t.String(),
      targetIssueId: t.Number(),
      targetBeadId: t.Union([t.String(), t.Null()]),
    }),
  ),
  updatedAt: t.String(),
  remoteHash: t.String(),
  rawBeadStatus: t.Union([t.String(), t.Null()]),
  depthClamped: t.Boolean(),
  syncState: t.String(),
});

export const PullResponse = t.Object({
  unchanged: t.Boolean(),
  currentRev: t.String(),
  remoteCreate: t.Boolean(),
  issues: t.Array(PullIssueResponse),
  unlinked: t.Array(PullIssueResponse),
  orphaned: t.Array(
    t.Object({
      beadId: t.String(),
      issueId: t.Union([t.Number(), t.Null()]),
    }),
  ),
});
