-- Up Migration
-- External correspondence (requests backlog item 54).
--   Outgoing: a memo addressed to external parties (To or CC). The author switches a draft between
--   internal and outgoing; once submitted the direction is fixed. Its reference is OUT/YEAR/COUNTER.
--   Each party's copy is dispatched by hand, post, email or courier; the dispatch is recorded on the
--   recipient row, and the memo closes when every party has it and every internal copy is done.
--   Incoming: a letter from a party is registered by the incoming mail clerk (cts.registrar) with
--   the party's own reference and date; it is sent to departments or people at once and gets
--   IN/YEAR/COUNTER. Counters for IN and OUT are kept apart from department short codes.
SET LOCAL lock_timeout = '5s';

-- Parties: a short code and a note for the admin; reading stays open to everyone signed in.
ALTER TABLE app.cts_party
  ADD COLUMN short_code text,
  ADD CONSTRAINT cts_party_short_code_ck CHECK (short_code IS NULL OR short_code ~ '^[A-Z][A-Z0-9-]{1,19}$');
CREATE UNIQUE INDEX cts_party_short_code_uk ON app.cts_party (tenant_id, short_code) WHERE short_code IS NOT NULL;

-- Direction: internal <-> outgoing while the author still edits; incoming never changes.
DROP TRIGGER cts_correspondence_frozen ON app.cts_correspondence;
CREATE TRIGGER cts_correspondence_frozen BEFORE UPDATE ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('service_version_id', 'form_version_id');
CREATE OR REPLACE FUNCTION app.tg_cts_direction() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.direction IS DISTINCT FROM OLD.direction AND (
       OLD.direction = 'incoming' OR NEW.direction = 'incoming' OR OLD.cts_state NOT IN ('draft', 'returned')) THEN
    RAISE EXCEPTION 'the direction of a letter changes only between internal and outgoing while it is a draft'
      USING ERRCODE = '23514', CONSTRAINT = 'cts_direction_frozen';
  END IF;
  RETURN NEW;
END
$$;
GRANT EXECUTE ON FUNCTION app.tg_cts_direction() TO app_rw, app_worker;
CREATE TRIGGER cts_correspondence_direction BEFORE UPDATE OF direction ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_direction();

-- Parties may be To or CC; never the designated person.
ALTER TABLE app.cts_recipient DROP CONSTRAINT cts_recipient_party_ck;
ALTER TABLE app.cts_recipient
  ADD COLUMN dispatched_at   timestamptz,
  ADD COLUMN dispatch_method text,
  ADD COLUMN dispatched_by   uuid,
  ADD COLUMN dispatch_note   text NOT NULL DEFAULT '',
  ADD CONSTRAINT cts_recipient_dispatch_ck CHECK (
    (dispatched_at IS NULL AND dispatch_method IS NULL AND dispatched_by IS NULL)
    OR (party_id IS NOT NULL AND dispatched_at IS NOT NULL AND dispatched_by IS NOT NULL
        AND dispatch_method IN ('email', 'hand', 'post', 'courier', 'other'))),
  ADD CONSTRAINT cts_recipient_dispatch_note_ck CHECK (length(dispatch_note) <= 500),
  ADD CONSTRAINT cts_recipient_dispatched_by_fk FOREIGN KEY (tenant_id, dispatched_by) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT;

-- References: IN/2026/0001 and OUT/2026/0001; internal memos keep their department's code.
CREATE OR REPLACE FUNCTION app.cts_assign_reference(p_tenant uuid, p_correspondence uuid, p_at timestamptz DEFAULT now())
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_ref  text;
  v_unit uuid;
  v_dir  text;
  v_code text;
  v_key  text;
  v_year smallint := extract(year FROM p_at AT TIME ZONE 'Asia/Dubai')::smallint;
  v      integer;
