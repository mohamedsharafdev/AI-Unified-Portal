-- Up Migration
-- A service's reference prefix may now be two 2-letter parts, department then service (HR-LV).
-- Their numbers add the year and a 5-digit counter that starts again each year: HR-LV-2026-00123.
-- The year is the calendar year in Dubai time (the portal's working time zone).
-- Plain prefixes (LV, REQ) keep their numbers exactly as before (LV0000001).
ALTER TABLE app.service_version
  DROP CONSTRAINT service_version_number_prefix_ck,
  ADD CONSTRAINT service_version_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2})$');

ALTER TABLE app.task
  DROP CONSTRAINT task_number_prefix_ck,
  ADD CONSTRAINT task_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2})$');

-- A yearly counter is kept under its prefix and year (HR-LV-2026).
ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_ck,
  ADD CONSTRAINT number_sequence_prefix_ck CHECK (prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2}-[0-9]{4})$');

-- The year comes from when the number is given (the request is sent): p_at, now() by default.
CREATE OR REPLACE FUNCTION app.next_number(p_tenant_id uuid, p_prefix text, p_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v     bigint;
  v_key text := p_prefix;
BEGIN
  IF p_prefix ~ '^[A-Z]{2}-[A-Z]{2}$' THEN
    v_key := p_prefix || '-' || to_char(p_at AT TIME ZONE 'Asia/Dubai', 'YYYY');
  END IF;
  UPDATE app.number_sequence SET next_value = next_value + 1
   WHERE tenant_id = p_tenant_id AND prefix = v_key
  RETURNING next_value - 1 INTO v;
  IF NOT FOUND THEN
    -- First number for this tenant and prefix (and year). ON CONFLICT covers the race
    -- where two transactions create the counter at the same time.
    INSERT INTO app.number_sequence AS s (tenant_id, prefix, next_value)
    VALUES (p_tenant_id, v_key, 2)
    ON CONFLICT (tenant_id, prefix) DO UPDATE SET next_value = s.next_value + 1
    RETURNING s.next_value - 1 INTO v;
  END IF;
  IF v_key <> p_prefix THEN
    RETURN v_key || '-' || CASE WHEN v < 100000 THEN lpad(v::text, 5, '0') ELSE v::text END;
  END IF;
  RETURN p_prefix || CASE WHEN v < 10000000 THEN lpad(v::text, 7, '0') ELSE v::text END;
END
$$;

CREATE OR REPLACE FUNCTION app.next_number(p_tenant_id uuid, p_prefix text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT app.next_number(p_tenant_id, p_prefix, now());
$$;

REVOKE ALL ON FUNCTION app.next_number(uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_number(uuid, text, timestamptz) TO app_rw, app_worker;

-- Down Migration
DROP FUNCTION app.next_number(uuid, text, timestamptz);

CREATE OR REPLACE FUNCTION app.next_number(p_tenant_id uuid, p_prefix text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v bigint;
BEGIN
  UPDATE app.number_sequence SET next_value = next_value + 1
   WHERE tenant_id = p_tenant_id AND prefix = p_prefix
  RETURNING next_value - 1 INTO v;
  IF NOT FOUND THEN
    INSERT INTO app.number_sequence AS s (tenant_id, prefix, next_value)
    VALUES (p_tenant_id, p_prefix, 2)
    ON CONFLICT (tenant_id, prefix) DO UPDATE SET next_value = s.next_value + 1
    RETURNING s.next_value - 1 INTO v;
  END IF;
  RETURN p_prefix || CASE WHEN v < 10000000 THEN lpad(v::text, 7, '0') ELSE v::text END;
END
$$;

-- NOT VALID: rows made under the new rule (HR-LV, HR-LV-2026) stay; only new rows are checked.
ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_ck,
  ADD CONSTRAINT number_sequence_prefix_ck CHECK (prefix ~ '^[A-Z]{2,5}$') NOT VALID;
ALTER TABLE app.task
  DROP CONSTRAINT task_number_prefix_ck,
  ADD CONSTRAINT task_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^[A-Z]{2,5}$') NOT VALID;
ALTER TABLE app.service_version
  DROP CONSTRAINT service_version_number_prefix_ck,
  ADD CONSTRAINT service_version_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^[A-Z]{2,5}$') NOT VALID;
