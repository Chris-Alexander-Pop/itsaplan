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
import { issue, project, workspace } from '../schema/app';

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