BEGIN
  IF p_tenant IS DISTINCT FROM app.ctx_tenant()
     OR NOT (session_user = 'app_worker' OR app.cts_can_read(p_tenant, p_correspondence)) THEN
    RAISE EXCEPTION 'letter not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT reference_no, from_unit_id, direction INTO v_ref, v_unit, v_dir
    FROM app.cts_correspondence WHERE tenant_id = p_tenant AND id = p_correspondence FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'letter not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_ref IS NOT NULL THEN
    RETURN v_ref;
  END IF;
  IF v_dir = 'internal' THEN
    v_code := app.org_unit_code_of(p_tenant, v_unit);
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'the sending department has no code' USING ERRCODE = '23514', CONSTRAINT = 'cts_no_unit_code';
    END IF;
    v_key := v_code;
  ELSE
    v_code := CASE v_dir WHEN 'incoming' THEN 'IN' ELSE 'OUT' END;
    -- '#' never starts a department short code, so these counters stay apart.
    v_key := '#' || v_code;
  END IF;
  INSERT INTO app.cts_reference_sequence AS s (tenant_id, unit_code, year, next_value)
  VALUES (p_tenant, v_key, v_year, 2)
  ON CONFLICT (tenant_id, unit_code, year) DO UPDATE SET next_value = s.next_value + 1
  RETURNING s.next_value - 1 INTO v;
  v_ref := v_code || '/' || v_year || '/' || CASE WHEN v < 10000 THEN lpad(v::text, 4, '0') ELSE v::text END;
  UPDATE app.cts_correspondence SET reference_no = v_ref WHERE tenant_id = p_tenant AND id = p_correspondence;
  RETURN v_ref;
END
$$;

