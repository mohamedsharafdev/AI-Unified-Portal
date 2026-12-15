-- Up Migration
-- A person's own marks on an item (a memo, a request): "follow up" (a flag) and "favourite" (a
-- star). Private to each person; they come back to the item from Self portal.
CREATE TABLE app.task_mark (
  tenant_id   uuid        NOT NULL,
  user_id     uuid        NOT NULL,
  task_id     uuid        NOT NULL,
  kind        text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_mark_pkey PRIMARY KEY (tenant_id, user_id, task_id, kind),
  CONSTRAINT task_mark_kind_ck CHECK (kind IN ('follow', 'star')),
  CONSTRAINT task_mark_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT task_mark_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_mark_user_idx ON app.task_mark (tenant_id, user_id, kind, created_at DESC);

ALTER TABLE app.task_mark ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_mark_tenant_isolation ON app.task_mark AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY task_mark_own ON app.task_mark FOR ALL TO app_rw
  USING (user_id = (SELECT app.ctx_user())) WITH CHECK (user_id = (SELECT app.ctx_user()));
GRANT SELECT, INSERT, DELETE ON app.task_mark TO app_rw;

-- Down Migration
DROP TABLE IF EXISTS app.task_mark;
