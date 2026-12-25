-- Flightdeck Pro-unlocked tables isolated in dev_intel (zero upstream schema conflicts).

CREATE TABLE dev_intel.agent_budgets (
  id                    serial PRIMARY KEY,
  workspace_id          integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id            integer REFERENCES public.project(id) ON DELETE CASCADE,
  agent_id              integer,
  name                  text NOT NULL,
  period                text NOT NULL DEFAULT 'monthly' CHECK (period IN ('daily', 'weekly', 'monthly')),
  limit_usd_micros      bigint NOT NULL CHECK (limit_usd_micros >= 0),
  limit_tokens          bigint CHECK (limit_tokens IS NULL OR limit_tokens >= 0),
  warn_threshold_pct    smallint NOT NULL DEFAULT 80 CHECK (warn_threshold_pct BETWEEN 1 AND 100),
  hard_stop             boolean NOT NULL DEFAULT false,
  enabled               boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX agent_budgets_workspace_idx
  ON dev_intel.agent_budgets (workspace_id, enabled);
--> statement-breakpoint

CREATE TABLE dev_intel.http_tools (
  id                serial PRIMARY KEY,
  workspace_id      integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  team_id           integer REFERENCES public.team(id) ON DELETE CASCADE,
  name              text NOT NULL,
  slug              text NOT NULL,
  description       text NOT NULL DEFAULT '',
  method            text NOT NULL DEFAULT 'POST' CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  url_template      text NOT NULL,
  headers_encrypted text,
  input_schema      jsonb NOT NULL DEFAULT '{}'::jsonb,
  timeout_ms        integer NOT NULL DEFAULT 15000 CHECK (timeout_ms BETWEEN 1000 AND 120000),
  enabled           boolean NOT NULL DEFAULT true,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT http_tools_workspace_slug_uq UNIQUE (workspace_id, slug)
);
--> statement-breakpoint

CREATE TABLE dev_intel.workflows (
  id            serial PRIMARY KEY,
  workspace_id  integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id    integer REFERENCES public.project(id) ON DELETE CASCADE,
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  trigger_type  text NOT NULL,
  conditions    jsonb NOT NULL DEFAULT '[]'::jsonb,
  actions       jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled       boolean NOT NULL DEFAULT true,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX workflows_workspace_trigger_idx
  ON dev_intel.workflows (workspace_id, trigger_type, enabled);
--> statement-breakpoint

CREATE TABLE dev_intel.workflow_runs (
  id            bigserial PRIMARY KEY,
  workflow_id   integer NOT NULL REFERENCES dev_intel.workflows(id) ON DELETE CASCADE,
  workspace_id  integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  status        text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  trigger_event jsonb NOT NULL DEFAULT '{}'::jsonb,
  result        jsonb NOT NULL DEFAULT '{}'::jsonb,
  error         text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);
--> statement-breakpoint

CREATE INDEX workflow_runs_workflow_idx
  ON dev_intel.workflow_runs (workflow_id, started_at DESC);
--> statement-breakpoint

CREATE TABLE dev_intel.intake_forms (
  id                serial PRIMARY KEY,
  workspace_id      integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id        integer NOT NULL REFERENCES public.project(id) ON DELETE CASCADE,
  slug              text NOT NULL,
  title             text NOT NULL,
  description       text NOT NULL DEFAULT '',
  fields            jsonb NOT NULL DEFAULT '[]'::jsonb,
  default_column_id integer,
  default_priority  text,
  default_labels    jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_public         boolean NOT NULL DEFAULT false,
  enabled           boolean NOT NULL DEFAULT true,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT intake_forms_workspace_slug_uq UNIQUE (workspace_id, slug)
);
--> statement-breakpoint

CREATE TABLE dev_intel.document_templates (
  id            serial PRIMARY KEY,
  workspace_id  integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  project_id    integer REFERENCES public.project(id) ON DELETE CASCADE,
  title         text NOT NULL,
  description   text NOT NULL DEFAULT '',
  icon          text,
  category      text NOT NULL DEFAULT 'general',
  content       text NOT NULL DEFAULT '',
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX document_templates_workspace_idx
  ON dev_intel.document_templates (workspace_id, project_id);
--> statement-breakpoint

CREATE TABLE dev_intel.audit_logs (
  id            bigserial PRIMARY KEY,
  workspace_id  integer NOT NULL REFERENCES public.workspace(id) ON DELETE CASCADE,
  actor_user_id text,
  actor_name    text,
  actor_kind    text NOT NULL DEFAULT 'human' CHECK (actor_kind IN ('human', 'agent', 'system')),
  action        text NOT NULL,
  resource_type text NOT NULL,
  resource_id   text,
  summary       text,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at   timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX audit_logs_workspace_occurred_idx
  ON dev_intel.audit_logs (workspace_id, occurred_at DESC);
--> statement-breakpoint

CREATE INDEX audit_logs_resource_idx
  ON dev_intel.audit_logs (workspace_id, resource_type, action);
