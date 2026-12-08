-- Up Migration
-- Notification engine: templates per event type (optionally per class), one
-- body per locale and channel, and a delivery log that doubles as the send queue.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.notification_template (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id       uuid        NOT NULL,
  code            text        NOT NULL,
  event_type      text        NOT NULL,
  -- NULL = applies to every class.
  sys_class_name  text,
  channel         text        NOT NULL,
  -- e.g. ["requester", "assignee", "approvers", "group:<uuid>"]
  recipients      jsonb       NOT NULL,
  active          boolean     NOT NULL DEFAULT true,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_template_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT notification_template_code_uk UNIQUE (tenant_id, code),
  CONSTRAINT notification_template_event_ck CHECK (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\.v[1-9][0-9]*$'),
  CONSTRAINT notification_template_channel_ck CHECK (channel IN ('email', 'sms', 'teams')),
  CONSTRAINT notification_template_recipients_ck CHECK (jsonb_typeof(recipients) = 'array' AND jsonb_array_length(recipients) >= 1),
  CONSTRAINT notification_template_tenant_fk FOREIGN KEY (tenant_id) REFERENCES app.tenant (id) ON DELETE RESTRICT,
  CONSTRAINT notification_template_class_fk FOREIGN KEY (sys_class_name) REFERENCES app.class_registry (sys_class_name) ON DELETE RESTRICT
);
CREATE INDEX notification_template_event_idx ON app.notification_template (tenant_id, event_type) WHERE active;

CREATE TABLE app.notification_template_body (
  tenant_id    uuid        NOT NULL,
  template_id  uuid        NOT NULL,
  locale       text        NOT NULL,
  -- NULL for channels without a subject (sms, teams).
  subject      text,
  body         text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_template_body_pkey PRIMARY KEY (tenant_id, template_id, locale),
  CONSTRAINT notification_template_body_locale_ck CHECK (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  CONSTRAINT notification_template_body_size_ck CHECK (length(body) <= 100000),
  CONSTRAINT notification_template_body_template_fk FOREIGN KEY (tenant_id, template_id) REFERENCES app.notification_template (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE app.notification_message (
  id                 uuid        NOT NULL DEFAULT app.uuid_v7(),
  tenant_id          uuid        NOT NULL,
  event_id           uuid        NOT NULL,
  template_id        uuid        NOT NULL,
  task_id            uuid        NOT NULL,
  recipient_id       uuid        NOT NULL,
  channel            text        NOT NULL,
  address            text        NOT NULL,
  locale             text        NOT NULL,
  -- NULL for channels without a subject.
  subject            text,
  body               text        NOT NULL,
  status             text        NOT NULL DEFAULT 'queued',
  attempts           integer     NOT NULL DEFAULT 0,
  available_at       timestamptz NOT NULL DEFAULT now(),
  -- NULL unless a delivery attempt failed.
  last_error         text,
  -- NULL until delivered.
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_message_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT notification_message_once_uk UNIQUE (tenant_id, event_id, template_id, recipient_id),
  CONSTRAINT notification_message_status_ck CHECK (status IN ('queued', 'sent', 'failed', 'dead', 'skipped')),
  CONSTRAINT notification_message_sent_ck CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT notification_message_template_fk FOREIGN KEY (tenant_id, template_id) REFERENCES app.notification_template (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT notification_message_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT notification_message_recipient_fk FOREIGN KEY (tenant_id, recipient_id) REFERENCES app.app_user (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX notification_message_queue_idx ON app.notification_message (available_at) WHERE status IN ('queued', 'failed');
CREATE INDEX notification_message_task_idx ON app.notification_message (tenant_id, task_id, created_at);

DO $$
DECLARE
  t text;
BEGIN
  CREATE TRIGGER notification_template_timestamps BEFORE INSERT OR UPDATE ON app.notification_template
    FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
  CREATE TRIGGER notification_template_version BEFORE UPDATE ON app.notification_template
    FOR EACH ROW EXECUTE FUNCTION app.tg_version();
  CREATE TRIGGER notification_template_body_timestamps BEFORE INSERT OR UPDATE ON app.notification_template_body
    FOR EACH ROW EXECUTE FUNCTION app.tg_timestamps();
  CREATE TRIGGER notification_template_audit AFTER INSERT OR UPDATE OR DELETE ON app.notification_template
    FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');
  CREATE TRIGGER notification_template_body_audit AFTER INSERT OR UPDATE OR DELETE ON app.notification_template_body
    FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'template_id', 'locale');
  FOREACH t IN ARRAY ARRAY['notification_template', 'notification_template_body', 'notification_message'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
                     USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()))$p$,
                   t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker_all', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_worker', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['notification_template', 'notification_template_body'] LOOP
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_rw, app_ro USING (true)', t || '_read', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_has_role('platform.notification_admin')))
                     WITH CHECK ((SELECT app.ctx_has_role('platform.notification_admin')))$p$, t || '_admin', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_rw', t);
    EXECUTE format('GRANT SELECT ON app.%I TO app_ro', t);
  END LOOP;
END
$$;
-- A user sees the messages addressed to them.
CREATE POLICY notification_message_own ON app.notification_message FOR SELECT TO app_rw, app_ro
  USING (recipient_id = (SELECT app.ctx_user()));
GRANT SELECT ON app.notification_message TO app_rw, app_ro;

-- Delivery queue claim across tenants (lease, SKIP LOCKED), like the outbox.
CREATE OR REPLACE FUNCTION app.notification_claim(p_limit integer, p_lease interval)
RETURNS SETOF app.notification_message
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH due AS (
    SELECT tenant_id, id FROM app.notification_message
     WHERE status IN ('queued', 'failed') AND available_at <= now()
     ORDER BY available_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  UPDATE app.notification_message m
     SET available_at = now() + p_lease, attempts = m.attempts + 1
    FROM due WHERE m.tenant_id = due.tenant_id AND m.id = due.id
  RETURNING m.*;
$$;

CREATE OR REPLACE FUNCTION app.notification_mark(p_tenant uuid, p_id uuid, p_status text, p_error text, p_retry_at timestamptz)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  UPDATE app.notification_message
     SET status = p_status,
         sent_at = CASE WHEN p_status = 'sent' THEN now() END,
         last_error = CASE WHEN p_status = 'sent' THEN NULL ELSE left(p_error, 2000) END,
         available_at = coalesce(p_retry_at, available_at)
   WHERE tenant_id = p_tenant AND id = p_id AND status IN ('queued', 'failed');
$$;
GRANT EXECUTE ON FUNCTION app.notification_claim(integer, interval), app.notification_mark(uuid, uuid, text, text, timestamptz) TO app_worker;

-- Down Migration
DROP FUNCTION IF EXISTS app.notification_mark(uuid, uuid, text, text, timestamptz);
DROP FUNCTION IF EXISTS app.notification_claim(integer, interval);
DROP TABLE IF EXISTS app.notification_message;
DROP TABLE IF EXISTS app.notification_template_body;
DROP TABLE IF EXISTS app.notification_template;