-- Clerks who dispatch outgoing mail read the outgoing memos once sent (not confidential or restricted ones).
CREATE OR REPLACE FUNCTION app.cts_can_read(p_tenant uuid, p_correspondence uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT p_tenant = app.ctx_tenant() AND (
    EXISTS (SELECT 1 FROM app.task t
             WHERE t.tenant_id = p_tenant AND t.id = p_correspondence AND t.deleted_at IS NULL
               AND (t.opened_by = app.ctx_user() OR app.ctx_has_role('task.read_all')
                    OR t.id IN (SELECT app.approver_task_ids())))
    OR EXISTS (SELECT 1 FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
                WHERE d.tenant_id = p_tenant AND d.correspondence_id = p_correspondence AND t.deleted_at IS NULL
                  AND (t.assigned_to = app.ctx_user()
                       OR (t.assigned_to IS NULL AND t.assignment_group_id = ANY (app.ctx_groups()::uuid[]))))
    OR (app.ctx_has_role('cts.registrar') AND EXISTS (
          SELECT 1 FROM app.cts_correspondence c
           WHERE c.tenant_id = p_tenant AND c.id = p_correspondence AND c.direction = 'outgoing'
             AND c.cts_state IN ('sent', 'closed') AND c.classification = 'normal')));
$$;

-- Search: the sender's own reference of an incoming letter is found like our references (number search).
CREATE OR REPLACE FUNCTION app.task_search_refresh(p_tenant uuid, p_task uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.task_search (tenant_id, task_id, number, reference, document, title, company_id, opened_by, assigned_to,
                               assignment_group_id, created_at, deleted_at, updated_at)
  SELECT t.tenant_id, t.id, t.number, nullif(upper(concat_ws(' ', x.reference, x.external_ref)), ''),
         app.task_search_document(t.number, t.short_description, tt.description, u.display_name, app.form_answers_text(wc.form_data))
           || setweight(to_tsvector('simple', app.normalize_arabic(coalesce(x.memo, ''))), 'B')
           || setweight(to_tsvector('english', coalesce(x.memo, '')), 'B'),
         lower(app.normalize_arabic(t.short_description)),
         t.company_id, t.opened_by, t.assigned_to, t.assignment_group_id, t.created_at, t.deleted_at, now()
    FROM app.task t
    LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
    LEFT JOIN app.workflow_case wc ON wc.tenant_id = t.tenant_id AND wc.id = t.id
    LEFT JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.opened_by
    CROSS JOIN LATERAL (
      SELECT CASE WHEN t.sys_class_name IN ('cts_correspondence', 'cts_delivery') THEN app.task_reference(t.tenant_id, t.id) END AS reference,
             CASE WHEN t.sys_class_name IN ('cts_correspondence', 'cts_delivery') THEN app.cts_search_text(t.tenant_id, t.id) END AS memo,
             CASE WHEN t.sys_class_name IN ('cts_correspondence', 'cts_delivery') THEN (
               SELECT c.external_ref FROM app.cts_correspondence c
                WHERE c.tenant_id = t.tenant_id
                  AND c.id = coalesce((SELECT d.correspondence_id FROM app.cts_delivery d WHERE d.tenant_id = t.tenant_id AND d.id = t.id), t.id)) END AS external_ref
    ) x
   WHERE t.tenant_id = p_tenant AND t.id = p_task
  ON CONFLICT (tenant_id, task_id) DO UPDATE
     SET number = EXCLUDED.number, reference = EXCLUDED.reference, document = EXCLUDED.document, title = EXCLUDED.title,
         company_id = EXCLUDED.company_id, opened_by = EXCLUDED.opened_by, assigned_to = EXCLUDED.assigned_to,
         assignment_group_id = EXCLUDED.assignment_group_id, created_at = EXCLUDED.created_at,
         deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at;
$$;

-- How many letters came from or went to each party, for the admin list (the admin may not read them).
CREATE FUNCTION app.cts_party_usage(p_tenant uuid) RETURNS TABLE (party_id uuid, letters integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT x.party_id, count(DISTINCT x.letter)::int FROM (
    SELECT c.from_party_id AS party_id, c.id AS letter FROM app.cts_correspondence c WHERE c.tenant_id = p_tenant AND c.from_party_id IS NOT NULL
    UNION ALL
    SELECT r.party_id, r.correspondence_id FROM app.cts_recipient r WHERE r.tenant_id = p_tenant AND r.party_id IS NOT NULL) x
   WHERE p_tenant = app.ctx_tenant() AND app.ctx_has_role('cts.admin')
   GROUP BY x.party_id;
$$;
REVOKE ALL ON FUNCTION app.cts_party_usage(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_party_usage(uuid) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.cts_party_usage(uuid);
-- cts_can_read, task_search_refresh and cts_assign_reference keep their wider forms on the way
-- down: they behave as before for internal memos, and no outgoing or incoming letter is left.
DROP TRIGGER IF EXISTS cts_correspondence_direction ON app.cts_correspondence;
DROP FUNCTION IF EXISTS app.tg_cts_direction();
DROP TRIGGER IF EXISTS cts_correspondence_frozen ON app.cts_correspondence;
CREATE TRIGGER cts_correspondence_frozen BEFORE UPDATE ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_immutable_columns('direction', 'service_version_id', 'form_version_id');
ALTER TABLE app.cts_recipient
  DROP CONSTRAINT IF EXISTS cts_recipient_dispatched_by_fk,
  DROP CONSTRAINT IF EXISTS cts_recipient_dispatch_note_ck,
  DROP CONSTRAINT IF EXISTS cts_recipient_dispatch_ck,
  DROP COLUMN IF EXISTS dispatch_note,
  DROP COLUMN IF EXISTS dispatched_by,
  DROP COLUMN IF EXISTS dispatch_method,
  DROP COLUMN IF EXISTS dispatched_at;
ALTER TABLE app.cts_recipient ADD CONSTRAINT cts_recipient_party_ck CHECK (party_id IS NULL OR kind = 'to');
DROP INDEX IF EXISTS app.cts_party_short_code_uk;
ALTER TABLE app.cts_party DROP CONSTRAINT IF EXISTS cts_party_short_code_ck, DROP COLUMN IF EXISTS short_code;
