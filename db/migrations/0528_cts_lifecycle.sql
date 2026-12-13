-- Up Migration
-- CTS lifecycle: the worker gives a memo its official reference when the approval completes.
-- cts_assign_reference (0526) required the caller to read the letter; the CTS lifecycle runs as
-- app_worker with no user, so the worker is now allowed too (still only in its tenant context).
CREATE OR REPLACE FUNCTION app.cts_assign_reference(p_tenant uuid, p_correspondence uuid, p_at timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_ref  text;
  v_unit uuid;
  v_code text;
  v_year smallint := extract(year FROM p_at AT TIME ZONE 'Asia/Dubai')::smallint;
  v      integer;
BEGIN
  IF p_tenant IS DISTINCT FROM app.ctx_tenant()
     OR NOT (session_user = 'app_worker' OR app.cts_can_read(p_tenant, p_correspondence)) THEN
    RAISE EXCEPTION 'letter not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT reference_no, from_unit_id INTO v_ref, v_unit
    FROM app.cts_correspondence WHERE tenant_id = p_tenant AND id = p_correspondence FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'letter not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_ref IS NOT NULL THEN
    RETURN v_ref;
  END IF;
  v_code := app.org_unit_code_of(p_tenant, v_unit);
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'the sending department has no code' USING ERRCODE = '23514', CONSTRAINT = 'cts_no_unit_code';
  END IF;
  INSERT INTO app.cts_reference_sequence AS s (tenant_id, unit_code, year, next_value)
  VALUES (p_tenant, v_code, v_year, 2)
  ON CONFLICT (tenant_id, unit_code, year) DO UPDATE SET next_value = s.next_value + 1
  RETURNING s.next_value - 1 INTO v;
  v_ref := v_code || '/' || v_year || '/' || CASE WHEN v < 10000 THEN lpad(v::text, 4, '0') ELSE v::text END;
  UPDATE app.cts_correspondence SET reference_no = v_ref WHERE tenant_id = p_tenant AND id = p_correspondence;
  RETURN v_ref;
END
$$;
REVOKE ALL ON FUNCTION app.cts_assign_reference(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_assign_reference(uuid, uuid, timestamptz) TO app_rw, app_worker;


-- The approvals printed on the memo, frozen when it is sent: [{userId, decidedAt}] in order.
-- Recipients cannot read the approval itself, and the sent memo must not change afterwards.
ALTER TABLE app.cts_correspondence
  ADD COLUMN approvals jsonb,
  ADD CONSTRAINT cts_correspondence_approvals_ck CHECK (approvals IS NULL OR jsonb_typeof(approvals) = 'array');

-- Down Migration
ALTER TABLE app.cts_correspondence DROP COLUMN IF EXISTS approvals;
