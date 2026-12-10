-- Up Migration
-- A service may give its requests their own reference prefix (LV0000001 for leave), set in the
-- Studio and reviewed with the rest of the service. Requests of services without one keep the
-- request type's prefix (REQ). Services that share a prefix share its counter, so numbers stay
-- unique per tenant either way (task_number_uk).
ALTER TABLE app.service_version
  ADD COLUMN number_prefix text,
  ADD CONSTRAINT service_version_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^[A-Z]{2,5}$');

-- The prefix is captured when the request is created (draft or not), so a later change to the
-- service does not change the prefix of a request already started.
ALTER TABLE app.task
  ADD COLUMN number_prefix text,
  ADD CONSTRAINT task_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^[A-Z]{2,5}$');

-- Counters are no longer only for the request types' prefixes.
ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_fk,
  ADD CONSTRAINT number_sequence_prefix_ck CHECK (prefix ~ '^[A-Z]{2,5}$');

CREATE OR REPLACE FUNCTION app.tg_task_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  v_prefix   text;
  v_terminal boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.number IS DISTINCT FROM OLD.number AND OLD.number IS NOT NULL THEN
    RAISE EXCEPTION 'task number is immutable once assigned'
      USING ERRCODE = '23514', CONSTRAINT = 'task_number_immutable';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.number IS NOT NULL THEN
    RAISE EXCEPTION 'task numbers are assigned by the database'
      USING ERRCODE = '23514', CONSTRAINT = 'task_number_assigned';
  END IF;
  IF NEW.number IS NULL AND NEW.state <> 'draft' THEN
    v_prefix := NEW.number_prefix;
    IF v_prefix IS NULL THEN
      SELECT number_prefix INTO STRICT v_prefix FROM app.class_registry WHERE sys_class_name = NEW.sys_class_name;
    END IF;
    NEW.number := app.next_number(NEW.tenant_id, v_prefix);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state IS DISTINCT FROM OLD.state AND NEW.state = 'draft' THEN
    RAISE EXCEPTION 'a submitted task cannot return to draft'
      USING ERRCODE = '23514', CONSTRAINT = 'task_state_draft_once';
  END IF;
  SELECT is_terminal INTO STRICT v_terminal FROM app.task_state WHERE code = NEW.state;
  IF v_terminal AND NEW.closed_at IS NULL THEN
    NEW.closed_at := now();
  ELSIF NOT v_terminal THEN
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- Down Migration
CREATE OR REPLACE FUNCTION app.tg_task_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  v_prefix   text;
  v_terminal boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.number IS DISTINCT FROM OLD.number AND OLD.number IS NOT NULL THEN
    RAISE EXCEPTION 'task number is immutable once assigned'
      USING ERRCODE = '23514', CONSTRAINT = 'task_number_immutable';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.number IS NOT NULL THEN
    RAISE EXCEPTION 'task numbers are assigned by the database'
      USING ERRCODE = '23514', CONSTRAINT = 'task_number_assigned';
  END IF;
  IF NEW.number IS NULL AND NEW.state <> 'draft' THEN
    SELECT number_prefix INTO STRICT v_prefix FROM app.class_registry WHERE sys_class_name = NEW.sys_class_name;
    NEW.number := app.next_number(NEW.tenant_id, v_prefix);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state IS DISTINCT FROM OLD.state AND NEW.state = 'draft' THEN
    RAISE EXCEPTION 'a submitted task cannot return to draft'
      USING ERRCODE = '23514', CONSTRAINT = 'task_state_draft_once';
  END IF;
  SELECT is_terminal INTO STRICT v_terminal FROM app.task_state WHERE code = NEW.state;
  IF v_terminal AND NEW.closed_at IS NULL THEN
    NEW.closed_at := now();
  ELSIF NOT v_terminal THEN
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- Counters for service prefixes go; numbers already given stay on their requests.
DELETE FROM app.number_sequence s WHERE NOT EXISTS (SELECT 1 FROM app.class_registry c WHERE c.number_prefix = s.prefix);
ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_ck,
  ADD CONSTRAINT number_sequence_prefix_fk FOREIGN KEY (prefix) REFERENCES app.class_registry (number_prefix) ON DELETE RESTRICT;
ALTER TABLE app.task DROP COLUMN number_prefix;
ALTER TABLE app.service_version DROP COLUMN number_prefix;
