CREATE TABLE dev_intel.repo_bindings (
  id serial PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  repo_key text NOT NULL,
  display_name text NOT NULL,
  dolt_remote_url text,
  local_paths jsonb NOT NULL DEFAULT '{}'::jsonb,
  beads_prefix text NOT NULL DEFAULT 'bd',
  sync_enabled boolean NOT NULL DEFAULT true,
  sync_mode text NOT NULL DEFAULT 'bidirectional',
  priority_weight double precision NOT NULL DEFAULT 1.0,
  state_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  type_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_git_cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_commit_scanned_at timestamptz,
  last_beads_cursor text,
  last_beads_sync_at timestamptz,
  last_sync_status text NOT NULL DEFAULT 'never',
  last_sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repo_bindings_workspace_repo_key_uq UNIQUE (workspace_id, repo_key),
  CONSTRAINT repo_bindings_sync_mode_check CHECK (sync_mode IN ('bidirectional', 'push_only', 'pull_only')),
  CONSTRAINT repo_bindings_last_sync_status_check CHECK (last_sync_status IN ('never', 'ok', 'partial', 'error'))
);
--> statement-breakpoint
CREATE INDEX repo_bindings_project_id_idx ON dev_intel.repo_bindings (project_id);
--> statement-breakpoint
CREATE INDEX repo_bindings_workspace_sync_idx ON dev_intel.repo_bindings (workspace_id) WHERE sync_enabled = true;
--> statement-breakpoint
CREATE TABLE dev_intel.beads_issue_links (
  id serial PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  repo_binding_id integer NOT NULL REFERENCES dev_intel.repo_bindings(id) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  issue_id integer REFERENCES public.issue(id) ON DELETE SET NULL,
  bead_id text NOT NULL,
  raw_bead_status text NOT NULL,
  raw_bead_type text NOT NULL DEFAULT 'task',
  raw_bead_priority smallint NOT NULL DEFAULT 2,
  raw_assignee text,
  raw_parent_bead_id text,
  bead_depth smallint NOT NULL DEFAULT 0,
  depth_clamped boolean NOT NULL DEFAULT false,
  raw_edges jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_labels jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_ready boolean NOT NULL DEFAULT false,
  is_excluded_from_flow boolean NOT NULL DEFAULT false,
  blocker_count integer NOT NULL DEFAULT 0,
  unblocks_count integer NOT NULL DEFAULT 0,
  epic_bead_id text,
  sync_state text NOT NULL DEFAULT 'synced',
  last_pushed_hash text,
  last_pulled_hash text,
  bead_updated_at timestamptz,
  issue_updated_at_at_sync timestamptz,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  last_sync_direction text,
  conflict_details jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT beads_issue_links_binding_bead_uq UNIQUE (repo_binding_id, bead_id),
  CONSTRAINT beads_issue_links_raw_bead_priority_check CHECK (raw_bead_priority BETWEEN 0 AND 4),
  CONSTRAINT beads_issue_links_bead_depth_check CHECK (bead_depth >= 0),
  CONSTRAINT beads_issue_links_blocker_count_check CHECK (blocker_count >= 0),
  CONSTRAINT beads_issue_links_unblocks_count_check CHECK (unblocks_count >= 0),
  CONSTRAINT beads_issue_links_sync_state_check CHECK (sync_state IN ('synced', 'pending_push', 'pending_pull', 'conflict', 'orphaned')),
  CONSTRAINT beads_issue_links_last_sync_direction_check CHECK (last_sync_direction IS NULL OR last_sync_direction IN ('push', 'pull', 'noop'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX beads_issue_links_issue_id_uq ON dev_intel.beads_issue_links (issue_id) WHERE issue_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX beads_issue_links_ready_queue_idx ON dev_intel.beads_issue_links (workspace_id, raw_bead_priority ASC, unblocks_count DESC, bead_updated_at ASC) WHERE is_ready = true AND is_excluded_from_flow = false AND sync_state <> 'orphaned';
--> statement-breakpoint
CREATE INDEX beads_issue_links_stall_flow_idx ON dev_intel.beads_issue_links (workspace_id, raw_bead_status, bead_updated_at) WHERE is_excluded_from_flow = false;
--> statement-breakpoint
CREATE INDEX beads_issue_links_project_sync_idx ON dev_intel.beads_issue_links (project_id, sync_state);
--> statement-breakpoint
CREATE TABLE dev_intel.repo_telemetry_events (
  id bigserial PRIMARY KEY,
  workspace_id integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  repo_binding_id integer NOT NULL REFERENCES dev_intel.repo_bindings(id) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  issue_id integer REFERENCES public.issue(id) ON DELETE SET NULL,
  bead_id text,
  event_type text NOT NULL,
  external_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  actor_kind text NOT NULL DEFAULT 'human',
  actor_name text,
  branch text,
  summary text,
  files_changed integer,
  insertions integer,
  deletions integer,
  duration_ms integer,
  tokens_in integer,
  tokens_out integer,
  cost_micros bigint,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repo_telemetry_events_idempotency_uq UNIQUE (repo_binding_id, event_type, external_key),
  CONSTRAINT repo_telemetry_events_event_type_check CHECK (event_type IN ('commit', 'sync_run', 'bead_claimed', 'bead_closed', 'agent_run', 'memory_synced')),
  CONSTRAINT repo_telemetry_events_actor_kind_check CHECK (actor_kind IN ('human', 'agent', 'system'))
);
--> statement-breakpoint
CREATE INDEX repo_telemetry_events_workspace_occurred_idx ON dev_intel.repo_telemetry_events (workspace_id, occurred_at DESC);
--> statement-breakpoint
CREATE INDEX repo_telemetry_events_project_type_occurred_idx ON dev_intel.repo_telemetry_events (project_id, event_type, occurred_at DESC);
--> statement-breakpoint
CREATE INDEX repo_telemetry_events_issue_occurred_idx ON dev_intel.repo_telemetry_events (issue_id, occurred_at DESC) WHERE issue_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX repo_telemetry_events_binding_bead_idx ON dev_intel.repo_telemetry_events (repo_binding_id, bead_id) WHERE bead_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION dev_intel.set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER repo_bindings_set_updated_at
  BEFORE UPDATE ON dev_intel.repo_bindings
  FOR EACH ROW EXECUTE FUNCTION dev_intel.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER beads_issue_links_set_updated_at
  BEFORE UPDATE ON dev_intel.beads_issue_links
  FOR EACH ROW EXECUTE FUNCTION dev_intel.set_updated_at();
--> statement-breakpoint
CREATE FUNCTION dev_intel.mark_orphaned_link() RETURNS trigger AS $$
BEGIN
  IF OLD.issue_id IS NOT NULL AND NEW.issue_id IS NULL THEN
    NEW.sync_state := 'orphaned';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER beads_issue_links_mark_orphaned
  BEFORE UPDATE ON dev_intel.beads_issue_links
  FOR EACH ROW EXECUTE FUNCTION dev_intel.mark_orphaned_link();
--> statement-breakpoint
CREATE FUNCTION dev_intel.lock_rev(p_scope text, p_project_id integer) RETURNS void AS $$
BEGIN
  INSERT INTO revision (scope, project_id, rev) VALUES (p_scope, p_project_id, 0)
  ON CONFLICT (scope) DO UPDATE SET rev = revision.rev;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE FUNCTION dev_intel.bump_dev_intel_rev() RETURNS trigger AS $$
DECLARE
  ws integer;
  pid integer;
  iid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    ws := OLD.workspace_id;
    pid := OLD.project_id;
    IF TG_TABLE_NAME <> 'repo_bindings' THEN
      iid := OLD.issue_id;
    END IF;
  ELSE
    ws := NEW.workspace_id;
    pid := NEW.project_id;
    IF TG_TABLE_NAME <> 'repo_bindings' THEN
      iid := NEW.issue_id;
    END IF;
  END IF;

  -- Take board, then issue, then the workspace marker. Locking without
  -- incrementing keeps telemetry writes from refreshing every open board.
  IF pid IS NOT NULL THEN
    PERFORM dev_intel.lock_rev('board:' || pid, pid);
  END IF;
  IF iid IS NOT NULL THEN
    PERFORM dev_intel.lock_rev('issue:' || iid, pid);
  END IF;
  PERFORM bump_rev('dev-intel:' || ws, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER repo_bindings_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.repo_bindings
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_dev_intel_rev();
--> statement-breakpoint
CREATE TRIGGER beads_issue_links_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.beads_issue_links
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_dev_intel_rev();
--> statement-breakpoint
CREATE TRIGGER repo_telemetry_events_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.repo_telemetry_events
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_dev_intel_rev();
