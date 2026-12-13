-- Up Migration
-- Studio review notices by email: when a change is sent for review (to its publishers) and when it is
-- published or sent back (to its author). These messages belong to a Studio change, not to a request,
-- and use the built-in wording (no tenant template), so task_id and template_id may be empty.
SET LOCAL lock_timeout = '5s';

ALTER TABLE app.notification_message
  ALTER COLUMN task_id DROP NOT NULL,
  ALTER COLUMN template_id DROP NOT NULL,
  ADD COLUMN studio_change_id uuid,
  ADD CONSTRAINT notification_message_subject_ck CHECK (task_id IS NOT NULL OR studio_change_id IS NOT NULL),
  ADD CONSTRAINT notification_message_template_ck CHECK (template_id IS NOT NULL OR studio_change_id IS NOT NULL);

-- One message per event and person when there is no template.
CREATE UNIQUE INDEX notification_message_builtin_once_uk ON app.notification_message (tenant_id, event_id, recipient_id) WHERE template_id IS NULL;

-- Down Migration
DELETE FROM app.notification_message WHERE task_id IS NULL OR template_id IS NULL;
DROP INDEX IF EXISTS app.notification_message_builtin_once_uk;
ALTER TABLE app.notification_message
  DROP CONSTRAINT IF EXISTS notification_message_template_ck,
  DROP CONSTRAINT IF EXISTS notification_message_subject_ck,
  DROP COLUMN IF EXISTS studio_change_id,
  ALTER COLUMN template_id SET NOT NULL,
  ALTER COLUMN task_id SET NOT NULL;
