-- Up Migration
-- CTS lifecycle: the worker gives a memo its official reference when the approval completes,
-- freezes the approvals printed on it, and gives it a verification code for its QR code.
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

-- Verification: the QR code printed on a sent memo opens /verify/<code>, which anyone can open
-- (a printed copy travels). It answers only whether the memo is genuine and its outline: the
-- reference, the sending department, the dates and the approvers; the subject only when the memo
-- is not confidential or restricted; never the body.
ALTER TABLE app.cts_correspondence
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN verify_code text,
  ADD CONSTRAINT cts_correspondence_verify_code_ck CHECK (verify_code IS NULL OR verify_code ~ '^[A-Za-z0-9_-]{22}$');
CREATE UNIQUE INDEX cts_correspondence_verify_code_uk ON app.cts_correspondence (verify_code) WHERE verify_code IS NOT NULL;

CREATE OR REPLACE FUNCTION app.cts_verify(p_code text)
RETURNS TABLE (reference_no text, from_name text, from_name_ar text, document_date date, sent_at timestamptz,
               subject text, approvers jsonb, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT c.reference_no, o.name, o.name_ar, c.document_date, c.sent_at,
         CASE WHEN c.classification = 'normal' THEN c.form_data ->> 'subject' END,
         coalesce((SELECT jsonb_agg(jsonb_build_object('name', u.display_name, 'at', a.value ->> 'decidedAt') ORDER BY a.ordinality)
                     FROM jsonb_array_elements(c.approvals) WITH ORDINALITY a
                     LEFT JOIN app.app_user u ON u.tenant_id = c.tenant_id AND u.id = (a.value ->> 'userId')::uuid), '[]'::jsonb),
         c.cts_state
    FROM app.cts_correspondence c
    LEFT JOIN app.org_unit o ON o.tenant_id = c.tenant_id AND o.id = c.from_unit_id
   WHERE p_code ~ '^[A-Za-z0-9_-]{22}$' AND c.verify_code = p_code AND c.reference_no IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION app.cts_verify(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_verify(text) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.cts_verify(text);
ALTER TABLE app.cts_correspondence DROP COLUMN IF EXISTS verify_code, DROP COLUMN IF EXISTS sent_at;
ALTER TABLE app.cts_correspondence DROP COLUMN IF EXISTS approvals;
