-- Up Migration
-- Phase 5: notification templates edited in the Studio.
--
--   notification_template  + name / name_ar (what the Studio lists), + condition (an expression over
--                          the event, e.g. outcome == 'rejected'; NULL = always), + description
--   Studio admins (tenant-wide) edit templates, like holders of platform.notification_admin,
--   and read the delivery log (notification_message) for the admin dashboard.

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.notification_template
  ADD COLUMN name        text NOT NULL DEFAULT '',
  ADD COLUMN name_ar     text,
  ADD COLUMN description text NOT NULL DEFAULT '',
  ADD COLUMN condition   text,
  ADD CONSTRAINT notification_template_name_ck CHECK (length(name) <= 200 AND (name_ar IS NULL OR length(name_ar) <= 200)),
  ADD CONSTRAINT notification_template_description_ck CHECK (length(description) <= 1000),
  ADD CONSTRAINT notification_template_condition_ck CHECK (condition IS NULL OR length(condition) BETWEEN 1 AND 2000);
UPDATE app.notification_template SET name = code WHERE name = '';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_template', 'notification_template_body'] LOOP
    EXECUTE format('DROP POLICY %I ON app.%I', t || '_admin', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_has_role('platform.notification_admin')) OR (SELECT app.ctx_is_people_admin()))
                     WITH CHECK ((SELECT app.ctx_has_role('platform.notification_admin')) OR (SELECT app.ctx_is_people_admin()))$p$, t || '_admin', t);
  END LOOP;
END
$$;

-- Delivery log for Studio admins (status, errors); recipients still see only their own messages.
CREATE POLICY notification_message_admin ON app.notification_message FOR SELECT TO app_rw
  USING ((SELECT app.ctx_is_people_admin()));
CREATE INDEX notification_message_recent_idx ON app.notification_message (tenant_id, created_at DESC);

-- Down Migration
DROP INDEX IF EXISTS app.notification_message_recent_idx;
DROP POLICY IF EXISTS notification_message_admin ON app.notification_message;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_template', 'notification_template_body'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON app.%I', t || '_admin', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR ALL TO app_rw
                     USING ((SELECT app.ctx_has_role('platform.notification_admin')))
                     WITH CHECK ((SELECT app.ctx_has_role('platform.notification_admin')))$p$, t || '_admin', t);
  END LOOP;
END
$$;
ALTER TABLE app.notification_template
  DROP CONSTRAINT IF EXISTS notification_template_condition_ck,
  DROP CONSTRAINT IF EXISTS notification_template_description_ck,
  DROP CONSTRAINT IF EXISTS notification_template_name_ck,
  DROP COLUMN IF EXISTS condition,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS name_ar,
  DROP COLUMN IF EXISTS name;
