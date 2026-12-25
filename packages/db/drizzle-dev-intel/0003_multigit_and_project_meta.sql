-- Multigit local Git state snapshots and portfolio project metadata (priorities, deadlines, summaries).

CREATE TABLE dev_intel.multigit_snapshots (
  id                  serial PRIMARY KEY,
  workspace_id        integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  repo_binding_id     integer NOT NULL REFERENCES dev_intel.repo_bindings(id) ON DELETE CASCADE,
  project_id          integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  machine_id          text NOT NULL,
  repo_path           text NOT NULL,
  current_branch      text,
  head_sha            text,
  staged_count        integer NOT NULL DEFAULT 0 CHECK (staged_count >= 0),
  unstaged_count      integer NOT NULL DEFAULT 0 CHECK (unstaged_count >= 0),
  untracked_count     integer NOT NULL DEFAULT 0 CHECK (untracked_count >= 0),
  in_merge_or_rebase  boolean NOT NULL DEFAULT false,
  ahead_count         integer NOT NULL DEFAULT 0 CHECK (ahead_count >= 0),
  behind_count        integer NOT NULL DEFAULT 0 CHECK (behind_count >= 0),
  upstream_drift      integer NOT NULL DEFAULT 0 CHECK (upstream_drift >= 0),
  snapshot_hash       text,
  status_summary      jsonb NOT NULL DEFAULT '[]'::jsonb,
  branches            jsonb NOT NULL DEFAULT '[]'::jsonb,
  remotes             jsonb NOT NULL DEFAULT '[]'::jsonb,
  worktrees           jsonb NOT NULL DEFAULT '[]'::jsonb,
  scanned_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT multigit_snapshots_binding_machine_uq UNIQUE (repo_binding_id, machine_id)
);
--> statement-breakpoint

CREATE INDEX multigit_snapshots_workspace_idx
  ON dev_intel.multigit_snapshots (workspace_id, scanned_at DESC);
--> statement-breakpoint

CREATE INDEX multigit_snapshots_project_idx
  ON dev_intel.multigit_snapshots (project_id);
--> statement-breakpoint

CREATE TABLE dev_intel.project_portfolio_meta (
  project_id          integer PRIMARY KEY REFERENCES public.project(id) ON DELETE CASCADE,
  workspace_id        integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  priority            smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 4),
  deadline_at         timestamptz,
  group_name          text,
  tags                jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_pinned           boolean NOT NULL DEFAULT false,
  default_board_view  jsonb,
  latest_summary      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX project_portfolio_meta_workspace_idx
  ON dev_intel.project_portfolio_meta (workspace_id, priority, deadline_at);
--> statement-breakpoint

CREATE TABLE dev_intel.workspace_board_defaults (
  workspace_id        integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  user_id             text NOT NULL DEFAULT '',
  config              jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_multigit_rev() RETURNS trigger AS $$
DECLARE
  ws integer;
  pid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    ws := OLD.workspace_id;
    pid := OLD.project_id;
  ELSE
    ws := NEW.workspace_id;
    pid := NEW.project_id;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(ws, pid, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER multigit_snapshots_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.multigit_snapshots
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_multigit_rev();
--> statement-breakpoint

CREATE TRIGGER project_portfolio_meta_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.project_portfolio_meta
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_multigit_rev();
