-- Up Migration
-- Working hours per department or person (plan P2). Beside the organisation's working week, the
-- Studio keeps other calendars (a shift, a branch abroad, Ramadan hours) and gives them to
-- departments (their sub-departments follow) or to single people (who win over their department).
-- A deadline is counted on the calendar of the person who must act. Public holidays of the main
-- working week apply to every calendar.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.calendar_assignment (
  id           uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id    uuid        NOT NULL,
  calendar_id  uuid        NOT NULL,
  unit_id      uuid,
  user_id      uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_assignment_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT calendar_assignment_one_target_ck CHECK (num_nonnulls(unit_id, user_id) = 1),
  CONSTRAINT calendar_assignment_calendar_fk FOREIGN KEY (tenant_id, calendar_id) REFERENCES app.business_calendar (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT calendar_assignment_unit_fk FOREIGN KEY (tenant_id, unit_id) REFERENCES app.org_unit (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT calendar_assignment_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
-- One calendar per department and per person.
CREATE UNIQUE INDEX calendar_assignment_unit_uk ON app.calendar_assignment (tenant_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE UNIQUE INDEX calendar_assignment_user_uk ON app.calendar_assignment (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX calendar_assignment_calendar_idx ON app.calendar_assignment (tenant_id, calendar_id);

ALTER TABLE app.calendar_assignment ENABLE ROW LEVEL SECURITY;
CREATE POLICY calendar_assignment_tenant_isolation ON app.calendar_assignment AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY calendar_assignment_read ON app.calendar_assignment FOR SELECT TO app_rw, app_worker, app_ro USING (true);
CREATE POLICY calendar_assignment_admin ON app.calendar_assignment FOR ALL TO app_rw
  USING ((SELECT app.ctx_is_people_admin()) OR (SELECT app.ctx_has_role('platform.sla_admin')))
  WITH CHECK ((SELECT app.ctx_is_people_admin()) OR (SELECT app.ctx_has_role('platform.sla_admin')));
GRANT SELECT ON app.calendar_assignment TO app_rw, app_worker, app_ro;
GRANT INSERT, UPDATE, DELETE ON app.calendar_assignment TO app_rw;
CREATE TRIGGER calendar_assignment_audit AFTER INSERT OR UPDATE OR DELETE ON app.calendar_assignment
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- The calendar a person works on: their own, else their department's or the nearest department
-- above it, else the organisation's working week (NULL when there is none).
CREATE FUNCTION app.calendar_of_user(p_tenant uuid, p_user uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH RECURSIVE up AS (
    SELECT u.org_unit_id AS id, 0 AS depth FROM app.app_user u
     WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.org_unit_id IS NOT NULL
    UNION ALL
    SELECT o.parent_id, up.depth + 1 FROM app.org_unit o JOIN up ON o.tenant_id = p_tenant AND o.id = up.id
     WHERE o.parent_id IS NOT NULL AND up.depth < 30)
  SELECT coalesce(
    (SELECT a.calendar_id FROM app.calendar_assignment a WHERE a.tenant_id = p_tenant AND a.user_id = p_user),
    (SELECT a.calendar_id FROM up JOIN app.calendar_assignment a ON a.tenant_id = p_tenant AND a.unit_id = up.id ORDER BY up.depth LIMIT 1),
    (SELECT c.id FROM app.business_calendar c WHERE c.tenant_id = p_tenant AND c.is_default));
$$;
REVOKE ALL ON FUNCTION app.calendar_of_user(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calendar_of_user(uuid, uuid) TO app_rw, app_worker, app_ro;

-- Removing other working hours: timers counted on them keep their times and move to the main
-- working week for anything still to count (a pause, a resume). Admins only.
CREATE FUNCTION app.calendar_remove(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_tenant  uuid := app.ctx_tenant();
  v_default uuid;
BEGIN
  IF NOT (app.ctx_is_people_admin() OR app.ctx_has_role('platform.sla_admin')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_default FROM app.business_calendar WHERE tenant_id = v_tenant AND is_default;
  IF v_default IS NULL OR v_default = p_id THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM app.sla_definition WHERE tenant_id = v_tenant AND calendar_id = p_id) THEN
    RAISE EXCEPTION 'calendar used by an SLA rule' USING ERRCODE = '23503';
  END IF;
  UPDATE app.task_sla SET calendar_id = v_default WHERE tenant_id = v_tenant AND calendar_id = p_id;
  DELETE FROM app.business_calendar WHERE tenant_id = v_tenant AND id = p_id;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION app.calendar_remove(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calendar_remove(uuid) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.calendar_remove(uuid);
DROP FUNCTION IF EXISTS app.calendar_of_user(uuid, uuid);
DROP TABLE IF EXISTS app.calendar_assignment;
