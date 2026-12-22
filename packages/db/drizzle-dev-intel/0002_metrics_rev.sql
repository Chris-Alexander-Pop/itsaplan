-- Native writes that feed Command Center metrics bump the workspace marker.
-- Lock order matches 0001: board, then issue, then bump_rev('dev-intel:<ws>', NULL).

CREATE FUNCTION dev_intel.workspace_of_project(p_project_id integer) RETURNS integer AS $$
  SELECT t.workspace_id
    FROM project p
    JOIN team t ON t.id = p.team_id
   WHERE p.id = p_project_id;
$$ LANGUAGE sql STABLE;
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_workspace_rev(p_workspace_id integer, p_project_id integer, p_issue_id integer) RETURNS void AS $$
BEGIN
  IF p_workspace_id IS NULL THEN
    RETURN;
  END IF;
  IF p_project_id IS NOT NULL THEN
    PERFORM dev_intel.lock_rev('board:' || p_project_id, p_project_id);
  END IF;
  IF p_issue_id IS NOT NULL THEN
    PERFORM dev_intel.lock_rev('issue:' || p_issue_id, p_project_id);
  END IF;
  PERFORM bump_rev('dev-intel:' || p_workspace_id, NULL);
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_issue_metrics_rev() RETURNS trigger AS $$
DECLARE
  pid integer;
  iid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    pid := OLD.project_id;
    iid := OLD.id;
  ELSE
    pid := NEW.project_id;
    iid := NEW.id;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(dev_intel.workspace_of_project(pid), pid, iid);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER issue_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.issue
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_issue_metrics_rev();
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_issue_link_metrics_rev() RETURNS trigger AS $$
DECLARE
  src integer;
  dst integer;
  pid integer;
  ws integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    src := OLD.source_issue_id;
    dst := OLD.target_issue_id;
  ELSE
    src := NEW.source_issue_id;
    dst := NEW.target_issue_id;
  END IF;
  SELECT i.project_id INTO pid FROM issue i WHERE i.id = src;
  IF pid IS NULL THEN
    SELECT i.project_id INTO pid FROM issue i WHERE i.id = dst;
  END IF;
  IF pid IS NULL THEN
    RETURN NULL;
  END IF;
  ws := dev_intel.workspace_of_project(pid);
  PERFORM dev_intel.lock_rev('board:' || pid, pid);
  IF src < dst THEN
    PERFORM dev_intel.lock_rev('issue:' || src, pid);
    PERFORM dev_intel.lock_rev('issue:' || dst, pid);
  ELSE
    PERFORM dev_intel.lock_rev('issue:' || dst, pid);
    PERFORM dev_intel.lock_rev('issue:' || src, pid);
  END IF;
  PERFORM bump_rev('dev-intel:' || ws, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER issue_link_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.issue_link
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_issue_link_metrics_rev();
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_agent_run_metrics_rev() RETURNS trigger AS $$
DECLARE
  pid integer;
  iid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    pid := OLD.project_id;
    iid := OLD.issue_id;
  ELSE
    pid := NEW.project_id;
    iid := NEW.issue_id;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(dev_intel.workspace_of_project(pid), pid, iid);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER agent_run_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.agent_run
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_agent_run_metrics_rev();
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_development_link_metrics_rev() RETURNS trigger AS $$
DECLARE
  iid integer;
  pid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    iid := OLD.issue_id;
  ELSE
    iid := NEW.issue_id;
  END IF;
  SELECT i.project_id INTO pid FROM issue i WHERE i.id = iid;
  IF pid IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(dev_intel.workspace_of_project(pid), pid, iid);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER issue_development_link_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.issue_development_link
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_development_link_metrics_rev();
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_cycle_metrics_rev() RETURNS trigger AS $$
DECLARE
  pid integer;
  tid integer;
  ws integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    pid := OLD.project_id;
    tid := OLD.team_id;
  ELSE
    pid := NEW.project_id;
    tid := NEW.team_id;
  END IF;
  IF pid IS NOT NULL THEN
    ws := dev_intel.workspace_of_project(pid);
  ELSIF tid IS NOT NULL THEN
    SELECT t.workspace_id INTO ws FROM team t WHERE t.id = tid;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(ws, pid, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER cycle_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.cycle
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_cycle_metrics_rev();
--> statement-breakpoint

CREATE FUNCTION dev_intel.bump_initiative_metrics_rev() RETURNS trigger AS $$
DECLARE
  ws integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    ws := OLD.workspace_id;
  ELSE
    ws := NEW.workspace_id;
  END IF;
  PERFORM dev_intel.bump_workspace_rev(ws, NULL, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE TRIGGER initiative_dev_intel_rev
  AFTER INSERT OR UPDATE OR DELETE ON public.initiative
  FOR EACH ROW EXECUTE FUNCTION dev_intel.bump_initiative_metrics_rev();
