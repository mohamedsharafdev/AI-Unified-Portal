-- Up Migration
-- Who still has to decide an approval step, for notifications that name only the step (deadline
-- reminders). Kept with the approval tables so other modules read it without touching them.
CREATE FUNCTION app.approval_pending_approvers(p_tenant uuid, p_step uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT user_id FROM app.approval_step_approver WHERE tenant_id = p_tenant AND step_id = p_step AND pending;
$$;
REVOKE ALL ON FUNCTION app.approval_pending_approvers(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.approval_pending_approvers(uuid, uuid) TO app_worker;

-- Down Migration
DROP FUNCTION IF EXISTS app.approval_pending_approvers(uuid, uuid);
