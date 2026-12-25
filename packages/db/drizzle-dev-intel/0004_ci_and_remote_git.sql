-- CI/Actions runs, auto-issue rules, remote Git commands, and runner execution mode overrides.

CREATE TABLE dev_intel.ci_workflow_runs (
  id                bigserial PRIMARY KEY,
  workspace_id      integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id        integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  provider          text NOT NULL,
  repository        text NOT NULL,
  external_run_id   text NOT NULL,
  workflow_name     text NOT NULL,
  branch            text,
  commit_sha        text,
  pr_number         integer,
  status            text NOT NULL CHECK (status IN ('pending', 'running', 'success', 'failed', 'canceled', 'skipped')),
  html_url          text,
  error_excerpt     text,
  linked_issue_id   integer REFERENCES public.issue(id) ON DELETE SET NULL,
  started_at        timestamptz,
  completed_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ci_workflow_runs_unique_run UNIQUE (project_id, provider, repository, external_run_id)
);
--> statement-breakpoint

CREATE INDEX ci_workflow_runs_workspace_idx
  ON dev_intel.ci_workflow_runs (workspace_id, updated_at DESC);
--> statement-breakpoint

CREATE INDEX ci_workflow_runs_project_status_idx
  ON dev_intel.ci_workflow_runs (project_id, status, updated_at DESC);
--> statement-breakpoint

CREATE TABLE dev_intel.ci_auto_issue_rules (
  id                      serial PRIMARY KEY,
  workspace_id            integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id              integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  workflow_pattern        text NOT NULL DEFAULT '*',
  branch_pattern          text NOT NULL DEFAULT 'main',
  enabled                 boolean NOT NULL DEFAULT true,
  auto_delegate_agent_id  integer,
  priority                smallint NOT NULL DEFAULT 1 CHECK (priority BETWEEN 0 AND 4),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX ci_auto_issue_rules_project_idx
  ON dev_intel.ci_auto_issue_rules (project_id, enabled);
--> statement-breakpoint

CREATE TABLE dev_intel.remote_git_commands (
  id                    bigserial PRIMARY KEY,
  workspace_id          integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  repo_binding_id       integer NOT NULL REFERENCES dev_intel.repo_bindings(id) ON DELETE CASCADE,
  project_id            integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  machine_id            text NOT NULL,
  requested_by_user_id  text NOT NULL,
  action                text NOT NULL CHECK (action IN ('diff_preview', 'commit', 'push', 'pull', 'sync_upstream')),
  payload               jsonb NOT NULL DEFAULT '{}'::jsonb,
  status                text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'rejected')),
  stdout                text,
  stderr                text,
  exit_code             integer,
  created_at            timestamptz NOT NULL DEFAULT now(),
  completed_at          timestamptz
);
--> statement-breakpoint

CREATE INDEX remote_git_commands_poll_idx
  ON dev_intel.remote_git_commands (machine_id, status, created_at ASC)
  WHERE status = 'queued';
--> statement-breakpoint

CREATE INDEX remote_git_commands_binding_idx
  ON dev_intel.remote_git_commands (repo_binding_id, created_at DESC);
--> statement-breakpoint

CREATE TABLE dev_intel.run_execution_modes (
  run_id          integer PRIMARY KEY,
  agent_id        integer NOT NULL,
  execution_mode  text NOT NULL CHECK (execution_mode IN ('headless', 'interactive')),
  harness         text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE dev_intel.agent_execution_defaults (
  agent_id        integer PRIMARY KEY,
  execution_mode  text NOT NULL DEFAULT 'headless' CHECK (execution_mode IN ('headless', 'interactive')),
  harness         text,
  terminal        text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TRIGGER ci_workflow_runs_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.ci_workflow_runs
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_multigit_rev();
--> statement-breakpoint

CREATE TRIGGER remote_git_commands_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON dev_intel.remote_git_commands
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_multigit_rev();
