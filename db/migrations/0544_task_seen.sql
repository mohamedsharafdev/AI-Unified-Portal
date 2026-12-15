-- Up Migration
-- Who opened what, and when: one row per person and item (a request, a memo, a memo's copy).
--   first_seen_at  the first time they opened it (shown in a memo's tracking as "opened")
--   seen_at        the last time (an item in Self portal is unread until it is opened after it arrived)
-- Each person writes only their own rows. Modules read the first opening of an item through
-- app.task_seen_by, from their own SECURITY DEFINER functions that check who may read the item.
CREATE TABLE app.task_seen (
  tenant_id      uuid        NOT NULL,
  user_id        uuid        NOT NULL,
  task_id        uuid        NOT NULL,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  seen_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_seen_pkey PRIMARY KEY (tenant_id, user_id, task_id),
  CONSTRAINT task_seen_order_ck CHECK (seen_at >= first_seen_at),
  CONSTRAINT task_seen_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT task_seen_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_seen_task_idx ON app.task_seen (tenant_id, task_id);

ALTER TABLE app.task_seen ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_seen_tenant_isolation ON app.task_seen AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY task_seen_own ON app.task_seen FOR ALL TO app_rw
  USING (user_id = (SELECT app.ctx_user())) WITH CHECK (user_id = (SELECT app.ctx_user()));
GRANT SELECT, INSERT, UPDATE ON app.task_seen TO app_rw;

-- When each person first (and last) opened an item. No grant: called by modules' definer functions only.
CREATE FUNCTION app.task_seen_by(p_tenant uuid, p_task uuid)
RETURNS TABLE (user_id uuid, first_seen_at timestamptz, seen_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT s.user_id, s.first_seen_at, s.seen_at FROM app.task_seen s WHERE s.tenant_id = p_tenant AND s.task_id = p_task;
$$;
REVOKE ALL ON FUNCTION app.task_seen_by(uuid, uuid) FROM PUBLIC;

-- The person opened an item: their own row, in their own name. An id that is not a task is ignored.
-- (Definer: a memo's CC reads the memo through its module, not through the task's own policies.)
CREATE FUNCTION app.task_mark_seen(p_tenant uuid, p_task uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.task_seen (tenant_id, user_id, task_id)
  SELECT t.tenant_id, app.ctx_user(), t.id FROM app.task t
   WHERE t.tenant_id = p_tenant AND t.id = p_task AND p_tenant = app.ctx_tenant() AND app.ctx_user() IS NOT NULL
  ON CONFLICT (tenant_id, user_id, task_id) DO UPDATE SET seen_at = now();
$$;
REVOKE ALL ON FUNCTION app.task_mark_seen(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.task_mark_seen(uuid, uuid) TO app_rw;

-- When the signed-in person last opened an item (null: never), for Self portal's unread marks.
CREATE FUNCTION app.task_seen_at(p_tenant uuid, p_task uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, app AS $$
  SELECT s.seen_at FROM app.task_seen s WHERE s.tenant_id = p_tenant AND s.user_id = app.ctx_user() AND s.task_id = p_task;
$$;
GRANT EXECUTE ON FUNCTION app.task_seen_at(uuid, uuid) TO app_rw, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.task_seen_at(uuid, uuid);
DROP FUNCTION IF EXISTS app.task_mark_seen(uuid, uuid);
DROP FUNCTION IF EXISTS app.task_seen_by(uuid, uuid);
DROP TABLE IF EXISTS app.task_seen;
