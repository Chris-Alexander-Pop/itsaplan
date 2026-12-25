// Fork-only tables in the isolated `dev_intel` Postgres schema. Upstream
// drizzle-kit reads `src/schema/index.ts` and must not import this file.
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { issue, project, team, workspace } from '../schema/app';

export const devIntel = pgSchema('dev_intel');

export const repoBindings = devIntel.table(
  'repo_bindings',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    repoKey: text('repo_key').notNull(),
    displayName: text('display_name').notNull(),
    doltRemoteUrl: text('dolt_remote_url'),
    localPaths: jsonb('local_paths').$type<Record<string, string>>().notNull().default({}),
    beadsPrefix: text('beads_prefix').notNull().default('bd'),
    syncEnabled: boolean('sync_enabled').notNull().default(true),
    syncMode: text('sync_mode').notNull().default('bidirectional'),
    priorityWeight: doublePrecision('priority_weight').notNull().default(1),
    stateMapping: jsonb('state_mapping').$type<Record<string, number>>().notNull().default({}),
    typeMapping: jsonb('type_mapping').$type<Record<string, number>>().notNull().default({}),
    actorMapping: jsonb('actor_mapping')
      .$type<Record<string, { kind: 'agent' | 'human'; id: string }>>()
      .notNull()
      .default({}),
    lastGitCursor: jsonb('last_git_cursor').$type<Record<string, unknown>>().notNull().default({}),
    lastCommitScannedAt: timestamp('last_commit_scanned_at', { withTimezone: true }),
    lastBeadsCursor: text('last_beads_cursor'),
    lastBeadsSyncAt: timestamp('last_beads_sync_at', { withTimezone: true }),
    lastSyncStatus: text('last_sync_status').notNull().default('never'),
    lastSyncError: text('last_sync_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('repo_bindings_workspace_repo_key_uq').on(t.workspaceId, t.repoKey),
    index('repo_bindings_project_id_idx').on(t.projectId),
    index('repo_bindings_workspace_sync_idx')
      .on(t.workspaceId)
      .where(sql`${t.syncEnabled} = true`),
    check(
      'repo_bindings_sync_mode_check',
      sql`${t.syncMode} IN ('bidirectional', 'push_only', 'pull_only')`,
    ),
    check(
      'repo_bindings_last_sync_status_check',
      sql`${t.lastSyncStatus} IN ('never', 'ok', 'partial', 'error')`,
    ),
  ],
);

