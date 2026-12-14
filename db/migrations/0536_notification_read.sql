-- Up Migration
-- The bell's read state, per person, kept on the server so it follows them across devices:
--   notification_seen  "mark all as read": everything that happened before seen_at is read
--   notification_read  single notes opened since (by the bell's own key, e.g. "a:<step id>")
-- Rows older than 60 days are pruned on write; a note that old is past the bell's window.
CREATE TABLE app.notification_seen (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  seen_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_seen_pkey PRIMARY KEY (tenant_id, user_id),
  CONSTRAINT notification_seen_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE app.notification_read (
  tenant_id  uuid        NOT NULL,
  user_id    uuid        NOT NULL,
  note_key   text        NOT NULL,
  read_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_read_pkey PRIMARY KEY (tenant_id, user_id, note_key),
  CONSTRAINT notification_read_key_ck CHECK (length(note_key) BETWEEN 1 AND 200),
  CONSTRAINT notification_read_user_fk FOREIGN KEY (tenant_id, user_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_seen', 'notification_read'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    -- Each person reads and writes only their own read state.
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING (user_id = (SELECT app.ctx_user())) WITH CHECK (user_id = (SELECT app.ctx_user()))$p$,
                   t || '_own', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_rw', t);
  END LOOP;
END
$$;

-- Down Migration
DROP TABLE IF EXISTS app.notification_read;
DROP TABLE IF EXISTS app.notification_seen;
