-- Up Migration
-- A two-part reference prefix may now have 2 to 5 letters on each side of the dash
-- (HR-LV, FIN-PROC, SAL-IT): department, then service. Numbering is unchanged:
-- a two-part prefix adds the year and a 5-digit yearly counter (FIN-PROC-2026-00001).
ALTER TABLE app.service_version
  DROP CONSTRAINT service_version_number_prefix_ck,
  ADD CONSTRAINT service_version_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2,5}-[A-Z]{2,5})$');

ALTER TABLE app.task
  DROP CONSTRAINT task_number_prefix_ck,
  ADD CONSTRAINT task_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2,5}-[A-Z]{2,5})$');

ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_ck,
  ADD CONSTRAINT number_sequence_prefix_ck CHECK (prefix ~ '^([A-Z]{2,5}|[A-Z]{2,5}-[A-Z]{2,5}-[0-9]{4})$');

CREATE OR REPLACE FUNCTION app.next_number(p_tenant_id uuid, p_prefix text, p_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v     bigint;
  v_key text := p_prefix;
BEGIN
  IF p_prefix ~ '^[A-Z]{2,5}-[A-Z]{2,5}$' THEN
    v_key := p_prefix || '-' || to_char(p_at AT TIME ZONE 'Asia/Dubai', 'YYYY');
  END IF;
  UPDATE app.number_sequence SET next_value = next_value + 1
   WHERE tenant_id = p_tenant_id AND prefix = v_key
  RETURNING next_value - 1 INTO v;
  IF NOT FOUND THEN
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

-- Down Migration
-- Back to 2 letters on each side; NOT VALID keeps rows made under the wider rule.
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

ALTER TABLE app.number_sequence
  DROP CONSTRAINT number_sequence_prefix_ck,
  ADD CONSTRAINT number_sequence_prefix_ck CHECK (prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2}-[0-9]{4})$') NOT VALID;
ALTER TABLE app.task
  DROP CONSTRAINT task_number_prefix_ck,
  ADD CONSTRAINT task_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2})$') NOT VALID;
ALTER TABLE app.service_version
  DROP CONSTRAINT service_version_number_prefix_ck,
  ADD CONSTRAINT service_version_number_prefix_ck CHECK (number_prefix IS NULL OR number_prefix ~ '^([A-Z]{2,5}|[A-Z]{2}-[A-Z]{2})$') NOT VALID;