export const beadsIssueLinks = devIntel.table(
  'beads_issue_links',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    repoBindingId: integer('repo_binding_id')
      .notNull()
      .references(() => repoBindings.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    issueId: integer('issue_id').references(() => issue.id, { onDelete: 'set null' }),
    beadId: text('bead_id').notNull(),
    rawBeadStatus: text('raw_bead_status').notNull(),
    rawBeadType: text('raw_bead_type').notNull().default('task'),
    rawBeadPriority: smallint('raw_bead_priority').notNull().default(2),
    rawAssignee: text('raw_assignee'),
    rawParentBeadId: text('raw_parent_bead_id'),
    beadDepth: smallint('bead_depth').notNull().default(0),
    depthClamped: boolean('depth_clamped').notNull().default(false),
    rawEdges: jsonb('raw_edges').$type<unknown[]>().notNull().default([]),
    rawLabels: jsonb('raw_labels').$type<unknown[]>().notNull().default([]),
    rawMetadata: jsonb('raw_metadata').$type<Record<string, unknown>>().notNull().default({}),
    isReady: boolean('is_ready').notNull().default(false),
    isExcludedFromFlow: boolean('is_excluded_from_flow').notNull().default(false),
    blockerCount: integer('blocker_count').notNull().default(0),
    unblocksCount: integer('unblocks_count').notNull().default(0),
    epicBeadId: text('epic_bead_id'),
    syncState: text('sync_state').notNull().default('synced'),
    lastPushedHash: text('last_pushed_hash'),
    lastPulledHash: text('last_pulled_hash'),
    beadUpdatedAt: timestamp('bead_updated_at', { withTimezone: true }),
    issueUpdatedAtAtSync: timestamp('issue_updated_at_at_sync', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).notNull().defaultNow(),
    lastSyncDirection: text('last_sync_direction'),
    conflictDetails: jsonb('conflict_details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('beads_issue_links_binding_bead_uq').on(t.repoBindingId, t.beadId),
    uniqueIndex('beads_issue_links_issue_id_uq')
      .on(t.issueId)
      .where(sql`${t.issueId} IS NOT NULL`),
    index('beads_issue_links_ready_queue_idx')
      .on(t.workspaceId, t.rawBeadPriority, t.unblocksCount.desc(), t.beadUpdatedAt)
      .where(
        sql`${t.isReady} = true AND ${t.isExcludedFromFlow} = false AND ${t.syncState} <> 'orphaned'`,
      ),
    index('beads_issue_links_stall_flow_idx')
      .on(t.workspaceId, t.rawBeadStatus, t.beadUpdatedAt)
      .where(sql`${t.isExcludedFromFlow} = false`),
    index('beads_issue_links_project_sync_idx').on(t.projectId, t.syncState),
    check('beads_issue_links_raw_bead_priority_check', sql`${t.rawBeadPriority} BETWEEN 0 AND 4`),
    check('beads_issue_links_bead_depth_check', sql`${t.beadDepth} >= 0`),
    check('beads_issue_links_blocker_count_check', sql`${t.blockerCount} >= 0`),
    check('beads_issue_links_unblocks_count_check', sql`${t.unblocksCount} >= 0`),
    check(
      'beads_issue_links_sync_state_check',
      sql`${t.syncState} IN ('synced', 'pending_push', 'pending_pull', 'conflict', 'orphaned')`,
    ),
    check(
      'beads_issue_links_last_sync_direction_check',
      sql`${t.lastSyncDirection} IS NULL OR ${t.lastSyncDirection} IN ('push', 'pull', 'noop')`,
    ),
  ],
);

export const repoTelemetryEvents = devIntel.table(
  'repo_telemetry_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    repoBindingId: integer('repo_binding_id')
      .notNull()
      .references(() => repoBindings.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    issueId: integer('issue_id').references(() => issue.id, { onDelete: 'set null' }),
    beadId: text('bead_id'),
    eventType: text('event_type').notNull(),
    externalKey: text('external_key').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    actorKind: text('actor_kind').notNull().default('human'),
    actorName: text('actor_name'),
    branch: text('branch'),
    summary: text('summary'),
    filesChanged: integer('files_changed'),
    insertions: integer('insertions'),
    deletions: integer('deletions'),
    durationMs: integer('duration_ms'),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    costMicros: bigint('cost_micros', { mode: 'number' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('repo_telemetry_events_idempotency_uq').on(t.repoBindingId, t.eventType, t.externalKey),
    index('repo_telemetry_events_workspace_occurred_idx').on(t.workspaceId, t.occurredAt.desc()),
    index('repo_telemetry_events_project_type_occurred_idx').on(
      t.projectId,
      t.eventType,
      t.occurredAt.desc(),
    ),
    index('repo_telemetry_events_issue_occurred_idx')
      .on(t.issueId, t.occurredAt.desc())
      .where(sql`${t.issueId} IS NOT NULL`),
    index('repo_telemetry_events_binding_bead_idx')
      .on(t.repoBindingId, t.beadId)
      .where(sql`${t.beadId} IS NOT NULL`),
    check(
      'repo_telemetry_events_event_type_check',
      sql`${t.eventType} IN ('commit', 'sync_run', 'bead_claimed', 'bead_closed', 'agent_run', 'memory_synced')`,
    ),
    check(
      'repo_telemetry_events_actor_kind_check',
      sql`${t.actorKind} IN ('human', 'agent', 'system')`,
    ),
  ],
);


export const multigitSnapshots = devIntel.table(
  'multigit_snapshots',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    repoBindingId: integer('repo_binding_id')
      .notNull()
      .references(() => repoBindings.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    machineId: text('machine_id').notNull(),
    repoPath: text('repo_path').notNull(),
    currentBranch: text('current_branch'),
    headSha: text('head_sha'),
    stagedCount: integer('staged_count').notNull().default(0),
    unstagedCount: integer('unstaged_count').notNull().default(0),
    untrackedCount: integer('untracked_count').notNull().default(0),
    inMergeOrRebase: boolean('in_merge_or_rebase').notNull().default(false),
    aheadCount: integer('ahead_count').notNull().default(0),
    behindCount: integer('behind_count').notNull().default(0),
    upstreamDrift: integer('upstream_drift').notNull().default(0),
    snapshotHash: text('snapshot_hash'),
    statusSummary: jsonb('status_summary')
      .$type<Array<{ path: string; indexStatus: string; worktreeStatus: string }>>()
      .notNull()
      .default([]),
    branches: jsonb('branches')
      .$type<
        Array<{
          name: string;
          sha: string;
          upstream: string | null;
          ahead: number;
          behind: number;
          isCurrent: boolean;
        }>
      >()
      .notNull()
      .default([]),
    remotes: jsonb('remotes')
      .$type<Array<{ name: string; fetchUrl: string; pushUrl: string }>>()
      .notNull()
      .default([]),
    worktrees: jsonb('worktrees')
      .$type<Array<{ path: string; branch: string | null; headSha: string | null; isMain: boolean }>>()
      .notNull()
      .default([]),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('multigit_snapshots_binding_machine_uq').on(t.repoBindingId, t.machineId),
    index('multigit_snapshots_workspace_idx').on(t.workspaceId, t.scannedAt.desc()),
    index('multigit_snapshots_project_idx').on(t.projectId),
  ],
);

export const projectPortfolioMeta = devIntel.table(
  'project_portfolio_meta',
  {
    projectId: integer('project_id')
      .primaryKey()
      .references(() => project.id, { onDelete: 'cascade' }),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    priority: smallint('priority').notNull().default(2),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    groupName: text('group_name'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    isPinned: boolean('is_pinned').notNull().default(false),
    defaultBoardView: jsonb('default_board_view').$type<Record<string, unknown> | null>(),
    latestSummary: jsonb('latest_summary').$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('project_portfolio_meta_workspace_idx').on(t.workspaceId, t.priority, t.deadlineAt),
    check('project_portfolio_meta_priority_check', sql`${t.priority} BETWEEN 0 AND 4`),
  ],
);

export const workspaceBoardDefaults = devIntel.table('workspace_board_defaults', {
  workspaceId: integer('workspace_id')
    .notNull()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().default(''),
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const ciWorkflowRuns = devIntel.table(
  'ci_workflow_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    repository: text('repository').notNull(),
    externalRunId: text('external_run_id').notNull(),
    workflowName: text('workflow_name').notNull(),
    branch: text('branch'),
    commitSha: text('commit_sha'),
    prNumber: integer('pr_number'),
    status: text('status').notNull(),
    htmlUrl: text('html_url'),
    errorExcerpt: text('error_excerpt'),
    linkedIssueId: integer('linked_issue_id').references(() => issue.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('ci_workflow_runs_unique_run').on(t.projectId, t.provider, t.repository, t.externalRunId),
    index('ci_workflow_runs_workspace_idx').on(t.workspaceId, t.updatedAt.desc()),
    index('ci_workflow_runs_project_status_idx').on(t.projectId, t.status, t.updatedAt.desc()),
  ],
);

export const ciAutoIssueRules = devIntel.table(
  'ci_auto_issue_rules',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    workflowPattern: text('workflow_pattern').notNull().default('*'),
    branchPattern: text('branch_pattern').notNull().default('main'),
    enabled: boolean('enabled').notNull().default(true),
    autoDelegateAgentId: integer('auto_delegate_agent_id'),
    priority: smallint('priority').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ci_auto_issue_rules_project_idx').on(t.projectId, t.enabled)],
);

export const remoteGitCommands = devIntel.table(
  'remote_git_commands',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    repoBindingId: integer('repo_binding_id')
      .notNull()
      .references(() => repoBindings.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    machineId: text('machine_id').notNull(),
    requestedByUserId: text('requested_by_user_id').notNull(),
    action: text('action').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('queued'),
    stdout: text('stdout'),
    stderr: text('stderr'),
    exitCode: integer('exit_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('remote_git_commands_binding_idx').on(t.repoBindingId, t.createdAt.desc()),
  ],
);

export const runExecutionModes = devIntel.table('run_execution_modes', {
  runId: integer('run_id').primaryKey(),
  agentId: integer('agent_id').notNull(),
  executionMode: text('execution_mode').notNull(),
  harness: text('harness'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentExecutionDefaults = devIntel.table('agent_execution_defaults', {
  agentId: integer('agent_id').primaryKey(),
  executionMode: text('execution_mode').notNull().default('headless'),
  harness: text('harness'),
  terminal: text('terminal'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentBudgets = devIntel.table(
  'agent_budgets',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id').references(() => project.id, { onDelete: 'cascade' }),
    agentId: integer('agent_id'),
    name: text('name').notNull(),
    period: text('period').notNull().default('monthly'),
    limitUsdMicros: bigint('limit_usd_micros', { mode: 'number' }).notNull(),
    limitTokens: bigint('limit_tokens', { mode: 'number' }),
    warnThresholdPct: smallint('warn_threshold_pct').notNull().default(80),
    hardStop: boolean('hard_stop').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('agent_budgets_workspace_idx').on(t.workspaceId, t.enabled)],
);

export const httpTools = devIntel.table(
  'http_tools',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    teamId: integer('team_id').references(() => team.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    method: text('method').notNull().default('POST'),
    urlTemplate: text('url_template').notNull(),
    headersEncrypted: text('headers_encrypted'),
    inputSchema: jsonb('input_schema').$type<Record<string, unknown>>().notNull().default({}),
    timeoutMs: integer('timeout_ms').notNull().default(15000),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('http_tools_workspace_slug_uq').on(t.workspaceId, t.slug)],
);

export const workflows = devIntel.table(
  'workflows',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id').references(() => project.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    triggerType: text('trigger_type').notNull(),
    conditions: jsonb('conditions').$type<Array<Record<string, unknown>>>().notNull().default([]),
    actions: jsonb('actions').$type<Array<Record<string, unknown>>>().notNull().default([]),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('workflows_workspace_trigger_idx').on(t.workspaceId, t.triggerType, t.enabled)],
);

export const workflowRuns = devIntel.table(
  'workflow_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workflowId: integer('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    triggerEvent: jsonb('trigger_event').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [index('workflow_runs_workflow_idx').on(t.workflowId, t.startedAt.desc())],
);

export const intakeForms = devIntel.table(
  'intake_forms',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    fields: jsonb('fields').$type<Array<Record<string, unknown>>>().notNull().default([]),
    defaultColumnId: integer('default_column_id'),
    defaultPriority: text('default_priority'),
    defaultLabels: jsonb('default_labels').$type<string[]>().notNull().default([]),
    isPublic: boolean('is_public').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('intake_forms_workspace_slug_uq').on(t.workspaceId, t.slug)],
);

export const documentTemplates = devIntel.table(
  'document_templates',
  {
    id: serial('id').primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    projectId: integer('project_id').references(() => project.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon'),
    category: text('category').notNull().default('general'),
    content: text('content').notNull().default(''),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('document_templates_workspace_idx').on(t.workspaceId, t.projectId)],
);

export const auditLogs = devIntel.table(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: integer('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id'),
    actorName: text('actor_name'),
    actorKind: text('actor_kind').notNull().default('human'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    summary: text('summary'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_workspace_occurred_idx').on(t.workspaceId, t.occurredAt.desc()),
    index('audit_logs_resource_idx').on(t.workspaceId, t.resourceType, t.action),
  ],
);
